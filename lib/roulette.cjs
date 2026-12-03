const {EventEmitter}=require('node:events');
const {randomInt}=require('node:crypto');
const path=require('node:path');
const {readJson,atomicJson}=require('./storage.cjs');
const {safeFace}=require('./avatar.cjs');

// 西部轮盘：弹幕口令排队 → 每局打乱顺序轮流扣扳机（可以一口气连开几枪，也可以跳过让给下一位）→ 看谁中弹；一局结束自动开下一局，记录每人存活局数。
const MAX_PLAYERS=30,MAX_KICKED=500,MAX_SHOTS=30,MAX_STATS=300,BOARD_SIZE=10;
// 西部人物形象（public/roulette/assets 里的四张图），报名时按顺序轮流分配。
const CHARACTERS=['gambler','sheriff','cowgirl','gunslinger'];
// 一次开枪的动画：转弹巢 1.3 秒 → 咔嗒（再停 1.5 秒）或 砰（中弹画面停 4.7 秒）。连开几枪时，中间每多扣一下多 0.7 秒。
// 两次开枪之间至少隔这么久，画面才来得及演完；下一位的超时倒计时、下一局的倒计时，都从动画演完才开始算。
const SHOT_GAP_MS=2800,HIT_GAP_MS=6000,PULL_MS=700;
// 弹巢最多 99 格（弹幕「开枪99」最多也就两位数）；每局每人最多能跳过 10 次；跳过后画面喊一声「跳过」，停 1.5 秒再轮到下一位开枪
const MAX_CHAMBERS=99,MAX_SKIPS=10,SKIP_GAP_MS=1500;
// 连开很多枪时每一下更快：9 枪以内每下 0.7 秒，再多就把中间的咔嗒压在 6 秒左右（最快每下 0.09 秒）。
// 按要连开的枪数算、不按实际开了几枪算，免得观众从节奏快慢猜出会不会中途中弹。
function pullMs(count){return count<=9?PULL_MS:Math.max(90,Math.round(6000/(count-1)));}
const HOST={id:'host',name:'主播',face:''};
const MODES=['single','elimination'];
// 玩家状态：alive 这局还在；dead 淘汰赛里中弹出局；waiting 这局开打后才报名，下一局再上
const STATUSES=['alive','dead','waiting'];

