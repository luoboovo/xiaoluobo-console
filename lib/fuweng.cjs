const {EventEmitter}=require('node:events');
const path=require('node:path');
const crypto=require('node:crypto');
const {readJson,atomicJson}=require('./storage.cjs');
const {safeFace}=require('./avatar.cjs');
const core=require('./fuweng-core.cjs');
const BOARD=require('../public/fuweng/board.json');

// 像素大富翁：观众按参与的先后编号，轮到几号几号摇，一个一个走地图。规则和节奏在 fuweng-core.cjs（服务器上真的按时间走），
// 这里管存档、设置校验、控制台操作，把引擎的每一步（cue）推给直播画面去演。
// 两种玩法：property 大富翁（买地、过路费、地标）；reward 奖励玩法（每一格都是主播写的奖励或惩罚）。
// 两种参加方式：danmaku 弹幕参加（发「参与」、开始后发「摇」）；scan 扫码参加（手机打开 /fuweng/play/?k=访问码，
// 自己起名、选棋子、摇骰子、选路、选买不买、看自己抽到的卡片；手机连接在 fuweng-hub.cjs）。
const MAX_ITEMS=50,MAX_ITEM_LEN=30,SAVE_DELAY_MS=1500;
const CUES=['turn','roll','hop','fork','chosen','ask','result','turn-end','idle','finish'];
const newKey=()=>crypto.randomBytes(9).toString('base64url');
const newToken=()=>crypto.randomBytes(18).toString('base64url');
const HOST_ID='host';
const sameToken=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&a.length>0&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));

function keywordOf(value,label){
  if(typeof value!=='string'||!value.trim()||value.trim().length>20)throw new Error(`${label}需要1～20个字`);
  return value.trim();
}
function intIn(value,min,max,label){
  if(!Number.isInteger(value)||value<min||value>max)throw new Error(`${label}需要 ${min}～${max}`);
  return value;
}
function listOf(value,label,{allowEmpty=false}={}){
  if(!Array.isArray(value))throw new Error(`${label}格式不对`);
  const list=[...new Set(value.map(x=>typeof x==='string'?x.trim():'').filter(Boolean))];
  if(list.length>MAX_ITEMS)throw new Error(`${label}最多 ${MAX_ITEMS} 条`);
  if(list.some(x=>x.length>MAX_ITEM_LEN))throw new Error(`${label}每条最多 ${MAX_ITEM_LEN} 个字`);
  if(!allowEmpty&&!list.length)throw new Error(`${label}至少要写一条`);
  return list;
}
function normalizeConfig(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('大富翁设置无效');
  const d=core.defaultConfig(),c={...d,...input};
  if(!core.MODES.includes(c.mode))throw new Error('玩法无效');
  if(!core.JOIN_MODES.includes(c.join_mode))throw new Error('参加方式无效');
  const roll=keywordOf(c.roll_keyword,'摇骰口令'),join=keywordOf(c.join_keyword,'参加口令');
  if(/^[12左右]$/.test(roll)||/^[12左右]$/.test(join))throw new Error('口令不能是 1、2、左、右（岔路口选路用）');
  if(join.includes(roll))throw new Error('参加口令里不能带着摇骰口令（会被当成摇骰子）');
  const rewards=listOf(c.rewards,'奖励列表',{allowEmpty:true}),penalties=listOf(c.penalties,'惩罚列表',{allowEmpty:true});
  if(!rewards.length&&!penalties.length)throw new Error('奖励和惩罚至少要写一条');
  const start=intIn(c.start_coins,100,100000,'起始金币'),target=intIn(c.target_coins,0,10000000,'目标金额');
  if(target&&target<=start)throw new Error(`目标金额要比起始金币（${start}）多；填 0 就是不结束`);
  return {
    mode:c.mode,join_mode:c.join_mode,join_keyword:join,roll_keyword:roll,choose_keywords:d.choose_keywords,
    start_coins:start,target_coins:target,start_bonus:intIn(c.start_bonus,0,10000,'路过起点奖励'),
    max_players:d.max_players,
    fork_seconds:intIn(c.fork_seconds,3,30,'岔路口选路秒数'),card_seconds:intIn(c.card_seconds,3,120,'卡片停留秒数'),
    card_countdown:c.card_countdown===true,skip_seconds:intIn(c.skip_seconds,0,300,'没摇跳过秒数'),
    dares:listOf(c.dares,'大冒险列表'),rewards,penalties,reward_percent:intIn(c.reward_percent,0,100,'奖励格比例'),
  };
}

