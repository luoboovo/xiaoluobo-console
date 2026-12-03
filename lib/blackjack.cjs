const {EventEmitter}=require('node:events');
const {randomInt}=require('node:crypto');
const path=require('node:path');
const {readJson,atomicJson}=require('./storage.cjs');
const {safeFace}=require('./avatar.cjs');

// 21 点：庄家就是主播。观众发报名口令入座 → 每局重新洗牌、打乱顺序，每人两张牌、庄家一明一暗 →
// 轮到谁谁发「要」（再拿一张）或「停」（不要了），超过 21 点爆牌 → 大家都停了庄家翻开暗牌，
// 轮到主播：自己决定要不要再拿牌（控制台按钮，或者主播自己发弹幕「要」「停」），停牌、爆牌或到 21 点就比大小。
// 没有任何倒计时：挂机的人主播可以替他要牌、停牌，或者踢掉；一局结束等主播点「下一局」。
const MAX_PLAYERS=20,MAX_KICKED=500,MAX_STATS=300,BOARD_SIZE=10,MAX_LOG=80;
// 发牌动画：开局每张牌间隔 DEAL_STEP_MS；要一张牌后停 HIT_GAP_MS 才能接着要（画面来得及演）
// 庄家回合：大家都停了以后停 DEALER_START_MS 翻暗牌；主播停牌（或爆牌、到 21 点）后停 SETTLE_MS 再亮结果
const DEAL_STEP_MS=220,HIT_GAP_MS=900,DEALER_START_MS=900,SETTLE_MS=900;
// 轮到庄家（主播）时 turn_id 是这个
const DEALER='dealer';
const RANKS=['A','2','3','4','5','6','7','8','9','10','J','Q','K'],SUITS=['S','H','C','D'];
const PHASES=['enrolling','running','paused','finished'];
// 玩家状态：alive 这局在打；waiting 这局开打后才入座，下一局再上
const STATUSES=['alive','waiting'];

function cleanText(value,max){return typeof value==='string'?value.trim().slice(0,max):'';}
function keywordOf(value,label){
  if(typeof value!=='string'||!value.trim()||value.trim().length>20)throw new Error(`${label}需要1～20个字`);
  return value.trim();
}
function normalizeConfig(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('21点设置无效');
  const {keyword='参与',hit_keyword='要',stand_keyword='停',effects_volume=100}=input;
  const join=keywordOf(keyword,'报名口令'),hit=keywordOf(hit_keyword,'要牌口令'),stand=keywordOf(stand_keyword,'停牌口令');
  if(hit===stand||hit.includes(stand)||stand.includes(hit))throw new Error('要牌和停牌的口令不能一样，也不能一个包含另一个');
  if(join.includes(hit)||join.includes(stand))throw new Error('报名口令里不能带着要牌、停牌口令');
  if(!Number.isInteger(effects_volume)||effects_volume<0||effects_volume>100)throw new Error('音量需要0～100');
  return {keyword:join,hit_keyword:hit,stand_keyword:stand,effects_volume};
}
function playerId(event){
  const uid=String(event.uid??'');
  return uid&&uid!=='0'?'uid:'+uid:'name:'+String(event.user||'').trim();
}
const plainObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
// 弹幕是要牌还是停牌：先认停牌（「不要了」「不要」也算停），再认要牌；都不是返回 null
function moveOf(text,{hit_keyword,stand_keyword}){
  const t=text.replace(/\s+/g,'');
  if(t.includes(stand_keyword)||t.includes('不'+hit_keyword))return 'stand';
  if(t.includes(hit_keyword))return 'hit';
  return null;
}
const rankOf=code=>code.slice(0,-1);
// 点数：A 算 1，能算 11 不爆就算 11（软牌）；J、Q、K 算 10
function handValue(codes){
  let sum=0,aces=0;
  for(const code of codes){const r=rankOf(code);if(r==='A'){aces++;sum+=1;}else sum+=['J','Q','K'].includes(r)?10:Number(r);}
  const soft=aces>0&&sum+10<=21;
  return {total:soft?sum+10:sum,soft};
}
const isBlackjack=codes=>codes.length===2&&handValue(codes).total===21;

