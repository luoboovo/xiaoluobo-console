const {EventEmitter}=require('node:events');
const {randomInt,randomBytes}=require('node:crypto');
const path=require('node:path');
const {readJson,atomicJson}=require('./storage.cjs');
const {safeFace}=require('./avatar.cjs');
const {TOPICS,TOPIC_IDS,LEGACY_TOPIC_IDS,V2_TOPIC_IDS,LEVELS,LEVEL_NAMES}=require('./draw-guess-words.cjs');
const {openLibrary,ID_PATTERN}=require('./draw-guess-library.cjs');

// 你画我猜：观众发弹幕口令报名，按报名先后拿到 1、2、3… 号；主播把观众链接发出去，观众打开后坐到自己的号码上。
// 轮到谁，谁就在自己手机上选主题、选词、画画，笔画实时传回主播画面；其他人发弹幕（或在链接里）猜。
// 第一个猜中 5 分，第二个 3 分，之后每人 1 分（可改）；每有一人猜中，画手也加分。
const MAX_PLAYERS=30,MAX_KICKED=500,MAX_FEED=40,MAX_USED=400;
// 画板逻辑尺寸 800×600（4:3），坐标都是这个范围里的整数；画面按比例缩放。
const CANVAS={width:800,height:600};
const MAX_STROKES=800,MAX_POINTS=60000,MAX_BATCH=400;
// 每个种类给画手 5 个候选词
const OPTIONS_PER_TOPIC=5;
// 词库版本：2 = 4.1.1 扩充的词库（新主题）；3 = 4.4.9 加了「热梗」、词分难度、自定义词库分种类
const TOPICS_VERSION=3;
// 老版本的「自定义」主题（一串词）：现在搬进自定义词库的「我的词」种类
const LEGACY_CUSTOM='custom';