class FuwengGame extends EventEmitter{
  constructor(dir,{platform='bilibili',random=Math.random,now=Date.now,sleep}={}){
    super();this.file=path.join(dir,'fuweng.json');this.platform=platform;this.random=random;this.now=now;this.sleep=sleep;
    this.saveTimer=null;this.saving=Promise.resolve();
  }
  async init(){
    const saved=await readJson(this.file,null);
    let config;try{config=normalizeConfig(saved?.config||{});}catch{config=normalizeConfig();}
    const engine=this.engine=new core.Game(BOARD,{config,random:this.random,now:this.now,sleep:this.sleep});
    if(saved)engine.load(saved);
    // 扫码链接的访问码：换新链接后旧链接和手机上存着的凭证都作废
    this.key=typeof saved?.key==='string'&&saved.key.length>=8?saved.key:newKey();
    // 主播端凭证：只在本机端口认（见 fuweng-hub），换新扫码链接也不变
    this.hostToken=typeof saved?.host_token==='string'&&saved.host_token.length>=16?saved.host_token:newToken();
    this.hostProfile={name:'主播',face:''};
    const host=engine.state.players.find(p=>p.id===HOST_ID);if(host)host.claim=this.hostToken;
    engine.on('state',()=>{this.emit('state',this.snapshot());this.scheduleSave();});
    for(const type of CUES)engine.on(type,data=>this.emit('cue',{type,data:data??null,time:this.now()}));
    engine.on('error-message',message=>this.emit('error-message',message));
    return this;
  }
  get state(){return this.engine.state;}
  snapshot(){return {...this.engine.snapshot(),platform:this.platform,now:this.now(),running:this.engine.running,timing:core.T};}
  scheduleSave(){
    if(this.saveTimer)return;
    this.saveTimer=setTimeout(()=>{this.saveTimer=null;this.flush().catch(error=>this.emit('error-message',`存档失败：${error.message}`));},SAVE_DELAY_MS);
  }
  flush(){
    clearTimeout(this.saveTimer);this.saveTimer=null;
    const data={config:this.engine.config,key:this.key,host_token:this.hostToken,...structuredClone(this.engine.saveData())};
    this.saving=this.saving.catch(()=>{}).then(()=>atomicJson(this.file,data,{compact:true}));
    return this.saving;
  }
  async action(input){
    const e=this.engine,a=input?.action;
    if(a==='configure'){
      const config=normalizeConfig({...e.config,...(input.config||{})});
      // 只把改了的项交给引擎：没改列表就不重新撒奖惩格
      const changed=Object.fromEntries(Object.entries(config).filter(([k,v])=>JSON.stringify(v)!==JSON.stringify(e.config[k])));
      if(Object.keys(changed).length)e.configure(changed);
    }else if(a==='reshuffle'){
      if(e.mode!=='reward')throw new Error('奖励玩法才有奖惩格');
      e.reshuffle();
    }else if(a==='finish_card'){
      if(!e.finishDare())throw new Error('现在没有卡片在等');
      e.pushState();
    }else if(a==='kick'){
      if(typeof input.id!=='string'||!e.find(input.id))throw new Error('找不到这位玩家');
      e.kick(input.id);
    }else if(a==='unseat'){
      // 让座：清掉这个号码绑定的手机（换手机、坐错号码时用）
      const p=e.find(input.id);if(!p||p.via==='host')throw new Error('找不到这位玩家');
      delete p.claim;e.pushState();
    }else if(a==='start'){
      e.start();
    }else if(a==='restart'){
      e.restart();
    }else if(a==='new_key'){
      this.key=newKey();
      for(const p of e.state.players)if(p.via!=='host')delete p.claim;
      this.emit('key');e.pushState();
    }else if(a==='skip_turn'){
      if(!e.skipTurn())throw new Error('现在没有在等人摇骰子');
    }else if(a==='clear_players'){
      e.clearPlayers();
    }else if(a==='demo'){
      // 没连直播间也能试：模拟几位观众参加，轮到他们时自己摇（自动买地）
      const n=intIn(input.count??1,1,10,'试玩人数');
      for(let i=0,id=1;i<n&&id<=e.config.max_players;id++)if(!e.find('uid:demo-'+id)){i++;e.join({uid:'demo-'+id,user:'试玩观众'+id},{via:'demo'});}
      e.pushState();
    }else throw new Error('未知操作');
    await this.flush();
    return this.snapshot();
  }
  receiveChat(event){
    if(!event||typeof event.text!=='string')return;
    this.engine.receiveChat({uid:event.uid,user:event.user,text:event.text,face:safeFace(event.face)});
  }
  rememberFace(event){
    const face=safeFace(event?.face);if(!face)return Promise.resolve();
    const p=this.engine.find(core.playerId(event));
    if(p&&p.face!==face){p.face=face;this.engine.pushState();}
    return Promise.resolve();
  }
  // ---------- 扫码玩家（手机）----------
  checkKey(key){return sameToken(key,this.key);}
  checkHost(token){return sameToken(token,this.hostToken);}
  // 连上直播间后，主播的棋子用主播账号的昵称和头像
  setHostProfile(anchor){
    const name=typeof anchor?.name==='string'&&anchor.name.trim()?anchor.name.trim().slice(0,12):'主播',face=safeFace(anchor?.face)||'';
    if(name===this.hostProfile.name&&face===this.hostProfile.face)return;
    this.hostProfile={name,face};
    const host=this.engine.state.players.find(p=>p.id===HOST_ID);
    if(host){if(!host.renamed)host.name=name;host.face=face;this.engine.pushState();}
  }
  // 还要几个人才到他（算上正在走、正在等的那一位）
  ahead(me){
    const s=this.engine.state,list=s.players,now=s.turn||s.waiting||this.engine.nextPlayer(s.last);
    return (list.indexOf(me)-Math.max(0,list.findIndex(p=>p.id===now?.id))+list.length)%list.length;
  }
  byToken(token){return typeof token==='string'&&token?this.engine.state.players.find(p=>sameToken(p.claim,token)):undefined;}
  // 手机上看到的：自己的状态、要做的选择、自己抽到的卡片，再加上大家的榜单
  playerView(token){
    const e=this.engine,snap=e.snapshot(),me=this.byToken(token),c=e.config;
    const mine=me&&snap.players.find(p=>p.id===me.id);
    const prompt=snap.prompt&&me&&snap.prompt.id===me.id?snap.prompt:null;
    const counts=Object.fromEntries(core.PIECES.map(k=>[k,0]));for(const p of e.state.players)counts[p.piece]=(counts[p.piece]||0)+1;
    return {phase:snap.phase,mode:snap.mode,join_mode:c.join_mode,host:this.checkHost(token),host_name:this.hostProfile.name,now:this.now(),max_players:c.max_players,full:e.state.players.length>=c.max_players,
      finished:snap.finished,config:{start_coins:c.start_coins,target_coins:c.mode==='property'?c.target_coins:0,fork_seconds:c.fork_seconds,card_seconds:c.card_seconds},pieces:core.PIECES.map(id=>({id,count:counts[id]})),
      turn:snap.turn&&{id:snap.turn.id,name:snap.turn.name,seat:snap.turn.seat,phase:snap.turn.phase,roll:snap.turn.roll},waiting:snap.waiting,
      me:mine?{id:mine.id,name:mine.name,piece:mine.piece,color:mine.color,coins:mine.coins,assets:mine.assets,lands:mine.lands,tile:mine.tile,rewards:mine.rewards,penalties:mine.penalties,
        seat:mine.seat,cards:me.cards||[],ahead:this.ahead(me),jam:me.jam,my_turn:snap.waiting?.id===me.id,walking:snap.turn?.id===me.id}:null,
      prompt,leaderboard:snap.leaderboard,players:snap.players.map(p=>({id:p.id,tile:p.tile,color:p.color})),pending_restart:snap.pending_restart,
      // 选号码入座用：号码、名字、棋子、有没有人坐了（主播的位子不给观众选）
      seats:me?[]:snap.players.filter(p=>p.via!=='host').map(p=>({seat:p.seat,name:p.name,piece:p.piece,taken:p.claimed})).sort((a,b)=>a.seat-b.seat),join_keyword:c.join_keyword};
  }
  // input.host 只由 fuweng-hub 设（本机端口、带主播凭证的连接），手机发来的同名字段会被盖掉
  async playerAction(input){
    const e=this.engine,c=e.config,type=input?.type;
    if(type==='join'&&input.host===true){
      if(!core.PIECES.includes(input.piece))throw new Error('先选一个棋子');
      const before=e.find(HOST_ID);if(before)return {token:this.hostToken,player:before};
      const typed=typeof input.name==='string'?input.name.trim().slice(0,12):'';
      const p=e.join({user:typed||this.hostProfile.name,face:this.hostProfile.face},{via:'host',id:HOST_ID,piece:input.piece,claim:this.hostToken});
      if(!p)throw new Error(`人满了（最多 ${c.max_players} 人），先踢掉一位再加入`);
      if(typed&&typed!==this.hostProfile.name)p.renamed=true;
      e.pushState();this.scheduleSave();
      return {token:this.hostToken,player:p};
    }
    if(c.join_mode!=='scan'&&this.byToken(input?.token)?.via!=='host')throw new Error(`主播现在用的是弹幕玩法，回直播间发弹幕「${c.join_keyword}」就能加入`);
    // 观众入座：先在直播间发弹幕报名拿到号码，再在手机上点自己的号码
    if(type==='claim'){
      const p=Number.isInteger(input.seat)?e.bySeat(input.seat):null;
      if(!p||p.via==='host')throw new Error(`没有这个号码：先在直播间发弹幕「${c.join_keyword}」报名`);
      const mine=this.byToken(input.token);
      if(mine===p)return {token:input.token,player:p};
      if(p.claim)throw new Error('这个号码已经有人坐了；坐错了请主播在控制台点「让座」');
      // 换号码：凭证跟着手机走，旧号码空出来
      if(mine)delete mine.claim;
      p.claim=mine?input.token:newToken();
      e.pushState();this.scheduleSave();
      return {token:p.claim,player:p};
    }
    if(type==='join')throw new Error(`先在直播间发弹幕「${c.join_keyword}」报名，再点自己的号码`);
    const me=this.byToken(input?.token);
    if(!me)throw new Error('你还没入座（或者主播换了新链接、点了让座），重新点一下自己的号码');
    switch(type){
      case 'piece':
        if(!core.PIECES.includes(input.piece))throw new Error('没有这个棋子');
        if(e.state.turn?.id===me.id)throw new Error('正在走的时候不能换棋子');
        me.piece=input.piece;break;
      case 'rename':{
        if(me.via!=='host')throw new Error('名字跟着直播间昵称走，不能改');
        const name=typeof input.name==='string'?input.name.trim().slice(0,12):'';if(!name)throw new Error('名字不能空着');
        me.name=name;if(me.via==='host')me.renamed=true;break;
      }
      case 'roll':{
        const r=e.roll(me);
        if(r==='not-running')throw new Error(e.state.phase==='running'?'马上重开，等一下':e.state.phase==='finished'?'这一局结束了，等主播开下一局':'还没开始：等主播点「开始游戏」');
        if(r==='not-turn'){const w=e.state.turn||e.state.waiting;throw new Error(`还没轮到你，你是 ${me.seat} 号${w?`，现在是 ${w.seat} 号`:''}`);}
        return {result:r};
      }
      case 'answer':
        if(!e.answer(me.id,input.index))throw new Error('现在不用你选');
        return {};
      case 'leave':
        // 观众离座：只解开手机，玩家和进度都留着；主播退出就是离开游戏
        if(me.via!=='host'){delete me.claim;break;}
        if(e.state.turn?.id===me.id)throw new Error('正在走的时候不能退出');
        e.kick(me.id);this.scheduleSave();return {};
      default:throw new Error('未知操作');
    }
    e.pushState();
    return {};
  }
  // 正在用的平台：打开控制台、切回来时接着轮到的那一位
  resume(){this.engine.resume();}
  // 切换平台：停下轮流（正在走的那一位走完就停）
  async deactivate(){this.engine.halt();this.engine.pushState();}
  async close(){this.engine.halt();await this.flush();}
}
module.exports={FuwengGame,normalizeConfig,BOARD};