class BlackjackGame extends EventEmitter{
  // makeShoe：测试用，按指定顺序发牌（数组最后一张先发）
  constructor(dir,{platform='bilibili',random=randomInt,now=Date.now,makeShoe=null}={}){
    super();this.file=path.join(dir,'blackjack.json');this.platform=platform;this.random=random;this.now=now;this.makeShoe=makeShoe;this.queue=Promise.resolve();
  }
  async init(){
    const saved=await readJson(this.file,null);
    this.state={config:normalizeConfig(saved?.config),phase:saved?.phase||'enrolling',players:saved?.players||[],kicked:saved?.kicked||[],round:saved?.round||null,
      // 庄家（主播）的昵称和头像：连直播间时拿到，主播自己发弹幕时也会更新；断开后留着上一次的
      dealer_profile:plainObject(saved?.dealer_profile)?{name:cleanText(saved.dealer_profile.name,40),face:safeFace(saved.dealer_profile.face)}:{name:'',face:''},
      round_no:Number.isInteger(saved?.round_no)?saved.round_no:0,stats:plainObject(saved?.stats)?saved.stats:{},sequence:0};
    const s=this.state,r=s.round;
    if(!PHASES.includes(s.phase)||!Array.isArray(s.players)||s.players.length>MAX_PLAYERS||s.players.some(p=>!p||typeof p.id!=='string'||typeof p.name!=='string'||p.name.length>40)||new Set(s.players.map(p=>p.id)).size!==s.players.length||
      !Array.isArray(s.kicked)||s.kicked.length>MAX_KICKED||(s.phase!=='enrolling'&&(!plainObject(r)||!Array.isArray(r.order)||!plainObject(r.hands)||!plainObject(r.dealer)||!Array.isArray(r.shoe))))throw new Error('21点存档无效，原文件已保留');
    for(const p of s.players){p.face=safeFace(p.face);if(!STATUSES.includes(p.status))p.status='alive';delete p.message;}
    for(const [id,x] of Object.entries(s.stats))if(!plainObject(x)||typeof x.name!=='string'||!['played','wins','blackjacks','busts','pushes'].every(k=>Number.isInteger(x[k])))delete s.stats[id];
    if(s.phase==='running')s.phase='paused';
    return this;
  }
  snapshot(){
    const st=this.state,s=structuredClone({...st,platform:this.platform,now:this.now(),max_players:MAX_PLAYERS,deal_step_ms:DEAL_STEP_MS,hit_gap_ms:HIT_GAP_MS});
    delete s.kicked;delete s.stats;
    s.leaderboard=this.leaderboard();
    if(s.round){
      // 牌堆里剩什么、庄家的暗牌，都不能提前给画面（观众会从网页里看到）
      delete s.round.shoe;
      const d=s.round.dealer;
      if(!d.revealed){d.cards=d.cards.map((c,i)=>i===1?{...c,code:null}:c);d.total=handValue([d.cards[0].code]).total;}
    }
    return s;
  }
  leaderboard(){
    return Object.entries(this.state.stats).map(([id,x])=>({id,name:x.name,face:x.face||'',played:x.played,wins:x.wins,blackjacks:x.blackjacks,busts:x.busts}))
      .filter(x=>x.wins>0).sort((a,b)=>b.wins-a.wins||b.blackjacks-a.blackjacks||a.played-b.played||a.name.localeCompare(b.name)).slice(0,BOARD_SIZE);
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
  busy(){return this.now()<(this.state.round?.next_action_at||0);}
  // 一副新牌（人多就多放几副，够每人平均拿 6 张），洗好
  newShoe(seats){
    if(this.makeShoe)return this.makeShoe(seats);
    const decks=Math.max(1,Math.ceil(seats*6/52)),shoe=[];
    for(let d=0;d<decks;d++)for(const suit of SUITS)for(const rank of RANKS)shoe.push(rank+suit);
    for(let i=shoe.length-1;i>0;i--){const j=this.random(i+1);[shoe[i],shoe[j]]=[shoe[j],shoe[i]];}
    return shoe;
  }
  draw(at){
    const r=this.state.round;
    if(!r.shoe.length)r.shoe=this.newShoe(r.order.length+1);// 牌发完了（几乎不会）：再拆一副
    return {code:r.shoe.pop(),at};
  }
  newRound(){
    const s=this.state,now=this.now();
    for(const p of s.players){p.status='alive';delete p.message;}
    s.round_no++;
    // 每局都打乱顺序（洗牌），谁先谁后看运气
    const list=s.players;for(let i=list.length-1;i>0;i--){const j=this.random(i+1);[list[i],list[j]]=[list[j],list[i]];}
    const order=list.map(p=>p.id);
    s.round={number:s.round_no,order,shoe:this.newShoe(order.length+1),hands:{},dealer:{cards:[],revealed:false,total:0},turn_id:null,log:[],next_action_at:0,started_at:now,settle_at:null,results:null};
    const r=s.round;
    // 发牌：每人一张、庄家一张，再每人一张、庄家一张（暗牌）
    let at=now;
    for(const round of [0,1]){
      for(const id of order){(r.hands[id]||(r.hands[id]={cards:[],state:'playing'})).cards.push(this.draw(at));at+=DEAL_STEP_MS;}
      r.dealer.cards.push(this.draw(at));at+=DEAL_STEP_MS;
    }
    // 两张就是 21 点：黑杰克，不用再要
    for(const id of order){const h=r.hands[id];this.refresh(h);if(isBlackjack(h.cards.map(c=>c.code)))h.state='blackjack';}
    r.next_action_at=at;
    s.phase='running';
    this.advance();
  }
  refresh(hand){const v=handValue(hand.cards.map(c=>c.code));hand.total=v.total;hand.soft=v.soft;}
  // 轮到下一位还在要牌的人；大家都停了（或爆了）就轮到庄家
  advance(){
    const r=this.state.round;
    if(r.turn_id===DEALER)return;
    r.turn_id=r.order.find(id=>r.hands[id]?.state==='playing')??null;
    if(r.turn_id===null)this.dealerTurn();
  }
  refreshDealer(){const d=this.state.round.dealer,v=handValue(d.cards.map(c=>c.code));d.total=v.total;d.soft=v.soft;}
  // 庄家回合：翻开暗牌。没人停着等比（都爆了、都是黑杰克）或者庄家两张就是 21 点：不用主播操作，直接比
  dealerTurn(){
    const r=this.state.round,d=r.dealer,at=Math.max(this.now(),r.next_action_at||0)+DEALER_START_MS;
    d.revealed=true;d.revealed_at=at;this.refreshDealer();
    const waiting=r.order.some(id=>r.hands[id].state==='stand');
    if(!waiting||isBlackjack(d.cards.map(c=>c.code)))return this.settle(at+SETTLE_MS);
    r.turn_id=DEALER;r.next_action_at=at+300;
  }
  // 主播（庄家）要牌 / 停牌；爆牌或到 21 点自动停
  dealerMove(kind,{chat=false}={}){
    const s=this.state,r=s.round,d=r.dealer,now=this.now();
    if(now<(r.next_action_at||0)){if(!chat)throw new Error(now<(d.revealed_at||0)?'庄家的暗牌还在翻，稍等一下':'牌还在发，稍等一下');return false;}
    if(kind==='hit'){d.cards.push(this.draw(now));this.refreshDealer();r.next_action_at=now+HIT_GAP_MS;}
    const done=kind==='stand'||d.total>=21;
    r.log.unshift({id:DEALER,name:'庄家',face:'',anchor:true,host:true,dealer:true,move:kind,card:kind==='hit'?d.cards.at(-1).code:null,total:d.total,state:d.total>21?'bust':done?'stand':'playing',time:now});
    r.log.length=Math.min(r.log.length,MAX_LOG);
    if(done)this.settle((kind==='hit'?now+HIT_GAP_MS:now)+SETTLE_MS);
  }
  // 结算：爆牌输；黑杰克赢（庄家也是黑杰克就平）；庄家黑杰克其他人都输；庄家爆牌、停着的都赢；否则比点数
  // settleAt：画面上什么时候亮结果（等最后一张牌演完）
  settle(settleAt){
    const s=this.state,r=s.round,d=r.dealer,codes=d.cards.map(c=>c.code),dealerBJ=isBlackjack(codes),dealerBust=d.total>21;
    d.blackjack=dealerBJ;d.bust=dealerBust;r.settle_at=settleAt;r.next_action_at=settleAt;
    r.results={};
    for(const id of r.order){
      const h=r.hands[id];let result;
      if(h.state==='bust')result='lose';
      else if(h.state==='blackjack')result=dealerBJ?'push':'blackjack';
      else if(dealerBJ)result='lose';
      else if(dealerBust)result='win';
      else result=h.total>d.total?'win':h.total<d.total?'lose':'push';
      r.results[id]=result;
    }
    s.phase='finished';r.turn_id=null;
    for(const p of s.players){
      const result=r.results[p.id];if(!result)continue;
      const stat=s.stats[p.id]||(s.stats[p.id]={name:p.name,played:0,wins:0,blackjacks:0,busts:0,pushes:0});
      stat.name=p.name;stat.face=p.face;stat.played++;
      if(result==='win'||result==='blackjack')stat.wins++;
      if(result==='blackjack')stat.blackjacks++;
      if(result==='push')stat.pushes++;
      if(r.hands[p.id].state==='bust')stat.busts++;
      delete s.stats[p.id];s.stats[p.id]=stat;// 挪到最后 = 最近玩过，超上限时先删最久没玩的
    }
    const ids=Object.keys(s.stats);for(const id of ids.slice(0,Math.max(0,ids.length-MAX_STATS)))delete s.stats[id];
  }
  // 要牌 / 停牌。返回 false 表示这次不算（上一张牌的动画还没演完），不存档
  move(player,kind,{host=false}={}){
    const s=this.state,r=s.round,now=this.now(),h=r.hands[player.id];
    if(now<(r.next_action_at||0)){if(host)throw new Error('牌还在发，稍等一下');return false;}
    if(kind==='hit'){
      h.cards.push(this.draw(now));this.refresh(h);
      if(h.total>21)h.state='bust';else if(h.total===21)h.state='stand';// 21 点不用再要
      r.next_action_at=now+HIT_GAP_MS;
    }else{h.state='stand';r.next_action_at=now+300;}
    r.log.unshift({id:player.id,name:player.name,face:player.face,host,move:kind,card:kind==='hit'?h.cards.at(-1).code:null,total:h.total,state:h.state,time:now});
    r.log.length=Math.min(r.log.length,MAX_LOG);
    if(h.state!=='playing')this.advance();
  }
  action(input){return this.serial(()=>this.commit(()=>{
    if(!input||typeof input!=='object')throw new Error('21点操作无效');
    const s=this.state;
    switch(input.action){
      // 口令、音量随时能改，保存后马上生效
      case 'configure':s.config=normalizeConfig({...s.config,...input.config});break;
      case 'volume':s.config=normalizeConfig({...s.config,effects_volume:input.effects_volume??s.config.effects_volume});break;
      // 开始 / 重开本局 / 下一局：随时都能点（牌在发的时候除外），重新洗牌发牌
      case 'start':case 'restart':{
        if(input.action==='start'&&s.phase!=='enrolling')throw new Error('已经开始了');
        // 牌还在发、庄家还在亮牌时先不让重开，画面演完再说
        if(s.phase!=='enrolling'&&this.busy())throw new Error(s.phase==='finished'?'庄家还在亮牌，看完结果再开下一局':'牌还在发，稍等一下');
        if(!s.players.length)throw new Error('还没有人入座：让观众发弹幕「'+s.config.keyword+'」，或点「主播加入」');
        this.newRound();break;
      }
      case 'pause':if(s.phase!=='running')throw new Error('当前没有正在进行的游戏');s.phase='paused';break;
      case 'resume':if(s.phase!=='paused')throw new Error('当前游戏没有暂停');s.phase='running';break;
      case 'reset':s.phase='enrolling';s.players=[];s.kicked=[];s.round=null;break;
      case 'clear_stats':s.stats={};break;
      // 主播在控制台点要牌 / 停牌：轮到庄家就是主播（庄家）自己的操作；轮到观众就是替他（挂机的人）
      case 'hit':case 'stand':{
        if(s.phase!=='running')throw new Error(s.phase==='paused'?'游戏已暂停，继续后才能操作':s.phase==='finished'?'这局已经结束，点「下一局」':'游戏还没开始');
        if(s.round.turn_id===DEALER){this.dealerMove(input.action);break;}
        const turn=s.players.find(p=>p.id===s.round.turn_id);
        if(!turn)throw new Error('现在没有轮到谁');
        if(this.move(turn,input.action,{host:true})===false)throw new Error('牌还在发，稍等一下');
        break;
      }
      case 'kick':{
        const index=s.players.findIndex(p=>p.id===input.id);
        if(index<0)throw new Error('这位观众已经不在名单里了');
        s.players.splice(index,1);
        if(input.idle!==true&&!s.kicked.includes(input.id)){s.kicked.push(input.id);if(s.kicked.length>MAX_KICKED)s.kicked.shift();}
        const r=s.round;
        if(r&&['running','paused'].includes(s.phase)&&r.hands[input.id]){
          r.order=r.order.filter(id=>id!==input.id);delete r.hands[input.id];
          if(!r.order.length){s.phase='enrolling';s.round=null;}
          else if(r.turn_id===input.id)this.advance();
          // 庄家回合里踢掉最后一个停着等比的人：不用再要了，直接比
          else if(r.turn_id===DEALER&&!r.order.some(id=>r.hands[id].state==='stand'))this.settle(Math.max(this.now(),r.next_action_at||0)+SETTLE_MS);
        }
        break;
      }
      default:throw new Error('未知21点操作');
    }
  }));}
  // 随时都能入座：这局已经开打的话先等着，下一局再上
  addPlayer(id,name,face){
    const s=this.state;
    if(s.players.length>=MAX_PLAYERS)throw new Error(`座位已满 ${MAX_PLAYERS} 人`);
    const player={id,name:name||'观众',face:safeFace(face),status:['running','paused'].includes(s.phase)?'waiting':'alive'};
    s.players.push(player);s.kicked=s.kicked.filter(k=>k!==id);return player;
  }
  receiveChat(event){return this.serial(async()=>{
    const s=this.state,c=s.config;
    if(typeof event.text!=='string')return;
    const id=playerId(event),text=event.text.trim();
    if(id==='name:')return;
    // 主播是庄家：主播自己发的「要」「停」在庄家回合里算庄家的操作；主播不入座
    if(event.anchor){
      const move=moveOf(text,c),p=s.dealer_profile,face=safeFace(event.face),name=cleanText(String(event.user||''),40);
      // 主播自己发的弹幕带着头像：顺手更新庄家位置（B站没查到头像时靠这个）
      const profile=face&&face!==p.face||name&&!p.name;
      const dealing=s.phase==='running'&&s.round?.turn_id===DEALER&&!!move;
      if(dealing||profile)return this.commit(()=>{if(profile){if(face)p.face=face;if(name&&!p.name)p.name=name;}if(dealing)this.dealerMove(move,{chat:true});});
      return;
    }
    const player=s.players.find(p=>p.id===id);
    if(!player){
      if(text!==c.keyword||s.kicked.includes(id)||s.players.length>=MAX_PLAYERS)return;
      return this.commit(()=>{this.addPlayer(id,cleanText(String(event.user||''),40)||'观众',event.face);});
    }
    const face=safeFace(event.face);if(face)player.face=face;
    const r=s.round,move=s.phase==='running'?moveOf(text,c):null,now=this.now();
    const kind=!move?'chat':player.status==='waiting'||!r.hands[player.id]?'waiting':r.turn_id!==player.id?(r.hands[player.id].state==='playing'?'turn':'done'):now<(r.next_action_at||0)?'wait':move;
    player.message={text:text.slice(0,60),time:now,sequence:++s.sequence,kind};
    if(kind==='hit'||kind==='stand')return this.commit(()=>{this.move(player,kind);});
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
  // 庄家位置显示主播的昵称和头像；没拿到（没连直播间）就留着上一次的
  setDealer(anchor){return this.serial(()=>{
    const name=cleanText(anchor?.name,40),face=safeFace(anchor?.face),p=this.state.dealer_profile;
    if(!name&&!face||(!name||name===p.name)&&(!face||face===p.face))return;
    return this.commit(()=>{if(name)p.name=name;if(face)p.face=face;});
  });}
  // 切换平台时：进行中的暂停
  deactivate(){return this.serial(()=>{if(this.state.phase==='running')return this.commit(()=>{this.state.phase='paused';});});}
  async close(){await this.queue;}
}
module.exports={BlackjackGame,normalizeConfig,moveOf,handValue,isBlackjack,MAX_PLAYERS,DEAL_STEP_MS,HIT_GAP_MS,DEALER_START_MS,SETTLE_MS,DEALER};