function cleanText(value,max){return typeof value==='string'?value.trim().slice(0,max):'';}
function normalizeConfig(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('西部轮盘设置无效');
  // 旧存档里的 auto_fire_seconds（超时自动开枪，已删掉）直接忽略
  const {keyword='参与',fire_keyword='开枪',skip_keyword='跳过',chambers=7,bullets=1,skips=1,mode='single',auto_next_seconds=10,effects_volume=100,music_volume=100}=input;
  if(typeof keyword!=='string'||!keyword.trim()||keyword.trim().length>20)throw new Error('报名口令需要1～20个字');
  if(typeof fire_keyword!=='string'||!fire_keyword.trim()||fire_keyword.trim().length>20)throw new Error('开枪口令需要1～20个字');
  if(typeof skip_keyword!=='string'||!skip_keyword.trim()||skip_keyword.trim().length>20)throw new Error('跳过口令需要1～20个字');
  const fire=fire_keyword.trim(),skip=skip_keyword.trim();
  if(keyword.trim()===fire)throw new Error('报名口令和开枪口令不能一样');
  if(keyword.trim()===skip)throw new Error('报名口令和跳过口令不能一样');
  // 弹幕里先认开枪口令：跳过口令里带着开枪口令（比如「不开枪」）就永远跳不了
  if(skip.includes(fire)||fire.includes(skip))throw new Error('开枪口令和跳过口令不能一样，也不能一个包含另一个');
  if(!Number.isInteger(chambers)||chambers<2||chambers>MAX_CHAMBERS)throw new Error(`弹巢数需要2～${MAX_CHAMBERS}`);
  if(!Number.isInteger(bullets)||bullets<1||bullets>=chambers)throw new Error('子弹数需要1～弹巢数减1（至少留一个空膛）');
  if(!Number.isInteger(skips)||skips<0||skips>MAX_SKIPS)throw new Error(`每局跳过次数需要0（不能跳过）～${MAX_SKIPS}`);
  if(!MODES.includes(mode))throw new Error('玩法模式无效');
  if(!Number.isInteger(auto_next_seconds)||auto_next_seconds!==0&&(auto_next_seconds<3||auto_next_seconds>120))throw new Error('自动下一局需要0（关闭）或3～120秒');
  // 直播画面的声音：枪声音效、吉他配乐分开调，0～100（0 = 关掉）
  for(const volume of [effects_volume,music_volume])if(!Number.isInteger(volume)||volume<0||volume>100)throw new Error('音量需要0～100');
  return {keyword:keyword.trim(),fire_keyword:fire,skip_keyword:skip,chambers,bullets,skips,mode,auto_next_seconds,effects_volume,music_volume};
}
function playerId(event){
  const uid=String(event.uid??'');
  return uid&&uid!=='0'?'uid:'+uid:'name:'+String(event.user||'').trim();
}
const plainObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
// 连开几枪：弹幕「开枪3」「开枪 3」「开枪x3」「开3枪」「开三枪」都算；只发「开枪」= 1 枪。不是开枪弹幕返回 null。
const DIGITS={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
function chineseNumber(text){
  if(/^\d+$/.test(text))return Number(text);
  const m=/^([一二两三四五六七八九]?)(十?)([一二两三四五六七八九]?)$/.exec(text);
  if(!m||!m[2]&&(m[1]&&m[3]||!m[1]&&!m[3]))return null;
  return m[2]?(m[1]?DIGITS[m[1]]:1)*10+(m[3]?DIGITS[m[3]]:0):DIGITS[m[1]||m[3]];
}
const escapeRegExp=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function fireCount(text,keyword){
  const NUMBER='(\\d{1,2}|[一二两三四五六七八九十]{1,3})',chars=Array.from(keyword);
  let m=new RegExp(escapeRegExp(keyword)+'\\s*[x×*]?\\s*'+NUMBER).exec(text);
  // 口令拆成两半、数字夹在中间：「开」3「枪」
  if(!m&&chars.length>=2)m=new RegExp(escapeRegExp(chars.slice(0,-1).join(''))+'\\s*'+NUMBER+'\\s*'+escapeRegExp(chars.at(-1))).exec(text);
  if(m){const n=chineseNumber(m[1]);return n>0?n:1;}
  return text.includes(keyword)?1:null;
}
// 剩 left 格、里面有 live 发子弹，一口气连开 n 枪，至少中一发的概率
function volleyRisk(live,left,n){let safe=1;for(let i=0;i<n;i++)safe*=Math.max(0,left-live-i)/(left-i);return 1-safe;}

class RouletteGame extends EventEmitter{
  constructor(dir,{platform='bilibili',random=randomInt,now=Date.now,timers={setTimeout,clearTimeout}}={}){
    super();this.file=path.join(dir,'roulette.json');this.platform=platform;this.random=random;this.now=now;this.timers=timers;this.queue=Promise.resolve();this.timer=null;
  }
  async init(){
    const saved=await readJson(this.file,null);
    this.state={config:normalizeConfig(saved?.config),phase:saved?.phase||'enrolling',players:saved?.players||[],kicked:saved?.kicked||[],round:saved?.round||null,next_character:saved?.next_character||0,
      host_id:typeof saved?.host_id==='string'?saved.host_id:null,round_no:Number.isInteger(saved?.round_no)?saved.round_no:0,stats:plainObject(saved?.stats)?saved.stats:{},sequence:0};
    const s=this.state,r=s.round;
    if(!['enrolling','running','paused','finished'].includes(s.phase)||!Array.isArray(s.players)||s.players.length>MAX_PLAYERS||s.players.some(p=>!p||typeof p.id!=='string'||typeof p.name!=='string'||p.name.length>40)||new Set(s.players.map(p=>p.id)).size!==s.players.length||!Array.isArray(s.kicked)||s.kicked.length>MAX_KICKED||
      (s.phase!=='enrolling'&&(!r||!Array.isArray(r.cylinder)||!Array.isArray(r.shots)||!s.players.length)))throw new Error('西部轮盘存档无效，原文件已保留');
    for(const p of s.players){p.face=safeFace(p.face);if(!CHARACTERS.includes(p.character))p.character=CHARACTERS[0];if(!STATUSES.includes(p.status))p.status='alive';delete p.message;}
    for(const [id,stat] of Object.entries(s.stats))if(!plainObject(stat)||typeof stat.name!=='string'||!Number.isInteger(stat.played)||!Number.isInteger(stat.survived))delete s.stats[id];
    // 旧存档的局里没有跳过记录
    if(r){if(!plainObject(r.skips))r.skips={};if(!Array.isArray(r.skip_log))r.skip_log=[];if(!plainObject(r.last_skip))r.last_skip=null;}
    if(r&&r.turn_id&&!s.players.some(p=>p.id===r.turn_id))r.turn_id=this.nextAlive(-1)?.id??null;
    if(!s.players.some(p=>p.id===s.host_id))s.host_id=null;
    if(s.phase==='running')s.phase='paused';
    // 软件重开后不自动接着开下一局，等主播点
    if(r)r.next_round_at=null;
    return this;
  }
  snapshot(){
    const st=this.state,s=structuredClone({...st,platform:this.platform,now:this.now(),max_players:MAX_PLAYERS,max_chambers:MAX_CHAMBERS,shot_gap_ms:SHOT_GAP_MS,hit_gap_ms:HIT_GAP_MS,pull_ms:PULL_MS,skip_gap_ms:SKIP_GAP_MS});
    delete s.kicked;delete s.stats;
    s.leaderboard=this.leaderboard();
    if(s.round){
      const r=st.round;
      // 弹巢里哪格有子弹不能提前给画面（观众会从网页里看到），只给打出去的格子。
      s.round.cylinder=r.cylinder.map((loaded,i)=>r.fired.includes(i)?loaded?'live':'spent':s.phase==='finished'?loaded?'live':'empty':'unknown');
      // 下一枪的中弹概率：剩下几格、里面还有几发。按规则本来就能推出来，不算泄露位置。
      if(['running','paused'].includes(s.phase)){const rest=r.cylinder.slice(r.position);s.round.odds={live:rest.filter(Boolean).length,left:rest.length};}
    }
    return s;
  }
  leaderboard(){
    return Object.entries(this.state.stats).map(([id,x])=>({id,name:x.name,face:x.face||'',character:x.character||CHARACTERS[0],played:x.played,survived:x.survived}))
      .filter(x=>x.played>0).sort((a,b)=>b.survived-a.survived||a.played-b.played||a.name.localeCompare(b.name)).slice(0,BOARD_SIZE);
  }
  serial(work){const run=this.queue.then(work);this.queue=run.catch(()=>{});return run;}
  async commit(work){
    const before=structuredClone(this.state);
    try{
      if(work()===false)return this.snapshot();
      await atomicJson(this.file,this.state,{compact:true});
    }catch(error){this.state=before;throw error;}
    this.schedule();
    const next=this.snapshot();this.emit('state',next);return next;
  }
  // 定时器：一局结束后倒计时自动开下一局
  schedule(){
    this.timers.clearTimeout(this.timer);this.timer=null;
    const s=this.state,r=s.round;
    const later=(at,work)=>{
      this.timer=this.timers.setTimeout(()=>{this.timer=null;this.serial(work).catch(error=>this.emit('error-message',error.message));},Math.max(0,at-this.now()));
      this.timer?.unref?.();
    };
    if(s.phase==='finished'&&r?.next_round_at){
      const at=r.next_round_at;
      later(at,()=>{
        const cur=this.state.round;
        if(this.state.phase!=='finished'||cur?.next_round_at!==at)return;
        return this.commit(()=>{if(this.enough())this.newRound();else cur.next_round_at=null;});
      });
    }
  }
  need(){return this.state.config.mode==='elimination'?2:1;}
  enough(){return this.state.players.length>=this.need();}
  alive(){return this.state.players.filter(p=>p.status==='alive');}
  nextAlive(fromIndex){
    const list=this.state.players;
    for(let step=1;step<=list.length;step++){const p=list[(fromIndex+step)%list.length];if(p&&p.status==='alive')return p;}
    return null;
  }
  // 这一局的规则（弹巢、子弹、玩法）：开局时从设置里抄一份放在局里；打到一半改了设置会马上换上（reloadRules）
  rules(){return this.state.round?.rules||this.state.config;}
  load(rules=this.rules()){
    // 装弹 + 转轮：随机挑 bullets 个格子放子弹，从第 0 格开始依次往下打
    const {chambers,bullets}=rules,cylinder=Array(chambers).fill(false);
    let left=bullets;while(left){const i=this.random(chambers);if(!cylinder[i]){cylinder[i]=true;left--;}}
    return cylinder;
  }
  // 游戏中改了弹巢/子弹/玩法：按新设置重新装弹、从第一格开始；人、顺序、轮到谁、开枪记录都不变。画面看 rules_changed_at 喊一声「装弹」
  reloadRules(){
    const s=this.state,r=s.round,c=s.config;
    r.rules={chambers:c.chambers,bullets:c.bullets,mode:c.mode};
    r.cylinder=this.load(r.rules);r.position=0;r.fired=[];r.reloads++;r.rules_changed_at=this.now();
  }
  setTurn(player){const r=this.state.round;r.turn_id=player?.id??null;r.turn_token=(r.turn_token||0)+1;r.turn_started_at=Math.max(this.now(),r.next_shot_at||0);}
  newRound(){
    const s=this.state;
    for(const p of s.players){p.status='alive';delete p.message;}
    s.round_no++;
    const c=s.config,rules={chambers:c.chambers,bullets:c.bullets,mode:c.mode};
    // skips：这局每人已经跳过几次；skip_log：跳过记录（控制台开枪记录里一起显示）；last_skip：最近一次跳过（画面喊「跳过」用）
    s.round={number:s.round_no,rules,cylinder:this.load(rules),position:0,fired:[],shots:[],reloads:0,turn_id:null,turn_token:0,turn_started_at:this.now(),next_shot_at:0,loser_ids:[],winner_id:null,next_round_at:null,skips:{},skip_log:[],last_skip:null};
    // 每局都把开枪顺序打乱（洗牌），谁先谁后看运气
    const list=s.players;for(let i=list.length-1;i>0;i--){const j=this.random(i+1);[list[i],list[j]]=[list[j],list[i]];}
    this.setTurn(list[0]);s.phase='running';
  }
  // 一局结束：记战绩，动画演完后开始倒数下一局
  finish(winnerId=null){
    const s=this.state,r=s.round;
    s.phase='finished';r.turn_id=null;r.winner_id=winnerId;
    for(const p of s.players){
      if(p.status==='waiting')continue;
      const stat=s.stats[p.id]||(s.stats[p.id]={name:p.name,played:0,survived:0});
      stat.name=p.name;stat.face=p.face;stat.character=p.character;stat.played++;if(!r.loser_ids.includes(p.id))stat.survived++;
      delete s.stats[p.id];s.stats[p.id]=stat;// 挪到最后 = 最近玩过，超上限时先删最久没玩的
    }
    const ids=Object.keys(s.stats);for(const id of ids.slice(0,Math.max(0,ids.length-MAX_STATS)))delete s.stats[id];
    r.next_round_at=s.config.auto_next_seconds?Math.max(this.now(),r.next_shot_at||0)+s.config.auto_next_seconds*1000:null;
  }
  // 扣扳机：一口气连开 count 枪（最多开到弹巢剩下的格数），任意一枪有子弹就中弹、后面的不再开。
  // 返回 false 表示这次不算（动画还没演完），不存档。
  fire(player,{count=1,auto=false,host=false}={}){
    const s=this.state,r=s.round,now=this.now();
    if(!player)return false;
    if(now<(r.next_shot_at||0)){if(host)throw new Error('上一个动画还没演完，稍等一下');return false;}
    const left=r.cylinder.length-r.position,live=r.cylinder.slice(r.position).filter(Boolean).length;
    const want=Math.max(1,Math.min(Number.isInteger(count)?count:1,left)),chambers=[];
    let hit=false;
    while(chambers.length<want&&!hit){const chamber=r.position++;chambers.push(chamber);r.fired.push(chamber);hit=r.cylinder[chamber];}
    const gap=pullMs(want);
    r.next_shot_at=now+(hit?HIT_GAP_MS:SHOT_GAP_MS)+(chambers.length-1)*gap;
    const shot={id:player.id,name:player.name,face:player.face,character:player.character,hit,chamber:chambers.at(-1),chambers,count:want,pull_ms:gap,risk:Math.round(volleyRisk(live,left,want)*1000)/1000,
      auto,host,anchor:player.id===s.host_id,time:now,number:(r.shots[0]?.number||0)+1};
    r.shots.unshift(shot);r.shots.length=Math.min(r.shots.length,MAX_SHOTS);
    if(hit){
      r.loser_ids.push(player.id);
      if(this.rules().mode==='single')return this.finish();
      player.status='dead';
      const alive=this.alive();
      if(alive.length<=1)return this.finish(alive[0]?.id??null);
      // 淘汰赛：有人中弹就重新装弹、转轮，下一位接着来
      r.cylinder=this.load();r.position=0;r.fired=[];r.reloads++;
    }else if(r.position>=r.cylinder.length){r.cylinder=this.load();r.position=0;r.fired=[];r.reloads++;}
    this.setTurn(this.nextAlive(s.players.findIndex(p=>p.id===player.id)));
  }
  // 为什么这次跳不了（能跳返回 null）。host = 主播在控制台替别人跳过（比如挂机的人）：不限次数、也不占他自己的次数。
  skipProblem(player,{host=false}={}){
    const s=this.state,r=s.round;
    if(this.now()<(r.next_shot_at||0))return {code:'wait',message:'上一个动画还没演完，稍等一下'};
    const next=this.nextAlive(s.players.findIndex(p=>p.id===player.id));
    if(!next||next.id===player.id)return {code:'alone',message:'只剩这一位在打，没有人能接这一枪'};
    if(!host&&(r.skips[player.id]||0)>=s.config.skips)return {code:'noskip',message:s.config.skips?`这局的 ${s.config.skips} 次跳过已经用完了`:'设置里每局跳过次数是 0，不能跳过'};
    return null;
  }
  // 跳过：把这一枪让给下一位，弹巢不转、中弹概率原样留给他
  skip(player,{host=false}={}){
    const s=this.state,r=s.round,now=this.now();
    const problem=this.skipProblem(player,{host});if(problem)throw new Error(problem.message);
    const used=r.skips[player.id]||0,next=this.nextAlive(s.players.findIndex(p=>p.id===player.id));
    if(!host)r.skips[player.id]=used+1;
    const entry={id:player.id,name:player.name,face:player.face,character:player.character,anchor:player.id===s.host_id,host,to:next.id,to_name:next.name,time:now,left:host?null:s.config.skips-used-1};
    r.last_skip=entry;r.skip_log.unshift(entry);r.skip_log.length=Math.min(r.skip_log.length,MAX_SHOTS);
    r.next_shot_at=now+SKIP_GAP_MS;
    this.setTurn(next);
  }
  action(input){return this.serial(()=>this.commit(()=>{
    if(!input||typeof input!=='object')throw new Error('西部轮盘操作无效');
    const s=this.state;
    switch(input.action){
      // 设置随时能改，保存后马上生效；游戏中改了弹巢、子弹、玩法，这一局马上重新装弹
      case 'configure':{
        const next=normalizeConfig({...s.config,...input.config}),r=s.round;
        // 打到一半改了弹巢/子弹/玩法：这一局马上换上（重新装弹），不用等下一局
        const reload=['running','paused'].includes(s.phase)&&!!r&&['chambers','bullets','mode'].some(k=>next[k]!==this.rules()[k]);
        if(reload&&this.now()<(r.next_shot_at||0))throw new Error('这一枪的动画还没演完，演完再保存（弹巢、子弹、玩法会马上换上）');
        if(reload&&next.mode==='elimination'&&this.alive().length<2)throw new Error('这局只剩一个人在打，现在改不了淘汰赛');
        s.config=next;
        if(reload)this.reloadRules();
        if(s.phase==='finished'&&r)r.next_round_at=r.next_round_at&&s.config.auto_next_seconds?Math.max(this.now(),r.next_shot_at||0)+s.config.auto_next_seconds*1000:null;
        break;
      }
      // 音量只影响画面，游戏进行中也能随时调
      case 'volume':
        s.config=normalizeConfig({...s.config,effects_volume:input.effects_volume??s.config.effects_volume,music_volume:input.music_volume??s.config.music_volume});break;
      case 'start':
        if(s.phase!=='enrolling')throw new Error('本轮已经开始');
        if(!this.enough())throw new Error(s.config.mode==='elimination'?'淘汰赛至少需要两位玩家':'至少需要一位观众报名');
        this.newRound();break;
      // 重开本轮 / 下一局：随时都能点（报名阶段点就是直接开局），用最新的设置重新洗牌、装弹
      case 'restart':
        if(!this.enough())throw new Error(s.config.mode==='elimination'?'淘汰赛至少需要两位玩家':'至少需要一位观众报名');
        this.newRound();break;
      // 停在这局：取消自动下一局的倒计时
      case 'hold':
        if(s.phase!=='finished')throw new Error('这局还没结束');
        s.round.next_round_at=null;break;
      case 'pause':if(s.phase!=='running')throw new Error('当前没有正在进行的游戏');s.phase='paused';break;
      case 'resume':if(s.phase!=='paused')throw new Error('当前游戏没有暂停');s.phase='running';s.round.turn_started_at=Math.max(this.now(),s.round.next_shot_at||0);s.round.turn_token++;break;
      case 'reset':s.phase='enrolling';s.players=[];s.kicked=[];s.round=null;s.next_character=0;s.host_id=null;break;
      case 'clear_stats':s.stats={};break;
      // 主播在控制台开枪：轮到主播自己 = 主播开枪（能选连开几枪）；轮到别人 = 替他扣一下扳机
      case 'fire':{
        if(s.phase!=='running')throw new Error(s.phase==='paused'?'游戏已暂停，继续后才能开枪':'游戏还没开始');
        const turn=s.players.find(p=>p.id===s.round.turn_id),self=!!turn&&turn.id===s.host_id;
        const count=input.count??1;
        if(!Number.isInteger(count)||count<1||count>MAX_CHAMBERS)throw new Error(`连开枪数需要 1～${MAX_CHAMBERS}`);
        if(count>1&&!self)throw new Error('只有轮到主播自己时才能连开，替观众只能扣一下');
        this.fire(turn,{host:!self,count});break;
      }
      // 主播在控制台点「跳过」：轮到主播自己 = 用主播自己的跳过次数；轮到别人 = 替他跳过（挂机不开枪时用），不限次数
      case 'skip':{
        if(s.phase!=='running')throw new Error(s.phase==='paused'?'游戏已暂停，继续后才能跳过':'游戏还没开始');
        const turn=s.players.find(p=>p.id===s.round.turn_id);
        if(!turn)throw new Error('现在没有轮到谁');
        this.skip(turn,{host:turn.id!==s.host_id});break;
      }
      // 主播加入：用当前直播间的主播账号，之后主播自己发的弹幕也认得出来；没连直播间时用一个「主播」位
      case 'host_join':{
        const anchor=input.anchor&&typeof input.anchor==='object'?input.anchor:{},uid=/^[1-9]\d{0,24}$/.test(String(anchor.uid||''))?String(anchor.uid):'';
        const id=uid?'uid:'+uid:'host:self';
        if(s.host_id===id)throw new Error('主播已经在名单里了');
        if(!s.players.some(p=>p.id===id))this.addPlayer(id,cleanText(anchor.name,40)||'主播',anchor.face);
        s.host_id=id;break;
      }
      // 手动指定 / 取消主播账号（抖音偶尔认不出主播时用）
      case 'set_host':{
        if(input.id!==null&&!s.players.some(p=>p.id===input.id))throw new Error('这位观众已经不在名单里了');
        s.host_id=input.id;break;
      }
      case 'kick':{
        const index=s.players.findIndex(p=>p.id===input.id);
        if(index<0)throw new Error('这位观众已经不在名单里了');
        const r=s.round,wasTurn=r?.turn_id===input.id;
        s.players.splice(index,1);if(s.host_id===input.id)s.host_id=null;
        if(input.idle!==true&&!s.kicked.includes(input.id)){s.kicked.push(input.id);if(s.kicked.length>MAX_KICKED)s.kicked.shift();}
        if(!s.players.length&&s.phase!=='enrolling'){s.phase='enrolling';s.round=null;break;}
        if(r&&['running','paused'].includes(s.phase)){
          const alive=this.alive();
          if(!alive.length||this.rules().mode==='elimination'&&alive.length<=1)this.finish(alive[0]?.id??null);
          else if(wasTurn)this.setTurn(this.nextAlive(index-1));
        }
        break;
      }
      case 'reorder':{
        const ids=input.ids,byId=new Map(s.players.map(p=>[p.id,p]));
        if(!Array.isArray(ids)||ids.length!==s.players.length||new Set(ids).size!==ids.length||ids.some(id=>!byId.has(id)))throw new Error('名单已更新，请按当前完整名单重新排序');
        s.players=ids.map(id=>byId.get(id));break;
      }
      case 'character':{
        const p=s.players.find(p=>p.id===input.id);
        if(!p)throw new Error('这位观众已经不在名单里了');
        if(!CHARACTERS.includes(input.character))throw new Error('人物形象无效');
        p.character=input.character;break;
      }
      default:throw new Error('未知西部轮盘操作');
    }
  }));}
  // 随时都能报名：这局已经开打的话先排着，下一局再上
  addPlayer(id,name,face){
    const s=this.state;
    if(s.players.length>=MAX_PLAYERS)throw new Error(`报名人数已满 ${MAX_PLAYERS} 人`);
    const player={id,name:name||'观众',face:safeFace(face),character:CHARACTERS[s.next_character%CHARACTERS.length],status:['running','paused'].includes(s.phase)?'waiting':'alive'};
    s.next_character=(s.next_character+1)%CHARACTERS.length;
    s.players.push(player);s.kicked=s.kicked.filter(k=>k!==id);return player;
  }
  receiveChat(event){return this.serial(async()=>{
    const s=this.state;
    if(typeof event.text!=='string')return;
    const id=playerId(event),text=event.text.trim();
    if(id==='name:')return;
    // 主播本人发的弹幕：账号对上了就是主播那一位（抖音隐藏了 uid 时也能对回去）
    const player=s.players.find(p=>p.id===id)||(event.anchor&&s.host_id?s.players.find(p=>p.id===s.host_id):undefined);
    if(!player){
      if(text!==s.config.keyword||s.kicked.includes(id)||s.players.length>=MAX_PLAYERS)return;
      return this.commit(()=>{const p=this.addPlayer(id,cleanText(String(event.user||''),40)||'观众',event.face);if(event.anchor)s.host_id=p.id;});
    }
    const becomesHost=!!event.anchor&&s.host_id!==player.id;
    const face=safeFace(event.face);if(face)player.face=face;
    const count=s.phase==='running'?fireCount(text,s.config.fire_keyword):null;
    // 跳过：弹幕里有跳过口令（又没有开枪口令）
    const skipping=s.phase==='running'&&count===null&&text.includes(s.config.skip_keyword);
    const now=this.now();
    let kind=count===null&&!skipping?'chat':player.status==='waiting'?'waiting':player.status==='dead'?'dead':s.round.turn_id!==player.id?'turn':now<(s.round.next_shot_at||0)?'wait':skipping?'skip':'fire';
    // 跳不了：次数用完（或设置成 0）、只剩他一个人
    if(kind==='skip')kind=this.skipProblem(player)?.code||'skip';
    player.message={text:text.slice(0,60),time:now,sequence:++s.sequence,kind};
    if(kind==='fire'||kind==='skip'||becomesHost)return this.commit(()=>{if(becomesHost)s.host_id=player.id;if(kind==='fire')this.fire(player,{count});if(kind==='skip')this.skip(player);});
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
  // 切换平台时：进行中的暂停，倒数中的下一局取消
  deactivate(){return this.serial(()=>{
    const s=this.state;
    if(s.phase==='running')return this.commit(()=>{s.phase='paused';});
    if(s.phase==='finished'&&s.round?.next_round_at)return this.commit(()=>{s.round.next_round_at=null;});
  });}
  async close(){this.timers.clearTimeout(this.timer);this.timer=null;await this.queue;}
}
module.exports={RouletteGame,normalizeConfig,fireCount,volleyRisk,pullMs,MAX_PLAYERS,MAX_CHAMBERS,MAX_SKIPS,CHARACTERS,SHOT_GAP_MS,HIT_GAP_MS,PULL_MS,SKIP_GAP_MS,HOST};
