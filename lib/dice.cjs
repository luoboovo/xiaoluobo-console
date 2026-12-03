const {EventEmitter}=require('node:events');
const {randomInt}=require('node:crypto');
const path=require('node:path');
const {readJson,atomicJson}=require('./storage.cjs');
const {safeFace}=require('./avatar.cjs');

// 摇骰子，两种玩法（画面、骰盅共用）：
// 比点数 duel：弹幕口令报名 → 每局打乱顺序，轮到谁谁发「摇」→ 全员摇完，点数最大的赢（或设置成最小的输）；一样大的加赛，直到分出来
// 猜大小 guess：主播开始后所有观众发「大」「小」（不用报名，可以改主意）→ 主播点「开摇」（或自己发摇骰口令）→ 开盅，猜对的上排行榜
// 没有任何倒计时：开摇、下一局都等主播点
const MAX_PLAYERS=30,MAX_KICKED=500,MAX_ROLLS=200,MAX_STATS=300,BOARD_SIZE=10,MAX_GUESSES=500,MAX_DICE=6,RECENT=30;
// 摇一次的动画：骰盅晃 1.8 秒 → 扣下 → 0.8 秒后掀开（共 ROLL_MS）；掀开后再停 2 秒看点数，下一位才能摇
const ROLL_MS=2600,ROLL_GAP_MS=4600;
const HOST={id:'host',name:'主播',face:''};
const MODES=['duel','guess'],RULES=['high','low'];
// 玩家状态：alive 这局在玩；waiting 这局开打后才报名，下一局再上
const STATUSES=['alive','waiting'];
const PHASES=['enrolling','running','paused','finished'];

function cleanText(value,max){return typeof value==='string'?value.trim().slice(0,max):'';}
function keywordOf(value,label){
  if(typeof value!=='string'||!value.trim()||value.trim().length>20)throw new Error(`${label}需要1～20个字`);
  return value.trim();
}
function normalizeConfig(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('摇骰子设置无效');
  // 旧存档里的 guess_seconds、auto_next_seconds（倒计时，已删掉）直接忽略
  const {mode='duel',dice=3,rule='high',keyword='参与',roll_keyword='摇',big_keyword='大',small_keyword='小',effects_volume=100}=input;
  if(!MODES.includes(mode))throw new Error('玩法无效');
  if(!Number.isInteger(dice)||dice<1||dice>MAX_DICE)throw new Error(`骰子数需要1～${MAX_DICE}颗`);
  if(!RULES.includes(rule))throw new Error('比点数的输赢规则无效');
  const join=keywordOf(keyword,'报名口令'),roll=keywordOf(roll_keyword,'摇骰口令'),big=keywordOf(big_keyword,'猜大口令'),small=keywordOf(small_keyword,'猜小口令');
  // 摇骰口令按「弹幕里带着」认，报名、猜大小按「整句一样」认
  if(join.includes(roll))throw new Error('报名口令里不能带着摇骰口令（会被当成摇骰子）');
  if(big===small)throw new Error('猜大和猜小的口令不能一样');
  if(big.includes(roll)||small.includes(roll))throw new Error('猜大小的口令里不能带着摇骰口令');
  if(!Number.isInteger(effects_volume)||effects_volume<0||effects_volume>100)throw new Error('音量需要0～100');
  return {mode,dice,rule,keyword:join,roll_keyword:roll,big_keyword:big,small_keyword:small,effects_volume};
}
function playerId(event){
  const uid=String(event.uid??'');
  return uid&&uid!=='0'?'uid:'+uid:'name:'+String(event.user||'').trim();
}
const plainObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
// 猜大小的弹幕：去掉空格和句末的标点、表情，整句等于口令（或「猜」+口令）才算，免得「大家好」被当成猜大
function guessPick(text,{big_keyword,small_keyword}){
  const t=text.replace(/\s+/g,'').replace(/[!！。.~～?？,，、…\u{1F300}-\u{1FAFF}☀-➿]+$/u,'');
  if(t===big_keyword||t==='猜'+big_keyword)return 'big';
  if(t===small_keyword||t==='猜'+small_keyword)return 'small';
  return null;
}
// n 颗骰子点数和：大于 3.5n 是大，小于是小；双数颗骰子正好等于 3.5n 是「和」（大、小都不算对）
function outcomeOf(total,dice){const mid=dice*3.5;return total>mid?'big':total<mid?'small':'tie';}
function bigRange(dice){return {small:[dice,Math.ceil(dice*3.5)-1],big:[Math.floor(dice*3.5)+1,dice*6]};}