const isInt=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max;
// 老存档里的自定义词（换行或逗号分隔的一串）：只在搬家时用
function legacyWords(input){
  if(input==null)return [];
  const list=Array.isArray(input)?input:String(input).split(/[\n,，、；;]+/);
  const words=[],seen=new Set();
  for(const item of list){
    if(typeof item!=='string')continue;
    const word=item.trim(),key=normalizeText(word);
    if(!word||[...word].length>12||!key||seen.has(key))continue;
    seen.add(key);words.push(word);
  }
  return words.slice(0,300);
}
const isTopicId=id=>typeof id==='string'&&(TOPIC_IDS.includes(id)||ID_PATTERN.test(id));
function normalizeConfig(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('你画我猜设置无效');
  const {keyword='参加你画我猜',choose_seconds=20,draw_seconds=90,reveal_seconds=6,rounds=1,points=[5,3,1],drawer_points=2,topics=TOPIC_IDS,levels=LEVELS,show_qr=true,host_joins=true}=input;
  if(typeof keyword!=='string'||!keyword.trim()||keyword.trim().length>40)throw new Error('报名口令需要1～40个字');
  if(!isInt(choose_seconds,5,120))throw new Error('选词时间需要5～120秒');
  if(!isInt(draw_seconds,20,600))throw new Error('画画时间需要20～600秒');
  if(!isInt(reveal_seconds,2,60))throw new Error('公布答案时间需要2～60秒');
  if(!isInt(rounds,1,10))throw new Error('每人画几次需要1～10');
  if(!Array.isArray(points)||!points.length||points.length>10||points.some(p=>!isInt(p,0,100)))throw new Error('猜中得分需要1～10个0～100的整数');
  if(!isInt(drawer_points,0,100))throw new Error('画手得分需要0～100的整数');
  if(!Array.isArray(topics)||topics.length>200||topics.some(id=>!isTopicId(id)))throw new Error('种类无效');
  const chosen=[...new Set(topics)];
  if(!chosen.length)throw new Error('至少勾一个种类（内置的或自己加的都行）');
  if(!Array.isArray(levels)||levels.some(l=>!LEVELS.includes(l)))throw new Error('难度无效');
  const pickedLevels=LEVELS.filter(l=>levels.includes(l));
  if(!pickedLevels.length)throw new Error('至少勾一个难度（简单 / 普通 / 困难）');
  if(typeof show_qr!=='boolean')throw new Error('二维码开关无效');
  if(typeof host_joins!=='boolean')throw new Error('主播参加开关无效');
  return {keyword:keyword.trim(),choose_seconds,draw_seconds,reveal_seconds,rounds,points:[...points],drawer_points,topics:chosen,levels:pickedLevels,show_qr,host_joins};
}
// 猜词比对：去掉空格、标点、表情符号，英文不分大小写；弹幕里「包含」答案就算猜中（比如「是苹果吗」）。
function normalizeText(text){return String(text??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');}
function playerId(event){
  const uid=String(event.uid??'');
  return uid&&uid!=='0'?'uid:'+uid:'name:'+String(event.user||'').trim();
}
const newToken=()=>randomBytes(12).toString('base64url');
const PHASES=['enrolling','choosing','drawing','reveal','paused','finished'];
const TIMED=['choosing','drawing','reveal'];
// 主播默认也是一位玩家（占一个号码，在控制台打开「主播画板」画；用主播账号发弹幕也算主播猜），可以关掉。
const HOST_ID='host';

class DrawGuess extends EventEmitter{
  constructor(dir,{platform='bilibili',random=randomInt,now=Date.now,token=newToken,library}={}){
    super();this.file=path.join(dir,'draw-guess.json');
    // 自定义词库：默认和存档放一起；控制台里 B站、抖音共用用户数据目录那一份（lib/platform-games.cjs 传进来）
    this.library=library||openLibrary(path.join(dir,'draw-guess-words.json'));this.platform=platform;this.random=random;this.now=now;this.token=token;this.queue=Promise.resolve();
    // 画板笔画只在内存里（每回合清空）；在线人数由观众链接那边报上来。
    this.strokes=[];this.points=0;this.presence=new Map();this.hostProfile={name:'主播',face:''};
  }
  async init(){
    const saved=await readJson(this.file,null);
    await this.library.init();
    const raw=saved?.config&&typeof saved.config==='object'?{...saved.config}:{};let migrated=false;
    // 老版本的自定义词搬进词库「我的词」种类；勾着「自定义」主题的换成勾这个种类
    if(Array.isArray(raw.topics)&&raw.topics.includes(LEGACY_CUSTOM)||raw.custom_words!==undefined){
      const id=await this.library.importLegacy(legacyWords(raw.custom_words));
      if(Array.isArray(raw.topics))raw.topics=raw.topics.flatMap(t=>t!==LEGACY_CUSTOM?[t]:id?[id]:[]);
      delete raw.custom_words;migrated=true;
    }
    let config;try{config=normalizeConfig(raw);}catch{config=normalizeConfig();}
    // 老存档原来全勾了内置主题：新加的主题也一起勾上；只勾了一部分的保持原样
    const older=saved?.topics_version===2?V2_TOPIC_IDS:LEGACY_TOPIC_IDS;
    if(saved&&saved.topics_version!==TOPICS_VERSION&&older.every(id=>config.topics.includes(id)))config=normalizeConfig({...config,topics:[...TOPIC_IDS,...config.topics]});
    const s=this.state={config,topics_version:TOPICS_VERSION,key:typeof saved?.key==='string'&&saved.key.length>=12?saved.key:this.token(),session:saved?.session||this.token(),phase:PHASES.includes(saved?.phase)?saved.phase:'enrolling',players:[],kicked:Array.isArray(saved?.kicked)?saved.kicked.filter(id=>typeof id==='string').slice(-MAX_KICKED):[],turn:null,round:isInt(saved?.round,1,99)?saved.round:1,used:Array.isArray(saved?.used)?saved.used.filter(w=>typeof w==='string').slice(-MAX_USED):[],feed:[],sequence:0,paused:null,results:Array.isArray(saved?.results)?saved.results.slice(0,MAX_PLAYERS):null,host_token:typeof saved?.host_token==='string'&&saved.host_token.length>=12?saved.host_token:this.token()};
    const seats=new Set();
    for(const p of Array.isArray(saved?.players)?saved.players:[]){
      if(!p||typeof p.id!=='string'||typeof p.name!=='string'||!isInt(p.seat,1,999)||seats.has(p.seat)||s.players.length>=MAX_PLAYERS)continue;
      seats.add(p.seat);s.players.push({id:p.id,name:p.name.slice(0,40),face:safeFace(p.face),seat:p.seat,score:isInt(p.score,0,1e6)?p.score:0,claim:typeof p.claim==='string'?p.claim:''});
    }
    const t=saved?.turn;
    if(t&&typeof t==='object'&&s.players.some(p=>p.id===t.drawer_id)&&isInt(t.seat,1,999))s.turn={seat:t.seat,drawer_id:t.drawer_id,options:t.options&&typeof t.options==='object'?t.options:{},topic:typeof t.topic==='string'?t.topic:'',topic_name:typeof t.topic_name==='string'?t.topic_name.slice(0,20):'',word:typeof t.word==='string'?t.word:'',deadline:0,duration:Number(t.duration)||0,guessed:Array.isArray(t.guessed)?t.guessed:[],revealed:Array.isArray(t.revealed)?t.revealed:[]};
    // 关掉控制台时正在计时的回合：重新打开后先暂停，主播点「继续」接着来（画板笔画不保存，从空白接着画）。
    const paused=saved?.paused&&TIMED.includes(saved.paused.phase)?saved.paused:null;
    if(TIMED.includes(s.phase)||s.phase==='paused'){
      const phase=s.phase==='paused'?paused?.phase:s.phase;
      if(!s.turn||!phase||(phase!=='choosing'&&!s.turn.word)||s.players.length<2){s.phase='enrolling';s.turn=null;}
      else{s.paused={phase,remaining:Math.max(1000,Number(paused?.remaining)||Math.max(1000,(Number(saved?.turn?.deadline)||0)-this.now()))};s.phase='paused';}
    }
    if(s.phase==='finished'&&!s.results)s.phase='enrolling';
    const host=this.byId(HOST_ID);if(host)host.claim=s.host_token;
    this.ensureHost();
    // 主播改了自定义词库：控制台和画面里的词数跟着变
    this.library.on('change',()=>this.publish());
    if(migrated)await this.save();
    return this;
  }
  byId(id){return this.state.players.find(p=>p.id===id);}
  freeSeat(){const taken=new Set(this.state.players.map(p=>p.seat));let seat=1;while(taken.has(seat))seat++;return seat;}
  // 主播参加：报名阶段名单里没有主播就补上（空名单时是 1 号）；不参加就移出。游戏进行中不动。
  ensureHost(){
    const s=this.state,host=this.byId(HOST_ID);
    if(!['enrolling','finished'].includes(s.phase))return;
    if(s.config.host_joins&&!host&&s.players.length<MAX_PLAYERS)s.players.push({id:HOST_ID,name:this.hostProfile.name,face:this.hostProfile.face,seat:this.freeSeat(),score:0,claim:s.host_token});
    if(!s.config.host_joins&&host)s.players=s.players.filter(p=>p.id!==HOST_ID);
  }
  // 连上直播间后，主播位用主播账号的昵称和头像。
  setHostProfile(anchor){
    const name=typeof anchor?.name==='string'&&anchor.name.trim()?anchor.name.trim().slice(0,40):'主播',face=safeFace(anchor?.face);
    if(name===this.hostProfile.name&&face===this.hostProfile.face)return Promise.resolve();
    this.hostProfile={name,face};
    return this.serial(()=>{const host=this.byId(HOST_ID);if(!host||host.name===name&&host.face===face)return;return this.commit(()=>{host.name=name;host.face=face;});});
  }
  bySeat(seat){return this.state.players.find(p=>p.seat===seat);}
  drawer(){const t=this.state.turn;return t?this.byId(t.drawer_id):null;}
  // 一个种类的全部词（带难度）：内置的或自定义词库里的
  topicEntries(id){return TOPICS.find(t=>t.id===id)?.entries||this.library.entries(id);}
  // 出题范围：这个种类里难度勾上了的词
  topicWords(id,levels=this.state.config.levels){return this.topicEntries(id).filter(e=>levels.includes(e.level)).map(e=>e.word);}
  topicName(id){return TOPICS.find(t=>t.id===id)?.name||this.library.byId(id)?.name||(this.state.turn?.topic===id&&this.state.turn.topic_name)||'自定义';}
  levelOf(id,word){return this.topicEntries(id).find(e=>e.word===word)?.level||'normal';}
  // 勾选的种类 + 难度里一共几个词（删掉的种类不算）
  rangeCount(config=this.state.config){return config.topics.reduce((n,id)=>n+this.topicWords(id,config.levels).length,0);}
  // 选的范围里没词时说清楚为什么
  emptyRange(config=this.state.config){
    if(this.rangeCount(config))return '';
    const levels=config.levels.map(l=>LEVEL_NAMES[l]).join('、');
    const live=config.topics.filter(id=>TOPICS.some(t=>t.id===id)||this.library.byId(id));
    if(!live.length)return '勾选的种类都被删掉了，请重新勾选种类';
    if(live.every(id=>!this.topicEntries(id).length))return `勾选的种类里还没有词：先点「管理词库」给「${live.map(id=>this.topicName(id)).join('、')}」加词，或者再勾几个内置种类`;
    return `勾选的种类里没有「${levels}」难度的词：多勾几个难度，或者再勾几个种类`;
  }
  hint(){
    const t=this.state.turn;if(!t?.word)return '';
    return [...t.word].map((ch,i)=>t.revealed.includes(i)||/[\s·]/.test(ch)?ch:'＿').join('');
  }
  // 给直播画面、控制台、观众链接看的公开状态：回合进行中不带答案（画面在直播里，答案只给画手和主播控制台）。
  snapshot(){
    const s=this.state,t=s.turn,now=this.now(),showWord=t&&(s.phase==='reveal'||s.phase==='finished');
    const guessed=new Set(t?.guessed.map(g=>g.id)||[]);
    return structuredClone({
      platform:this.platform,now,phase:s.phase,max_players:MAX_PLAYERS,canvas:CANVAS,session:s.session,
      config:{...s.config,topics:s.config.topics.filter(id=>TOPIC_IDS.includes(id)||this.library.byId(id))},
      // 种类清单：内置的在前，主播自己加的在后（只给名字和词数，不给词）
      topic_list:[...TOPICS.map(t=>({id:t.id,name:t.name,count:t.words.length,levels:Object.fromEntries(LEVELS.map(l=>[l,t.entries.filter(e=>e.level===l).length]))})),...this.library.summary().map(c=>({...c,custom:true}))],
      level_list:LEVELS.map(id=>({id,name:LEVEL_NAMES[id]})),
      range_count:this.rangeCount(),range_problem:this.emptyRange(),
      players:[...s.players].sort((a,b)=>a.seat-b.seat).map(p=>({id:p.id,name:p.name,face:p.face,seat:p.seat,score:p.score,host:p.id===HOST_ID,claimed:!!p.claim,online:(this.presence.get(p.seat)||0)>0,guessed:guessed.has(p.id),drawing:!!t&&t.drawer_id===p.id&&s.phase!=='finished'})),
      round:s.round,
      turn:t?{seat:t.seat,drawer_id:t.drawer_id,drawer:this.drawer()?.name||'',topic:t.topic,topic_name:this.topicName(t.topic),length:t.word?[...t.word].length:0,hint:this.hint(),deadline:s.phase==='paused'?null:t.deadline,duration:t.duration,remaining:s.paused?.remaining??null,paused_phase:s.paused?.phase??null,guessed:t.guessed,word:showWord?t.word:undefined}:null,
      feed:s.feed,results:s.phase==='finished'?s.results:null
    });
  }
  // 观众链接看到的状态：坐在哪个号上；轮到自己画时多给候选词或要画的词。
  playerView(seat,token){
    const view=this.snapshot(),s=this.state,me=seat?this.bySeat(seat):null,t=s.turn;
    if(!me||!token||me.claim!==token){view.me=null;return view;}
    view.me={seat:me.seat,id:me.id,name:me.name,score:me.score};
    if(t&&t.drawer_id===me.id){
      const phase=s.phase==='paused'?s.paused?.phase:s.phase;
      if(phase==='choosing')view.me.options=Object.fromEntries(Object.entries(t.options).map(([id,words])=>[id,{name:this.topicName(id),words,levels:words.map(w=>this.levelOf(id,w))}]));
      if(phase==='drawing'||phase==='reveal')view.me.word=t.word;
    }
    return view;
  }
  secret(){return {key:this.state.key,host_token:this.state.host_token,word:this.state.turn?.word||''};}
  serial(work){const run=this.queue.then(work);this.queue=run.catch(()=>{});return run;}
  async commit(work){
    const before=structuredClone(this.state);
    let result;
    try{
      result=work();if(result===false)return this.snapshot();
      await this.save();
    }catch(error){this.state=before;throw error;}
    this.publish();return result&&typeof result==='object'&&!Array.isArray(result)&&result.reply?result:this.snapshot();
  }
  save(){
    const s=this.state,t=s.turn;
    return atomicJson(this.file,{...s,feed:undefined,sequence:undefined,turn:t?{...t,deadline:t.deadline}:null},{compact:true});
  }
  publish(){this.emit('state',this.snapshot());}
  addFeed(entry){
    const s=this.state;s.feed.unshift({...entry,time:this.now(),sequence:++s.sequence});
    if(s.feed.length>MAX_FEED)s.feed.length=MAX_FEED;
  }
  clearInk(){this.strokes=[];this.points=0;this.emit('ink',{t:'reset'});}
  // —— 主播操作 ——
  action(input){return this.serial(()=>this.commit(()=>{
    if(!input||typeof input!=='object')throw new Error('你画我猜操作无效');
    const s=this.state;
    switch(input.action){
      case 'configure':
        if(!['enrolling','finished'].includes(s.phase))throw new Error('游戏进行中不能改设置，先「结束游戏」');
        {const config=normalizeConfig({...s.config,...input.config,host_joins:s.config.host_joins}),problem=this.emptyRange(config);
        if(problem)throw new Error(problem);s.config=config;}break;
      case 'host_join':
        if(!['enrolling','finished'].includes(s.phase))throw new Error('游戏进行中不能改，先「结束游戏」');
        s.config=normalizeConfig({...s.config,host_joins:input.on===true});this.ensureHost();break;
      case 'toggle_qr':s.config=normalizeConfig({...s.config,show_qr:input.show_qr});break;
      case 'start':{
        if(!['enrolling','finished'].includes(s.phase))throw new Error('游戏已经开始了');
        if(s.players.length<2)throw new Error('至少需要两位观众报名（一人画、一人猜）');
        {const problem=this.emptyRange();if(problem)throw new Error('出不了题：'+problem);}
        for(const p of s.players)p.score=0;
        s.round=1;s.results=null;s.feed=[];
        this.addFeed({kind:'system',text:'游戏开始！'});
        this.startTurn(Math.min(...s.players.map(p=>p.seat)));break;
      }
      case 'pause':
        if(!TIMED.includes(s.phase))throw new Error('当前没有正在计时的回合');
        s.paused={phase:s.phase,remaining:Math.max(1000,s.turn.deadline-this.now())};s.phase='paused';break;
      case 'resume':{
        if(s.phase!=='paused')throw new Error('游戏没有暂停');
        const {phase,remaining}=s.paused;s.paused=null;s.phase=phase;s.turn.deadline=this.now()+remaining;break;
      }
      // 跳过：选词时直接换下一位；画画时马上公布答案；公布答案时马上下一位。
      case 'skip':{
        const phase=s.phase==='paused'?s.paused.phase:s.phase;
        if(!TIMED.includes(phase))throw new Error('当前没有进行中的回合');
        s.paused=null;s.phase=phase;
        if(phase==='choosing'){this.addFeed({kind:'system',text:`跳过 ${s.turn.seat}号`});this.advance();}
        else if(phase==='drawing')this.reveal('skip');
        else this.advance();
        break;
      }
      case 'finish':
        if(!['choosing','drawing','reveal','paused'].includes(s.phase))throw new Error('游戏没有在进行');
        this.finish();break;
      // 再来一局：名单和号码都留着，分数清零回到报名阶段（还能继续有人报名）。
      case 'again':
        s.phase='enrolling';s.turn=null;s.paused=null;s.results=null;s.round=1;s.feed=[];for(const p of s.players)p.score=0;this.clearInk();this.ensureHost();break;
      // 重新报名：名单清空，旧链接里坐下的座位全部作废。
      case 'reset':
        s.phase='enrolling';s.players=[];s.kicked=[];s.turn=null;s.paused=null;s.results=null;s.round=1;s.feed=[];s.used=[];s.session=this.token();this.clearInk();this.ensureHost();break;
      case 'new_key':s.key=this.token();break;
      // 主播一个人测试用：加一个假玩家（可以用观众页坐到它的号码上画、猜）。
      case 'add_test':{
        if(s.players.length>=MAX_PLAYERS)throw new Error(`最多 ${MAX_PLAYERS} 人`);
        let n=1;while(s.players.some(p=>p.id==='test:'+n))n++;
        const seat=this.freeSeat();
        s.players.push({id:'test:'+n,name:'测试玩家'+n,face:'',seat,score:0,claim:''});
        this.addFeed({kind:'join',seat,name:'测试玩家'+n,text:`${seat}号 测试玩家${n} 加入`});
        break;
      }
      // 让座：清掉这个号码绑定的手机，别人（或换了手机的本人）可以重新坐下。
      case 'unseat':{
        const p=this.byId(input.id);if(!p)throw new Error('这位观众已经不在名单里了');
        if(p.id===HOST_ID)throw new Error('主播的位置固定给主播画板用');
        p.claim='';break;
      }
      case 'kick':{
        const index=s.players.findIndex(p=>p.id===input.id);
        if(index<0)throw new Error('这位观众已经不在名单里了');
        if(s.players[index].id===HOST_ID)throw new Error('主播不参加的话，关掉「主播参加」就行');
        const [p]=s.players.splice(index,1);
        if(input.idle!==true&&!s.kicked.includes(p.id)){s.kicked.push(p.id);if(s.kicked.length>MAX_KICKED)s.kicked.shift();}
        if(s.turn&&s.turn.drawer_id===p.id&&s.phase!=='finished'){
          this.addFeed({kind:'system',text:`${p.seat}号 ${p.name} 被移出，本回合结束`});
          const phase=s.phase==='paused'?s.paused.phase:s.phase;s.paused=null;s.phase=phase;
          if(s.players.length<2)this.finish();else if(phase==='drawing')this.reveal('kick');else this.advance(p.seat);
        }else if(TIMED.includes(s.phase)||s.phase==='paused'){
          if(s.players.length<2)this.finish();else this.checkAllGuessed();
        }
        break;
      }
      default:throw new Error('未知你画我猜操作');
    }
  }));}
  // —— 观众链接里的操作（坐下、离座、选词、猜）——
  playerAction(input){return this.serial(()=>{
    const s=this.state;
    if(!input||typeof input!=='object')throw new Error('操作无效');
    const seat=input.seat,me=isInt(seat,1,999)?this.bySeat(seat):null;
    if(input.action==='claim'){
      if(!me)throw new Error('没有这个号码，先发弹幕报名');
      if(me.id===HOST_ID)throw new Error('这是主播的位置');
      if(me.claim&&me.claim===input.token)return {reply:true,seat,token:me.claim};
      if(me.claim)throw new Error(`${seat}号已经有人坐了；如果是你本人换了手机，请让主播在控制台点「让座」`);
      return this.commit(()=>{me.claim=this.token();return {reply:true,seat,token:me.claim};});
    }
    if(!me||!input.token||me.claim!==input.token)throw new Error('你还没坐下，或者座位已被主播收回');
    if(input.action==='leave'){if(me.id===HOST_ID)throw new Error('主播画板不用离座，直接关掉就行');return this.commit(()=>{me.claim='';return {reply:true};});}
    if(input.action==='choose'){
      const t=s.turn;
      if(s.phase!=='choosing'||!t||t.drawer_id!==me.id)throw new Error('现在不是你选词的时候');
      const words=t.options[input.topic];
      if(!Array.isArray(words)||!isInt(input.index,0,words.length-1))throw new Error('请从给出的词里选');
      return this.commit(()=>{this.choose(input.topic,words[input.index]);return {reply:true};});
    }
    // 换一批：这个主题重新随机几个词（尽量不和刚才那几个、最近画过的重复），选词时间不变
    if(input.action==='refresh'){
      const t=s.turn;
      if(s.phase!=='choosing'||!t||t.drawer_id!==me.id)throw new Error('现在不是你选词的时候');
      if(typeof input.topic!=='string'||!Object.hasOwn(t.options,input.topic))throw new Error('没有这个种类');
      return this.commit(()=>{t.options[input.topic]=this.pickWords(input.topic,t.options[input.topic]);return {reply:true};});
    }
    if(input.action==='guess'){
      if(typeof input.text!=='string'||!input.text.trim())throw new Error('先写上你猜的词');
      return this.guess(me,input.text.trim().slice(0,40),'link');
    }
    throw new Error('未知操作');
  });}
  // 画手的笔画：只在画画阶段收；坐标限制在画板里，单回合笔画总量有上限。
  ink(seat,token,op){
    const s=this.state,me=isInt(seat,1,999)?this.bySeat(seat):null,t=s.turn;
    if(!me||!token||me.claim!==token||s.phase!=='drawing'||!t||t.drawer_id!==me.id)throw new Error('现在不能画');
    if(!op||typeof op!=='object')throw new Error('笔画无效');
    const points=list=>{
      if(!Array.isArray(list)||list.length%2||list.length>MAX_BATCH*2)throw new Error('笔画无效');
      const out=new Array(list.length);
      for(let i=0;i<list.length;i++){const v=list[i];if(!Number.isFinite(v))throw new Error('笔画无效');out[i]=Math.round(Math.max(0,Math.min(i%2?CANVAS.height:CANVAS.width,v)));}
      if(this.points+out.length/2>MAX_POINTS)throw new Error('这幅画的笔画太多了，先清空或撤销一些');
      this.points+=out.length/2;return out;
    };
    let clean;
    if(op.t==='s'){
      if(this.strokes.length>=MAX_STROKES)throw new Error('笔画太多了，先清空或撤销一些');
      if(!isInt(op.id,0,1e9)||typeof op.c!=='string'||!/^#[0-9a-f]{6}$/i.test(op.c)||!isInt(op.w,1,80))throw new Error('笔画无效');
      clean={t:'s',id:op.id,c:op.c.toLowerCase(),w:op.w,p:points(op.p)};
      this.strokes.push({id:clean.id,c:clean.c,w:clean.w,p:[...clean.p]});
    }else if(op.t==='p'){
      const stroke=this.strokes.at(-1);
      if(!stroke||stroke.id!==op.id)return null;
      clean={t:'p',id:op.id,p:points(op.p)};stroke.p.push(...clean.p);
    }else if(op.t==='u'){
      const stroke=this.strokes.pop();if(!stroke)return null;
      this.points-=stroke.p.length/2;clean={t:'u'};
    }else if(op.t==='c'){
      this.strokes=[];this.points=0;clean={t:'c'};
    }else throw new Error('笔画无效');
    this.emit('ink',clean,me.seat);
    return clean;
  }
  inkSnapshot(){return {t:'full',strokes:this.strokes};}
  setPresence(counts){
    const before=JSON.stringify([...this.presence].filter(([,n])=>n>0).sort());
    this.presence=new Map(counts);
    if(JSON.stringify([...this.presence].filter(([,n])=>n>0).sort())!==before)this.publish();
  }
  // —— 弹幕：报名和猜词 ——
  receiveChat(event){return this.serial(async()=>{
    const s=this.state;
    if(typeof event?.text!=='string')return;
    const id=playerId(event),text=event.text.trim();
    if(id==='name:'||!text)return;
    // 主播账号发的弹幕算主播位（主播参加时）
    let player=(event.anchor&&this.byId(HOST_ID))||this.byId(id);
    if(!player){
      if(text!==s.config.keyword||s.kicked.includes(id)||s.players.length>=MAX_PLAYERS)return;
      return this.commit(()=>{
        const seat=this.freeSeat();
        player={id,name:String(event.user||'观众').trim().slice(0,40)||'观众',face:safeFace(event.face),seat,score:0,claim:''};
        s.players.push(player);
        this.addFeed({kind:'join',seat,name:player.name,text:`${seat}号 ${player.name} 加入`});
      });
    }
    const face=safeFace(event.face);if(face&&player.id!==HOST_ID)player.face=face;
    if(s.phase!=='drawing')return;
    return this.guess(player,text.slice(0,40),'chat');
  });}
  guess(player,text,source){
    const s=this.state,t=s.turn;
    if(s.phase!=='drawing'||!t)return source==='link'?Promise.reject(new Error('现在不是猜词时间')):undefined;
    const norm=normalizeText(text),answer=normalizeText(t.word);
    const hit=!!norm&&!!answer&&norm.includes(answer);
    // 画手自己说出答案、已经猜中的人再说答案：都不显示，免得剧透。
    if(t.drawer_id===player.id){if(source==='link')return Promise.reject(new Error('画手不能猜'));return;}
    if(t.guessed.some(g=>g.id===player.id)){if(source==='link')return Promise.reject(new Error('你已经猜中啦'));return;}
    if(!norm)return;
    if(!hit){
      this.addFeed({kind:'guess',seat:player.seat,name:player.name,text});
      this.publish();
      return source==='link'?Promise.resolve({reply:true,correct:false}):undefined;
    }
    return this.commit(()=>{
      const rank=t.guessed.length,points=s.config.points[Math.min(rank,s.config.points.length-1)];
      player.score+=points;
      const drawer=this.drawer();if(drawer)drawer.score+=s.config.drawer_points;
      t.guessed.push({id:player.id,seat:player.seat,name:player.name,points,rank:rank+1,time:this.now()});
      this.addFeed({kind:'correct',seat:player.seat,name:player.name,points,rank:rank+1,text:`猜中了！+${points}`});
      this.checkAllGuessed();
      return {reply:true,correct:true,points};
    });
  }
  checkAllGuessed(){
    const s=this.state,t=s.turn;
    if(s.phase!=='drawing'||!t)return;
    const eligible=s.players.filter(p=>p.id!==t.drawer_id).length;
    if(eligible&&t.guessed.length>=eligible)this.reveal('all');
  }
  // —— 回合流转 ——
  // 一个主题随机挑几个词：先避开最近画过的和 avoid（换一批前那几个），不够再放宽
  pickWords(id,avoid=[]){
    const all=this.topicWords(id),used=new Set(this.state.used),skip=new Set(avoid);
    let pool=all.filter(w=>!used.has(w)&&!skip.has(w));
    if(pool.length<OPTIONS_PER_TOPIC)pool=all.filter(w=>!skip.has(w));
    if(pool.length<OPTIONS_PER_TOPIC)pool=[...all];
    // 先算好要几个（以前边抽边比剩下的个数，词少的种类会少给）
    const picks=[],count=Math.min(OPTIONS_PER_TOPIC,pool.length);
    while(picks.length<count)picks.push(pool.splice(this.random(pool.length),1)[0]);
    return picks;
  }
  pickOptions(){
    const options={};
    for(const id of this.state.config.topics)if(this.topicWords(id).length)options[id]=this.pickWords(id);
    return options;
  }
  startTurn(seat){
    const s=this.state,p=this.bySeat(seat),now=this.now(),duration=s.config.choose_seconds*1000,options=this.pickOptions();
    // 游戏中主播把词库删空了：出不了题就结束这局
    if(!Object.keys(options).length){this.addFeed({kind:'system',text:'选的种类和难度里没有词了，游戏提前结束'});this.finish();return;}
    s.turn={seat,drawer_id:p.id,options,topic:'',word:'',topic_name:'',deadline:now+duration,duration,guessed:[],revealed:[]};
    s.phase='choosing';s.paused=null;this.clearInk();
    this.addFeed({kind:'system',text:`第${s.round}轮 · 轮到 ${seat}号 ${p.name} 选词`});
  }
  choose(topic,word){
    const s=this.state,t=s.turn,duration=s.config.draw_seconds*1000;
    t.topic=topic;t.topic_name=this.topicName(topic);t.word=word;t.deadline=this.now()+duration;t.duration=duration;
    s.used.push(word);if(s.used.length>MAX_USED)s.used.splice(0,s.used.length-MAX_USED);
    s.phase='drawing';this.clearInk();
    this.addFeed({kind:'system',text:`${t.seat}号 开始画了，主题：${this.topicName(topic)}`});
  }
  reveal(reason){
    const s=this.state,t=s.turn,duration=s.config.reveal_seconds*1000;
    s.phase='reveal';t.deadline=this.now()+duration;t.duration=duration;
    const n=t.guessed.length;
    this.addFeed({kind:'answer',text:`答案是「${t.word}」${reason==='all'?'，全员猜中！':n?`，${n}人猜中`:'，没人猜中'}`});
  }
  // 下一位：号码比当前大的里最小的；没有了就进入下一轮；轮数到了就结束。
  advance(after=this.state.turn?.seat??0){
    const s=this.state,seats=s.players.map(p=>p.seat).sort((a,b)=>a-b);
    if(s.players.length<2){this.finish();return;}
    const next=seats.find(seat=>seat>after);
    if(next!==undefined){this.startTurn(next);return;}
    if(s.round>=s.config.rounds){this.finish();return;}
    s.round++;this.startTurn(seats[0]);
  }
  finish(){
    const s=this.state;
    s.phase='finished';s.paused=null;
    s.results=[...s.players].sort((a,b)=>b.score-a.score||a.seat-b.seat).map(({id,name,face,seat,score})=>({id,name,face,seat,score}));
    this.addFeed({kind:'system',text:s.results[0]?`游戏结束！冠军 ${s.results[0].seat}号 ${s.results[0].name}`:'游戏结束'});
  }
  // 每 1/4 秒查一次：时间到了切到下一步；画到 60% 时给一个字的提示（3 个字以上的词）。
  tick(){
    const s=this.state,t=s.turn,now=this.now();
    if(!TIMED.includes(s.phase)||!t)return Promise.resolve();
    const due=now>=t.deadline,hint=s.phase==='drawing'&&!t.revealed.length&&[...t.word].length>=3&&now>=t.deadline-t.duration*0.4;
    if(!due&&!hint)return Promise.resolve();
    return this.serial(()=>{
      const s=this.state,t=s.turn,now=this.now();
      if(!TIMED.includes(s.phase)||!t)return;
      return this.commit(()=>{
        if(now<t.deadline){
          if(s.phase!=='drawing'||t.revealed.length)return false;
          const chars=[...t.word],choices=chars.map((ch,i)=>i).filter(i=>!/[\s·]/.test(chars[i]));
          t.revealed.push(choices[this.random(choices.length)]);
          this.addFeed({kind:'system',text:`提示：${this.hint()}`});
          return;
        }
        if(s.phase==='choosing'){
          // 画手打开了链接但没选：随便给一个词接着画；根本没来：跳过这位。
          if((this.presence.get(t.seat)||0)>0){
            const topics=Object.keys(t.options).filter(id=>t.options[id].length),topic=topics[this.random(topics.length)],words=t.options[topic];
            this.choose(topic,words[this.random(words.length)]);
          }else{this.addFeed({kind:'system',text:`${t.seat}号 没打开链接，跳过`});this.advance();}
        }else if(s.phase==='drawing')this.reveal('time');
        else this.advance();
      });
    });
  }
  rememberFace(event){
    const face=safeFace(event.face);if(!face)return Promise.resolve();
    return this.serial(()=>{
      const player=this.byId(playerId(event));
      if(!player||player.face===face)return;
      return this.commit(()=>{player.face=face;});
    });
  }
  deactivate(){return this.serial(()=>TIMED.includes(this.state.phase)?this.commit(()=>{const s=this.state;s.paused={phase:s.phase,remaining:Math.max(1000,s.turn.deadline-this.now())};s.phase='paused';}):undefined);}
  async close(){await this.queue;}
}
module.exports={DrawGuess,normalizeConfig,normalizeText,MAX_PLAYERS,CANVAS,TOPICS,OPTIONS_PER_TOPIC};
