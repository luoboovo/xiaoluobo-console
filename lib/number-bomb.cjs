const {EventEmitter}=require('node:events');
const {randomInt}=require('node:crypto');
const path=require('node:path');
const {readJson,atomicJson}=require('./storage.cjs');
const {safeFace}=require('./avatar.cjs');

const MAX_PLAYERS=100,MAX_KICKED=500;
// 主播在画面上点数字介入时用的身份：不占名单、不排队、不受 CD 限制。
const HOST={id:'host',name:'主播',face:''};
// 画面场景：经典 / 酒馆（酒瓶）/ 游乐场（气球）/ 海底（水雷）
const SCENES=['classic','tavern','carnival','ocean'];
// 画面上可以用鼠标拖动的块：左侧观众、右侧观众、数字面板、剩余范围提示。存的是相对默认位置的偏移（1280×720 坐标）。
const LAYOUT_PARTS=['left','right','board','range'];
function normalizeLayout(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('画面布局无效');
  const layout={};
  for(const key of LAYOUT_PARTS){
    const part=input[key];if(part==null)continue;
    if(typeof part!=='object'||!Number.isFinite(part.x)||!Number.isFinite(part.y))throw new Error('画面布局无效');
    const x=Math.round(Math.max(-1280,Math.min(1280,part.x))),y=Math.round(Math.max(-720,Math.min(720,part.y)));
    if(x||y)layout[key]={x,y};
  }
  return layout;
}
// 弹幕重开：指定的观众（按昵称）或主播本人发「重开指令」就直接开下一局
const MAX_RESTART_USERS=20,RESTART_GAP_MS=3000;
function normalizeRestartUsers(list){
  if(!Array.isArray(list))throw new Error('可以重开的观众名单无效');
  const names=[...new Set(list.map(name=>typeof name==='string'?name.trim():'').filter(Boolean))];
  if(names.length>MAX_RESTART_USERS)throw new Error(`最多指定 ${MAX_RESTART_USERS} 位可以重开的观众`);
  if(names.some(name=>name.length>40))throw new Error('观众昵称最多40个字');
  return names;
}
function normalizeConfig(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('数字炸弹设置无效');
  const {keyword='参与数字炸弹',min=1,max=100,user_cooldown_seconds=3,guess_mode='free',scene='classic',layout={},restart_command=String(keyword).trim()==='重开'?'再来一局':'重开',restart_users=[]}=input;
  if(typeof keyword!=='string'||!keyword.trim()||keyword.trim().length>40)throw new Error('报名口令需要1～40个字');
  if(!Number.isInteger(min)||!Number.isInteger(max)||min<0||max>999999||min>=max)throw new Error('范围需要0～999999的整数，最小值须小于最大值');
  if(!Number.isFinite(user_cooldown_seconds)||user_cooldown_seconds<0||user_cooldown_seconds>60)throw new Error('每人猜数CD需要0～60秒');
  if(!['free','queue'].includes(guess_mode))throw new Error('猜数模式无效');
  if(!SCENES.includes(scene))throw new Error('画面场景无效');
  if(typeof restart_command!=='string'||!restart_command.trim()||restart_command.trim().length>20)throw new Error('重开指令需要1～20个字');
  if(/^\d+$/.test(restart_command.trim()))throw new Error('重开指令不能是纯数字，会和猜数混在一起');
  if(restart_command.trim()===keyword.trim())throw new Error('重开指令不能和报名口令一样');
  return {keyword:keyword.trim(),min,max,user_cooldown_seconds,guess_mode,scene,layout:normalizeLayout(layout),restart_command:restart_command.trim(),restart_users:normalizeRestartUsers(restart_users)};
}
function playerId(event){
  const uid=String(event.uid??'');
  return uid&&uid!=='0'?'uid:'+uid:'name:'+String(event.user||'').trim();
}
class NumberBomb extends EventEmitter{
  constructor(dir,{platform='bilibili',random=randomInt,now=Date.now}={}){
    super();this.file=path.join(dir,'number-bomb.json');this.platform=platform;this.random=random;this.now=now;this.queue=Promise.resolve();
  }
  async init(){
    const saved=await readJson(this.file,null);
    this.state={config:normalizeConfig(saved?.config),phase:saved?.phase||'enrolling',players:saved?.players||[],waiting:saved?.waiting||[],kicked:saved?.kicked||[],round:saved?.round||null,host_id:saved?.host_id??null,sequence:0};
    const s=this.state,r=s.round;
    if(!['enrolling','running','paused','exploded'].includes(s.phase)||!Array.isArray(s.players)||s.players.length>MAX_PLAYERS||s.players.some(p=>!p||typeof p.id!=='string'||typeof p.name!=='string'||p.name.length>40)||new Set(s.players.map(p=>p.id)).size!==s.players.length||!Array.isArray(s.waiting)||s.players.length+s.waiting.length>MAX_PLAYERS||s.waiting.some(p=>!p||typeof p.id!=='string'||typeof p.name!=='string'||p.name.length>40)||new Set([...s.players,...s.waiting].map(p=>p.id)).size!==s.players.length+s.waiting.length||!Array.isArray(s.kicked)||s.kicked.length>MAX_KICKED||s.kicked.some(id=>typeof id!=='string')||
      (s.phase!=='enrolling'&&!r)||r&&(!Number.isInteger(r.secret)||!Number.isInteger(r.min)||!Number.isInteger(r.max)||r.min<s.config.min||r.max>s.config.max||r.secret<r.min||r.secret>r.max||!Array.isArray(r.guesses)||r.guesses.length>20||!s.players.length||s.phase==='enrolling'||r.turn_id!==undefined&&!s.players.some(p=>p.id===r.turn_id)||(s.phase==='exploded'&&r.loser_id!==HOST.id&&!s.players.some(p=>p.id===r.loser_id))))throw new Error('数字炸弹存档无效，原文件已保留');
    for(const p of s.players){p.face=safeFace(p.face);delete p.message;}
    for(const p of s.waiting)p.face=safeFace(p.face);
    if(r){r.guessed_by??=Object.fromEntries(r.guesses.map(g=>[g.value,g.id]));r.turn_id??=s.players[0].id;}
    if(!s.players.some(p=>p.id===s.host_id))s.host_id=null;
    if(s.phase==='running')s.phase='paused';
    return this;
  }
  snapshot(){
    const snapshot=structuredClone({...this.state,platform:this.platform,now:this.now(),max_players:MAX_PLAYERS,host:HOST});
    delete snapshot.kicked;
    if(snapshot.round&&snapshot.phase!=='exploded')delete snapshot.round.secret;
    return snapshot;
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
  action(input){return this.serial(()=>this.commit(()=>{
    if(!input||typeof input!=='object')throw new Error('数字炸弹操作无效');
    const s=this.state;
    switch(input.action){
      case 'configure':
        if(s.phase!=='enrolling')throw new Error('请先重新报名，再修改设置');
        s.config=normalizeConfig({...s.config,...input.config,scene:s.config.scene,layout:s.config.layout,restart_command:s.config.restart_command,restart_users:s.config.restart_users});break;
      // 弹幕重开的指令和名单随时能改，不用等重新报名
      case 'restart_rule':s.config=normalizeConfig({...s.config,restart_command:input.restart_command??s.config.restart_command,restart_users:input.restart_users??s.config.restart_users});break;
      // 场景和布局只影响画面，游戏进行中也能随时改
      case 'scene':s.config=normalizeConfig({...s.config,scene:input.scene});break;
      case 'layout':s.config=normalizeConfig({...s.config,layout:input.layout});break;
      case 'start':
        if(s.phase!=='enrolling')throw new Error('本轮已经开始');
        if(!s.players.length)throw new Error('至少需要一位观众报名');
        this.newRound();break;
      case 'restart':
        if(s.phase==='enrolling')throw new Error('还没开始，直接点「开始游戏」');
        if(!s.players.length&&!s.waiting.length)throw new Error('至少需要一位观众报名');
        this.newRound();break;
      case 'pause':if(s.phase!=='running')throw new Error('当前没有正在进行的游戏');s.phase='paused';break;
      case 'resume':if(s.phase!=='paused')throw new Error('当前游戏没有暂停');s.phase='running';break;
      case 'reset':s.phase='enrolling';s.players=[];s.waiting=[];s.kicked=[];s.round=null;s.host_id=null;break;
      // 主播加入：用当前直播间的主播账号（之后主播打字也算同一人）；没连直播间时用一个「主播」位
      case 'host_join':{
        if(s.phase!=='enrolling')throw new Error('报名阶段才能加入，先点「重新报名」');
        const anchor=input.anchor&&typeof input.anchor==='object'?input.anchor:{},uid=/^[1-9]\d{0,24}$/.test(String(anchor.uid||''))?String(anchor.uid):'';
        const id=uid?'uid:'+uid:'host:self',name=typeof anchor.name==='string'&&anchor.name.trim()?anchor.name.trim().slice(0,40):'主播';
        let player=s.players.find(p=>p.id===id);
        if(!player){
          if(s.players.length+s.waiting.length>=MAX_PLAYERS)throw new Error(`报名人数已满 ${MAX_PLAYERS} 人`);
          player={id,name,face:safeFace(anchor.face)};s.players.push(player);s.kicked=s.kicked.filter(k=>k!==id);
        }
        s.host_id=id;break;
      }
      case 'set_host':{
        if(input.id!==null&&!s.players.some(p=>p.id===input.id))throw new Error('这位观众已经不在名单里了');
        s.host_id=input.id;break;
      }
      case 'kick':{
        const waitingIndex=s.waiting.findIndex(p=>p.id===input.id);
        if(waitingIndex>=0){s.waiting.splice(waitingIndex,1);if(input.idle!==true&&!s.kicked.includes(input.id)){s.kicked.push(input.id);if(s.kicked.length>MAX_KICKED)s.kicked.shift();}break;}
        const index=s.players.findIndex(p=>p.id===input.id);
        if(index<0)throw new Error('这位观众已经不在名单里了');
        const r=s.round;
        if(s.phase==='exploded'&&r.loser_id===input.id)throw new Error('踩中炸弹的观众要先「重开」或「重新报名」才能踢出');
        s.players.splice(index,1);if(s.host_id===input.id)s.host_id=null;
        if(input.idle!==true&&!s.kicked.includes(input.id)){s.kicked.push(input.id);if(s.kicked.length>MAX_KICKED)s.kicked.shift();}
        if(!s.players.length&&s.phase!=='enrolling'){s.phase='enrolling';s.round=null;s.players=s.waiting.map(({anchor,...p})=>p);s.waiting=[];}
        else if(r&&r.turn_id===input.id)r.turn_id=s.players[index%s.players.length].id;
        break;
      }
      case 'guess':{
        if(s.phase!=='running')throw new Error(s.phase==='paused'?'游戏已暂停，继续后才能点数字':'游戏还没开始');
        const value=input.value,r=s.round;
        if(!Number.isInteger(value)||value<r.min||value>r.max)throw new Error('只能点还没排除的数字');
        const me=s.players.find(p=>p.id===s.host_id);
        // 主播没报名：随时介入，不管排队和 CD
        if(!me){this.applyGuess(HOST,value);break;}
        // 主播已报名：点数字 = 主播账号猜，和弹幕一样排队、算 CD
        if(s.config.guess_mode==='queue'&&r.turn_id!==me.id)throw new Error(`还没轮到主播，现在轮到 ${s.players.find(p=>p.id===r.turn_id)?.name||'下一位'}`);
        const now=this.now(),retryAt=(me.last_guess_at??-Infinity)+s.config.user_cooldown_seconds*1000;
        if(now<retryAt)throw new Error(`主播 CD 中，${Math.ceil((retryAt-now)/1000)} 秒后再点`);
        me.message={text:String(value),time:now,sequence:++s.sequence,kind:value===r.secret?'hit':value<r.secret?'low':'high'};
        this.acceptGuess(me,value);break;
      }
      case 'reorder':{
        if(s.config.guess_mode!=='queue')throw new Error('请先开启排队模式');
        if(s.phase==='exploded')throw new Error('本轮已结束，请重新报名');
        const ids=input.ids,byId=new Map(s.players.map(p=>[p.id,p]));
        if(!Array.isArray(ids)||ids.length!==s.players.length||new Set(ids).size!==ids.length||ids.some(id=>!byId.has(id)))throw new Error('名单已更新，请按当前完整名单重新排序');
        s.players=ids.map(id=>byId.get(id));break;
      }
      default:throw new Error('未知数字炸弹操作');
    }
  }));}
  receiveChat(event){return this.serial(async()=>{
    const s=this.state;
    if(typeof event.text!=='string')return;
    const id=playerId(event),text=event.text.trim();
    if(id==='name:')return;
    // 弹幕重开：主播本人或名单里的观众，任何阶段都能开下一局（报名阶段 = 开始游戏）
    if(text===s.config.restart_command&&(event.anchor||s.config.restart_users.includes(String(event.user||'').trim()))){
      if(!s.players.length&&!s.waiting.length)return;
      if(s.round&&s.phase!=='enrolling'&&this.now()-(s.round.started_at??-Infinity)<RESTART_GAP_MS)return;
      const by=String(event.user||'').trim().slice(0,40)||'主播';
      return this.commit(()=>{this.newRound();s.round.started_by=by;});
    }
    // 游戏进行中、暂停、结束后发口令：先候补，下一局自动加入
    if(s.phase!=='enrolling'&&text===s.config.keyword){
      if(s.players.some(p=>p.id===id)||s.waiting.some(p=>p.id===id)||s.kicked.includes(id)||s.players.length+s.waiting.length>=MAX_PLAYERS)return;
      return this.commit(()=>{s.waiting.push({id,name:String(event.user||'观众').trim().slice(0,40)||'观众',face:safeFace(event.face),...(event.anchor?{anchor:true}:{})});});
    }
    if(!['enrolling','running'].includes(s.phase))return;
    // 主播本人发的弹幕：账号对上了就是主播那一位（抖音隐藏了 uid 时也能对回去）
    let player=s.players.find(p=>p.id===id)||(event.anchor?s.players.find(p=>p.id===s.host_id):undefined);
    const becomesHost=!!(event.anchor&&player&&s.host_id!==player.id);
    const joining=s.phase==='enrolling'&&!player&&text===s.config.keyword&&!s.kicked.includes(id);
    if(!player&&!joining||joining&&s.players.length+s.waiting.length>=MAX_PLAYERS)return;
    const pid=player?.id??id;
    const numeric=/^\d{1,6}$/.test(text),value=Number(text),r=s.round;
    const valid=s.phase==='running'&&numeric&&value>=r.min&&value<=r.max;
    const wrongTurn=s.phase==='running'&&numeric&&s.config.guess_mode==='queue'&&r.turn_id!==pid;
    const now=this.now(),retryAt=(player?.last_guess_at??-Infinity)+s.config.user_cooldown_seconds*1000;
    const cooling=valid&&!wrongTurn&&now<retryAt,accepted=valid&&!wrongTurn&&!cooling;
    const update=()=>{
      if(joining){player={id,name:String(event.user||'观众').trim().slice(0,40)||'观众',face:safeFace(event.face)};s.players.push(player);if(event.anchor)s.host_id=id;}
      if(becomesHost)s.host_id=player.id;
      const face=safeFace(event.face);if(face)player.face=face;
      const kind=wrongTurn?'turn':cooling?'cooldown':valid?(value===r.secret?'hit':value<r.secret?'low':'high'):s.phase==='running'&&numeric?'outside':'chat';
      player.message={text:text.slice(0,80),time:now,sequence:++s.sequence,kind,...(cooling?{retry_at:retryAt}:{})};
      if(accepted)this.acceptGuess(player,value);
    };
    if(joining||accepted||becomesHost)return this.commit(update);
    update();this.emit('state',this.snapshot());
  });}
  newRound(){
    const s=this.state;
    // 候补的观众这一局加入，排在名单最后
    for(const p of s.waiting){const {anchor,...player}=p;s.players.push(player);if(anchor&&!s.host_id)s.host_id=player.id;}
    s.waiting=[];
    if(!s.players.length)throw new Error('至少需要一位观众报名');
    s.round={min:s.config.min,max:s.config.max,secret:s.config.min+this.random(s.config.max-s.config.min+1),guesses:[],guessed_by:{},count:0,loser_id:null,turn_id:s.players[0].id,started_at:this.now(),started_by:null};
    for(const p of s.players){delete p.message;delete p.last_guess_at;}
    s.phase='running';
  }
  acceptGuess(player,value){
    const s=this.state,r=s.round;
    player.last_guess_at=this.now();
    this.applyGuess(player,value);
    if(s.config.guess_mode==='queue'&&s.phase!=='exploded')r.turn_id=s.players[(s.players.findIndex(p=>p.id===player.id)+1)%s.players.length].id;
  }
  applyGuess(player,value){
    const s=this.state,r=s.round,kind=value===r.secret?'hit':value<r.secret?'low':'high';
    r.guessed_by[value]=player.id;
    if(kind==='hit'){s.phase='exploded';r.loser_id=player.id;}
    else if(kind==='low')r.min=value+1;else r.max=value-1;
    r.guesses.unshift({id:player.id,name:player.name,value,kind,min:r.min,max:r.max,time:this.now()});r.guesses.length=Math.min(r.guesses.length,20);r.count++;
  }
  rememberFace(event){
    const face=safeFace(event.face);if(!face)return Promise.resolve();
    return this.serial(()=>{
      const id=playerId(event),player=this.state.players.find(p=>p.id===id)||this.state.waiting.find(p=>p.id===id);
      if(!player||player.face===face)return;
      return this.commit(()=>{player.face=face;});
    });
  }
  deactivate(){return this.serial(()=>this.state.phase==='running'?this.commit(()=>{this.state.phase='paused';}):undefined);}
  async close(){await this.queue;}
}
module.exports={NumberBomb,normalizeConfig,MAX_PLAYERS,MAX_RESTART_USERS,HOST,SCENES};