class DiceGame extends EventEmitter{
  constructor(dir,{platform='bilibili',random=randomInt,now=Date.now}={}){
    super();this.file=path.join(dir,'dice.json');this.platform=platform;this.random=random;this.now=now;this.queue=Promise.resolve();
  }
  async init(){
    const saved=await readJson(this.file,null);
    this.state={config:normalizeConfig(saved?.config),phase:saved?.phase||'enrolling',players:saved?.players||[],kicked:saved?.kicked||[],round:saved?.round||null,
      host_id:typeof saved?.host_id==='string'?saved.host_id:null,round_no:Number.isInteger(saved?.round_no)?saved.round_no:0,
      stats:{duel:plainObject(saved?.stats?.duel)?saved.stats.duel:{},guess:plainObject(saved?.stats?.guess)?saved.stats.guess:{}},
      // 猜大小最近 20 局开出来的结果（控制台的记录里看）
      guess_history:Array.isArray(saved?.guess_history)?saved.guess_history.filter(plainObject).slice(0,20):[],sequence:0};
    const s=this.state,r=s.round;
    if(!PHASES.includes(s.phase)||!Array.isArray(s.players)||s.players.length>MAX_PLAYERS||s.players.some(p=>!p||typeof p.id!=='string'||typeof p.name!=='string'||p.name.length>40)||new Set(s.players.map(p=>p.id)).size!==s.players.length||
      !Array.isArray(s.kicked)||s.kicked.length>MAX_KICKED||(s.phase!=='enrolling'&&(!plainObject(r)||!MODES.includes(r.mode))))throw new Error('摇骰子存档无效，原文件已保留');
    for(const p of s.players){p.face=safeFace(p.face);if(!STATUSES.includes(p.status))p.status='alive';delete p.message;}
    for(const [id,x] of Object.entries(s.stats.duel))if(!plainObject(x)||typeof x.name!=='string'||!Number.isInteger(x.played)||!Number.isInteger(x.wins)||!Number.isInteger(x.losses))delete s.stats.duel[id];
    for(const [id,x] of Object.entries(s.stats.guess))if(!plainObject(x)||typeof x.name!=='string'||!Number.isInteger(x.played)||!Number.isInteger(x.correct)||!Number.isInteger(x.streak)||!Number.isInteger(x.best))delete s.stats.guess[id];
    if(!s.players.some(p=>p.id===s.host_id))s.host_id=null;
    // 换了玩法的存档：局作废，回到开始前
    if(r&&r.mode!==s.config.mode){s.phase='enrolling';s.round=null;}
    if(s.phase==='running')s.phase='paused';
    // 旧存档里的倒计时字段
    if(s.round){delete s.round.next_round_at;delete s.round.deadline;delete s.round.paused_left;}
    return this;
  }
  snapshot(){
    const st=this.state,s=structuredClone({...st,platform:this.platform,now:this.now(),max_players:MAX_PLAYERS,max_dice:MAX_DICE,roll_ms:ROLL_MS,roll_gap_ms:ROLL_GAP_MS});
    delete s.kicked;delete s.stats;
    s.leaderboard=this.leaderboard();s.board_kind=this.boardKind();
    s.range=bigRange(s.round?.dice||st.config.dice);
    if(s.round?.mode==='guess'){
      // 猜的人可能很多：画面只要两边人数、最近猜的几位；开盅后给猜对的人
      // 改主意时先删再加，所以插入顺序倒过来就是从新到旧
      const list=Object.entries(st.round.guesses).map(([id,g])=>({id,...g})).reverse();
      const side=pick=>{const all=list.filter(g=>g.pick===pick);return {count:all.length,recent:all.slice(0,RECENT)};};
      s.round.guesses={big:side('big'),small:side('small'),total:list.length};
      if(st.round.roll)s.round.winners=list.filter(g=>g.pick===st.round.outcome).slice(0,RECENT);
    }
    return s;
  }
  boardKind(){const c=this.state.config;return c.mode==='guess'?'guess':c.rule==='low'?'losses':'wins';}
  leaderboard(){
    const kind=this.boardKind();
    if(kind==='guess')return Object.entries(this.state.stats.guess).map(([id,x])=>({id,name:x.name,face:x.face||'',played:x.played,value:x.correct,best:x.best,streak:x.streak}))
      .filter(x=>x.value>0).sort((a,b)=>b.value-a.value||b.best-a.best||a.played-b.played||a.name.localeCompare(b.name)).slice(0,BOARD_SIZE);
    const key=kind==='losses'?'losses':'wins';
    return Object.entries(this.state.stats.duel).map(([id,x])=>({id,name:x.name,face:x.face||'',played:x.played,value:x[key]}))
      .filter(x=>x.value>0).sort((a,b)=>b.value-a.value||a.played-b.played||a.name.localeCompare(b.name)).slice(0,BOARD_SIZE);
  }
  serial(work){const run=this.queue.then(work);this.queue=run.catch(()=>{});return run;}
  async commit(work){
    const before=structuredClone(this.state);
    try{
      if(work()===false)return this.snapshot();
      await atomicJson(this.file,this.state,{compact:true});
    }catch(error){this.state=before;throw error;}
    const next=this.snapshot();this.emit('state',next);return next;
  }
  canStart(){return this.state.config.mode==='guess'||this.state.players.length>=2;}
  startProblem(){return this.canStart()?null:'比点数至少需要两位玩家（观众发报名口令，或点「主播加入」）';}
  rollDice(n){return Array.from({length:n},()=>this.random(6)+1);}
  rollEntry(values,extra){const total=values.reduce((a,b)=>a+b,0);return {values,total,triple:values.length>=2&&values.every(v=>v===values[0]),time:this.now(),...extra};}
  newRound(){
    const s=this.state,c=s.config;
    s.round_no++;
    if(c.mode==='guess'){
      s.round={number:s.round_no,mode:'guess',dice:c.dice,guesses:{},started_at:this.now(),roll:null,outcome:null,next_roll_at:0};
      s.phase='running';return;
    }
    for(const p of s.players){p.status='alive';delete p.message;}
    // 每局都把摇骰顺序打乱（洗牌），谁先谁后看运气
    const list=s.players;for(let i=list.length-1;i>0;i--){const j=this.random(i+1);[list[i],list[j]]=[list[j],list[i]];}
    const ids=list.map(p=>p.id);
    // stage 0 是正式一轮，1、2… 是加赛；contenders 这一轮要摇的人，stage_rolls 这一轮每人摇出的点数和
    s.round={number:s.round_no,mode:'duel',dice:c.dice,rule:c.rule,order:ids,stage:0,contenders:ids.slice(),stage_rolls:{},ties:[],rolls:[],turn_id:ids[0],next_roll_at:0,result:null,started_at:this.now()};
    s.phase='running';
  }
  // 比点数：轮到的人摇一次；这一轮都摇完了就看谁最大（最小），一样的加赛
  rollDuel(player,{host=false}={}){
    const s=this.state,r=s.round,now=this.now();
    if(now<(r.next_roll_at||0)){if(host)throw new Error('上一位的骰子还没开盅，稍等一下');return false;}
    const entry=this.rollEntry(this.rollDice(r.dice),{id:player.id,name:player.name,face:player.face,anchor:player.id===s.host_id,host,stage:r.stage,number:(r.rolls[0]?.number||0)+1});
    r.rolls.unshift(entry);r.rolls.length=Math.min(r.rolls.length,MAX_ROLLS);
    r.stage_rolls[player.id]=entry.total;
    r.next_roll_at=now+ROLL_GAP_MS;
    this.advance();
  }
  // 轮到下一位还没摇的人；这一轮都摇完了就结算
  advance(){
    const r=this.state.round;
    r.turn_id=r.contenders.find(id=>!(id in r.stage_rolls))??null;
    if(r.turn_id===null)this.settle();
  }
  settle(){
    const s=this.state,r=s.round;
    if(!r.contenders.length)return this.finishDuel(null);
    const totals=r.contenders.map(id=>r.stage_rolls[id]),best=r.rule==='low'?Math.min(...totals):Math.max(...totals);
    const tied=r.contenders.filter(id=>r.stage_rolls[id]===best);
    if(tied.length===1)return this.finishDuel(tied[0],best);
    // 一样大（小）：这几位加赛，别人不用再摇
    r.ties.push({stage:r.stage,ids:tied,total:best,time:this.now()});
    r.stage++;r.contenders=tied;r.stage_rolls={};r.turn_id=tied[0];
  }
  finishDuel(resultId,total=null){
    const s=this.state,r=s.round;
    s.phase='finished';r.turn_id=null;
    r.result=resultId?{id:resultId,kind:r.rule==='low'?'lose':'win',total,name:s.players.find(p=>p.id===resultId)?.name||''}:null;
    for(const p of s.players){
      if(!resultId||!r.order.includes(p.id))continue;
      const stat=s.stats.duel[p.id]||(s.stats.duel[p.id]={name:p.name,played:0,wins:0,losses:0});
      stat.name=p.name;stat.face=p.face;stat.played++;
      if(p.id===resultId){if(r.rule==='low')stat.losses++;else stat.wins++;}
      delete s.stats.duel[p.id];s.stats.duel[p.id]=stat;// 挪到最后 = 最近玩过，超上限时先删最久没玩的
    }
    this.trimStats(s.stats.duel);
  }
  trimStats(stats){const ids=Object.keys(stats);for(const id of ids.slice(0,Math.max(0,ids.length-MAX_STATS)))delete stats[id];}
  // 猜大小：开摇。猜对的记一分、连对数加一；猜错（或开出「和」）连对清零
  rollGuess({by='host'}={}){
    const s=this.state,r=s.round,now=this.now();
    const entry=this.rollEntry(this.rollDice(r.dice),{by});
    r.roll=entry;r.outcome=outcomeOf(entry.total,r.dice);r.next_roll_at=now+ROLL_GAP_MS;
    for(const [id,g] of Object.entries(r.guesses)){
      const stat=s.stats.guess[id]||(s.stats.guess[id]={name:g.name,played:0,correct:0,streak:0,best:0});
      stat.name=g.name;stat.face=g.face;stat.played++;
      if(g.pick===r.outcome){stat.correct++;stat.streak++;stat.best=Math.max(stat.best,stat.streak);}else stat.streak=0;
      delete s.stats.guess[id];s.stats.guess[id]=stat;
    }
    this.trimStats(s.stats.guess);
    const counts={big:0,small:0};for(const g of Object.values(r.guesses))counts[g.pick]++;
    s.guess_history=[{number:r.number,values:entry.values,total:entry.total,triple:entry.triple,outcome:r.outcome,big:counts.big,small:counts.small,by,time:entry.time},...s.guess_history].slice(0,20);
    s.phase='finished';
  }
  // 暂停：比点数不收「摇」，猜大小不收竞猜
  pause(){const s=this.state;if(s.phase!=='running')throw new Error('当前没有正在进行的游戏');s.phase='paused';}
  resume(){const s=this.state;if(s.phase!=='paused')throw new Error('当前游戏没有暂停');s.phase='running';}
  busy(){return this.now()<(this.state.round?.next_roll_at||0);}
  action(input){return this.serial(()=>this.commit(()=>{
    if(!input||typeof input!=='object')throw new Error('摇骰子操作无效');
    const s=this.state;
    switch(input.action){
      // 设置随时能改，保存后马上生效：
      // 换玩法 → 这局作废，回到开始前；比点数打到一半改了骰子数、输赢规则 → 这局马上按新设置重开（人不变、重新洗牌）；
      // 猜大小竞猜中改骰子数 → 这局马上换上，猜过的照样算
      case 'configure':{
        const next=normalizeConfig({...s.config,...input.config}),r=s.round,prev=s.config,playing=['running','paused'].includes(s.phase);
        const modeChanged=next.mode!==prev.mode;
        const restartDuel=!modeChanged&&playing&&r?.mode==='duel'&&(next.dice!==r.dice||next.rule!==r.rule);
        if((modeChanged||restartDuel)&&this.busy())throw new Error('骰子还没开盅，开完再保存');
        s.config=next;
        if(modeChanged){s.phase='enrolling';s.round=null;break;}
        if(restartDuel){const paused=s.phase==='paused';this.newRound();s.round.restarted_at=this.now();if(paused)s.phase='paused';break;}
        if(r?.mode==='guess'&&playing&&!r.roll)r.dice=next.dice;
        break;
      }
      case 'volume':
        s.config=normalizeConfig({...s.config,effects_volume:input.effects_volume??s.config.effects_volume});break;
      // 开始 / 重开本局 / 下一局：随时都能点，用最新的设置
      case 'start':case 'restart':{
        if(input.action==='start'&&s.phase!=='enrolling')throw new Error('已经开始了');
        if(this.busy())throw new Error('骰子还没开盅，稍等一下');
        const problem=this.startProblem();if(problem)throw new Error(problem);
        this.newRound();break;
      }
      case 'pause':this.pause();break;
      case 'resume':this.resume();break;
      // 回到开始前：比点数清空报名名单
      case 'reset':s.phase='enrolling';s.players=[];s.kicked=[];s.round=null;s.host_id=null;break;
      case 'clear_stats':s.stats={duel:{},guess:{}};s.guess_history=[];break;
      // 主播点「摇」：比点数 = 轮到主播自己就自己摇，轮到别人就替他摇（挂机的人）；猜大小 = 开摇
      case 'roll':{
        if(s.phase!=='running')throw new Error(s.phase==='paused'?'游戏已暂停，继续后才能摇':s.phase==='finished'?'这局已经结束，点「下一局」':'游戏还没开始');
        const r=s.round;
        if(r.mode==='guess'){this.rollGuess({by:'host'});break;}
        const turn=s.players.find(p=>p.id===r.turn_id);
        if(!turn)throw new Error('现在没有轮到谁');
        if(this.busy())throw new Error('上一位的骰子还没开盅，稍等一下');
        this.rollDuel(turn,{host:turn.id!==s.host_id});break;
      }
      // 主播加入比点数：用当前直播间的主播账号，之后主播自己发的弹幕也认得出来；没连直播间时用一个「主播」位
      case 'host_join':{
        const anchor=plainObject(input.anchor)?input.anchor:{},uid=/^[1-9]\d{0,24}$/.test(String(anchor.uid||''))?String(anchor.uid):'';
        const id=uid?'uid:'+uid:'host:self';
        if(s.host_id===id)throw new Error('主播已经在名单里了');
        if(!s.players.some(p=>p.id===id))this.addPlayer(id,cleanText(anchor.name,40)||HOST.name,anchor.face);
        s.host_id=id;break;
      }
      case 'set_host':{
        if(input.id!==null&&!s.players.some(p=>p.id===input.id))throw new Error('这位观众已经不在名单里了');
        s.host_id=input.id;break;
      }
      case 'kick':{
        const index=s.players.findIndex(p=>p.id===input.id);
        if(index<0)throw new Error('这位观众已经不在名单里了');
        s.players.splice(index,1);if(s.host_id===input.id)s.host_id=null;
        if(input.idle!==true&&!s.kicked.includes(input.id)){s.kicked.push(input.id);if(s.kicked.length>MAX_KICKED)s.kicked.shift();}
        const r=s.round;
        if(r?.mode==='duel'&&['running','paused'].includes(s.phase)){
          r.order=r.order.filter(id=>id!==input.id);r.contenders=r.contenders.filter(id=>id!==input.id);delete r.stage_rolls[input.id];
          if(!s.players.length){s.phase='enrolling';s.round=null;}
          // 正式一轮只剩一个人、或者没人可比了：这局作废（不记战绩）
          else if(r.stage===0&&r.order.length<2||!r.contenders.length)this.finishDuel(null);
          // 加赛只剩一个人：就是他
          else if(r.contenders.length===1)this.finishDuel(r.contenders[0],r.ties.at(-1)?.total??null);
          else this.advance();
        }
        break;
      }
      default:throw new Error('未知摇骰子操作');
    }
  }));}
  // 比点数随时都能报名：这局已经开打的话先排着，下一局再上
  addPlayer(id,name,face){
    const s=this.state;
    if(s.players.length>=MAX_PLAYERS)throw new Error(`报名人数已满 ${MAX_PLAYERS} 人`);
    const player={id,name:name||'观众',face:safeFace(face),status:s.round?.mode==='duel'&&['running','paused'].includes(s.phase)?'waiting':'alive'};
    s.players.push(player);s.kicked=s.kicked.filter(k=>k!==id);return player;
  }
  receiveChat(event){return this.serial(async()=>{
    const s=this.state,c=s.config;
    if(typeof event.text!=='string')return;
    const id=playerId(event),text=event.text.trim();
    if(id==='name:')return;
    const now=this.now(),r=s.round;
    if(c.mode==='guess'){
      if(s.phase!=='running'||r?.mode!=='guess'||r.roll)return;
      // 主播本人发摇骰口令：马上开摇
      if(event.anchor&&text.includes(c.roll_keyword))return this.commit(()=>this.rollGuess({by:'anchor'}));
      const pick=guessPick(text,c);if(!pick)return;
      const before=r.guesses[id];
      if(!before&&Object.keys(r.guesses).length>=MAX_GUESSES)return;
      if(before?.pick===pick)return;
      // 猜大小的弹幕很多：只在内存里记、刷新画面，开摇时一起存档
      const face=safeFace(event.face)||before?.face||'';
      delete r.guesses[id];r.guesses[id]={name:cleanText(String(event.user||''),40)||'观众',face,pick,time:now,changed:!!before,anchor:!!event.anchor};
      this.emit('state',this.snapshot());return;
    }
    // 主播本人发的弹幕：账号对上了就是主播那一位（抖音隐藏了 uid 时也能对回去）
    const player=s.players.find(p=>p.id===id)||(event.anchor&&s.host_id?s.players.find(p=>p.id===s.host_id):undefined);
    if(!player){
      if(text!==c.keyword||s.kicked.includes(id)||s.players.length>=MAX_PLAYERS)return;
      return this.commit(()=>{const p=this.addPlayer(id,cleanText(String(event.user||''),40)||'观众',event.face);if(event.anchor)s.host_id=p.id;});
    }
    const becomesHost=!!event.anchor&&s.host_id!==player.id;
    const face=safeFace(event.face);if(face)player.face=face;
    const rolling=s.phase==='running'&&r?.mode==='duel'&&text.includes(c.roll_keyword);
    const kind=!rolling?'chat':player.status==='waiting'?'waiting':r.turn_id!==player.id?(player.id in r.stage_rolls||!r.contenders.includes(player.id)?'done':'turn'):now<(r.next_roll_at||0)?'wait':'roll';
    player.message={text:text.slice(0,60),time:now,sequence:++s.sequence,kind};
    if(kind==='roll'||becomesHost)return this.commit(()=>{if(becomesHost)s.host_id=player.id;if(kind==='roll')this.rollDuel(player);});
    this.emit('state',this.snapshot());
  });}
  rememberFace(event){
    const face=safeFace(event.face);if(!face)return Promise.resolve();
    return this.serial(()=>{
      const player=this.state.players.find(p=>p.id===playerId(event));
      if(!player||player.face===face)return;
      return this.commit(()=>{player.face=face;});
    });
  }
  // 切换平台时：进行中的暂停
  deactivate(){return this.serial(()=>{if(this.state.phase==='running')return this.commit(()=>this.pause());});}
  async close(){await this.queue;}
}
module.exports={DiceGame,normalizeConfig,guessPick,outcomeOf,bigRange,MAX_PLAYERS,MAX_DICE,MAX_GUESSES,ROLL_MS,ROLL_GAP_MS,HOST};
