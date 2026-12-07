const {EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const {readJson,atomicJson}=require('./storage.cjs');
const {safeFace}=require('./avatar.cjs');

// 点歌台：观众发「点歌 歌名」进排队，画面上显示「正在唱」和排队列表（多了自动滚动）。
// 主播在控制台切下一首、置顶、删除、清空，也能手动加歌。
// 限制：同一个人隔多久才能再点（cooldown_seconds，0 = 不限）、每人最多排几首（per_user）、队列最多几首（max_queue）、同一首歌不重复排。
const STYLES=['carrot','bunny','vinyl','cloud'];
const MAX_SONG=30,MAX_NAME=40,MAX_LOG=30,MAX_HISTORY=30,MAX_QUEUE=200;
// control_next：主播、房管发这些词（整条弹幕就是这个词）就切下一首，空格隔开，空 = 不用弹幕切歌
// cd：画面上显示 CD 唱片机（跟着电脑声音转、显示电脑在放的歌名）；auto_match：电脑放的歌在队里，就自动换成「正在唱」
// font_scale：字号（百分比）；text_color / sub_color：歌名 / 小字颜色，空 = 跟风格；
// layout：画面上用鼠标拖过的块（标题 head、CD cd、正在唱 now、排队 list），存相对默认位置的偏移，单位是画面宽 / 高的百分比
const DEFAULTS={title:'点歌台',keyword:'点歌',cooldown_seconds:60,per_user:2,max_queue:30,style:'carrot',transparent:false,control_next:'过 下一首 切歌',cd:false,auto_match:true,font_scale:100,text_color:'',sub_color:'',layout:{},source:'',source_name:'',audio_device:'',
  // 连唱挑战（比如「100首连唱」）：goal = 画面上显示，goal_title 空 = 「目标首连唱」，goal_auto = 换到下一首自动 +1，goal_command = 主播房管的弹幕口令
  goal:false,goal_title:'',goal_target:100,goal_auto:true,goal_command:'连唱',fonts:{}};
const MAX_GOAL=9999;
// 画面上能单独设字体的几块（空 = 跟风格）
const SONG_FONTS={title:'标题',tip:'点歌提示',goal:'连唱进度',cd:'电脑在放',now:'正在唱',list:'排队列表'};
const {fontMap}=require('./fonts.cjs');
const CONTROL_GAP=3000;
const LAYOUT_PARTS=['head','goal','cd','now','list'];
function normalizeLayout(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('画面布局无效');
  const layout={};
  for(const key of LAYOUT_PARTS){
    const part=input[key];if(part==null)continue;
    if(typeof part!=='object'||!Number.isFinite(part.x)||!Number.isFinite(part.y))throw new Error('画面布局无效');
    const x=Math.round(Math.max(-100,Math.min(100,part.x))*10)/10,y=Math.round(Math.max(-100,Math.min(100,part.y))*10)/10;
    if(x||y)layout[key]={x,y};
  }
  return layout;
}
function color(value,label){
  if(value==='')return '';
  if(typeof value!=='string'||!/^#[0-9a-f]{6}$/i.test(value.trim()))throw new Error(`${label}需要像 #ff6699 这样的颜色`);
  return value.trim().toLowerCase();
}

function int(value,min,max,label){
  if(!Number.isInteger(value)||value<min||value>max)throw new Error(`${label}需要${min}～${max}的整数`);
  return value;
}
function normalizeConfig(input={},base=DEFAULTS){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('点歌台设置无效');
  const c={...base,...input,fonts:{...base.fonts,...input.fonts}};
  const title=typeof c.title==='string'?c.title.trim():'';
  if(!title||title.length>12)throw new Error('标题需要1～12个字');
  const keyword=typeof c.keyword==='string'?c.keyword.trim():'';
  if(!keyword||keyword.length>8||/\s/.test(keyword))throw new Error('点歌口令需要1～8个字，不能有空格');
  if(!STYLES.includes(c.style))throw new Error('画面风格无效');
  if(typeof c.transparent!=='boolean')throw new Error('背景透明只能是开或关');
  if(typeof c.cd!=='boolean'||typeof c.auto_match!=='boolean')throw new Error('CD 唱片机设置只能是开或关');
  if(typeof c.control_next!=='string')throw new Error('切歌口令无效');
  if(typeof c.source!=='string'||c.source.length>200||typeof c.source_name!=='string')throw new Error('音源无效');
  if(typeof c.audio_device!=='string'||c.audio_device.trim().length>100)throw new Error('声音来源无效');
  if(typeof c.goal!=='boolean'||typeof c.goal_auto!=='boolean')throw new Error('连唱设置只能是开或关');
  const goalTitle=typeof c.goal_title==='string'?c.goal_title.trim():null;
  if(goalTitle===null||goalTitle.length>12)throw new Error('连唱标题最多12个字');
  const goalCommand=typeof c.goal_command==='string'?c.goal_command.trim():'';
  if(!goalCommand||goalCommand.length>6||/\s/.test(goalCommand))throw new Error('连唱口令需要1～6个字，不能有空格');
  if(goalCommand===keyword)throw new Error('连唱口令不能和点歌口令一样');
  const words=controlWords(c.control_next);
  if(words.length>6||words.some(w=>w.length>8))throw new Error('切歌口令最多6个，每个最多8个字');
  return {title,keyword,cooldown_seconds:int(c.cooldown_seconds,0,3600,'点歌间隔（秒）'),per_user:int(c.per_user,1,20,'每人最多排几首'),max_queue:int(c.max_queue,1,MAX_QUEUE,'队列最多几首'),style:c.style,transparent:c.transparent,control_next:words.join(' '),cd:c.cd,auto_match:c.auto_match,
    font_scale:int(c.font_scale,60,250,'字号（%）'),text_color:color(c.text_color,'歌名颜色'),sub_color:color(c.sub_color,'小字颜色'),layout:normalizeLayout(c.layout),
    // 音源：空 = 自动（谁在放跟谁）；否则只跟这个播放器（source_name 是它的名字，没打开时控制台显示用）
    source:c.source.trim(),source_name:c.source.trim()?c.source_name.trim().slice(0,20):'',
    // 声音来源：空 = 电脑扬声器；否则是录音设备的名字（机架的虚拟声卡），桌面版录它
    audio_device:c.audio_device.trim(),
    goal:c.goal,goal_title:goalTitle,goal_target:int(c.goal_target,1,MAX_GOAL,'连唱目标（首）'),goal_auto:c.goal_auto,goal_command:goalCommand,
    fonts:fontMap(c.fonts,Object.keys(SONG_FONTS))};
}
const controlWords=text=>[...new Set(String(text).split(/[\s,，、|/]+/).map(w=>w.trim()).filter(Boolean))];
// 弹幕「过！」「下一首～」也算：去掉首尾的标点和表情符号再比
const bare=text=>String(text||'').trim().replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu,'');
// 电脑放的歌和队里的歌是不是同一首：一样，或者一个包含另一个（「晴天」和「晴天 周杰伦」）；
// 电脑那边的歌名去掉括号里的版本说明（「晴天 (Live)」「晴天【伴奏】」）和「 - 歌手」再比
const PUNCT=/[()（）\[\]【】\-—_·.]/g;
function songMatches(queued,title){
  const q=sameSong(queued).replace(PUNCT,'');
  if(!q)return false;
  const raw=String(title||'');
  const names=[raw,raw.replace(/[(（[【][^)）\]】]*[)）\]】]/g,''),raw.split(/\s+[-—]\s+/)[0]].map(x=>sameSong(x).replace(PUNCT,'')).filter(Boolean);
  return names.some(t=>q===t||(q.length>=2&&t.includes(q))||(t.length>=2&&q.includes(t)));
}
// 连唱口令（整条弹幕，口令在最前面）：返回要做什么，不是连唱口令返回 null
function goalFrom(text,word){
  const t=String(text||'').trim();
  if(!word||!t.startsWith(word))return null;
  const rest=t.slice(word.length).trim().replace(/[！!。.~～]+$/,'').replace(/＋/g,'+').replace(/[－—]/g,'-').replace(/[０-９]/g,d=>String.fromCharCode(d.charCodeAt(0)-0xfee0));
  let m;
  if((m=/^([+-])\s*(\d{0,4})$/.exec(rest)))return {op:'add',n:(m[1]==='-'?-1:1)*(m[2]?Number(m[2]):1)};
  if((m=/^(?:第)?(\d{1,4})(?:首)?$/.exec(rest)))return {op:'set',n:Number(m[1])};
  if((m=/^目标\s*(\d{1,4})(?:首)?$/.exec(rest)))return Number(m[1])>0?{op:'target',n:Number(m[1])}:null;
  if(/^(清零|归零|重来|重置)$/.test(rest))return {op:'reset'};
  if(/^(开|打开|显示|开始)$/.test(rest))return {op:'show',on:true};
  if(/^(关|关闭|隐藏|结束)$/.test(rest))return {op:'show',on:false};
  if((m=/^(?:标题|名字)\s*(.{1,12})$/.exec(rest)))return {op:'title',text:m[1].trim()};
  return null;
}
function playerKey(event){
  const uid=String(event.uid??'');
  return uid&&uid!=='0'?'uid:'+uid:'name:'+String(event.user||'').trim();
}
// 歌名比较：去掉空格、书名号和大小写，「《晴天》」「晴 天」算同一首
const sameSong=text=>String(text).replace(/[\s《》<>「」『』"'“”‘’]/g,'').toLowerCase();
// 「点歌 稻香」「点歌：稻香」「点歌《稻香》」都认；口令后面直接跟字也行（点歌稻香）
function songFrom(text,keyword){
  const t=String(text||'').trim();
  if(!t.startsWith(keyword))return null;
  const song=t.slice(keyword.length).replace(/^[\s:：,，、]+/,'').replace(/^《(.+)》$/,'$1').replace(/\s+/g,' ').trim();
  return song;
}

class SongRequest extends EventEmitter{
  constructor(dir,{platform='bilibili',now=Date.now}={}){
    super();this.file=path.join(dir,'song-request.json');this.platform=platform;this.now=now;this.queue=Promise.resolve();
    // 电脑上正在放的歌（读 Windows 的播放器信息），不存盘
    this.rawPlayer={available:false,running:false,error:'',tracks:[]};
    // 录音那边：有哪些录音设备、现在录的是哪一路、录不到的原因（桌面版才有，不存盘）
    this.audio={available:false,devices:[],device:'',error:''};this.lastControl=-Infinity;this.heard='';
  }
  async init(){
    const saved=await readJson(this.file,null);
    let config;try{config=normalizeConfig(saved?.config||{});}catch{config=normalizeConfig({});}
    const song=x=>x&&typeof x==='object'&&typeof x.id==='string'&&typeof x.song==='string'&&x.song&&x.song.length<=MAX_SONG&&typeof x.user==='string'&&typeof x.key==='string';
    this.state={config,
      current:song(saved?.current)?saved.current:null,
      songs:Array.isArray(saved?.songs)?saved.songs.filter(song).slice(0,MAX_QUEUE):[],
      history:Array.isArray(saved?.history)?saved.history.filter(song).slice(0,MAX_HISTORY):[],
      last:saved?.last&&typeof saved.last==='object'&&!Array.isArray(saved.last)?saved.last:{},
      log:Array.isArray(saved?.log)?saved.log.slice(0,MAX_LOG):[],sequence:Number.isInteger(saved?.sequence)?saved.sequence:0,
      // 连唱已经唱了几首
      goal_count:Number.isInteger(saved?.goal_count)&&saved.goal_count>=0?Math.min(MAX_GOAL,saved.goal_count):0};
    // 头像只认 B站/抖音 图床的地址（画面经 /api/avatar 代取），别的一律丢掉
    for(const x of [this.state.current,...this.state.songs,...this.state.history])if(x){const face=safeFace(x.face);if(face)x.face=face;else delete x.face;}
    return this;
  }
  snapshot(){
    const s=this.state;
    return structuredClone({config:s.config,goal_count:s.goal_count,current:s.current,songs:s.songs,history:s.history.slice(0,10),log:s.log,sequence:s.sequence,player:this.playerView(),audio:this.audio,platform:this.platform,styles:STYLES,now:this.now()});
  }
  serial(work){const run=this.queue.then(work);this.queue=run.catch(()=>{});return run;}
  async commit(work){
    const before=structuredClone(this.state);
    let result;
    try{
      result=work();
      if(result===false)return this.snapshot();
      await atomicJson(this.file,this.state,{compact:true});
    }catch(error){this.state=before;throw error;}
    const next=this.snapshot();this.emit('state',next);return next;
  }
  note(kind,text){
    const s=this.state;
    s.log.unshift({time:this.now(),kind,text:String(text).slice(0,80)});s.log.length=Math.min(s.log.length,MAX_LOG);
  }
  // 能不能点：返回不能点的原因（null = 能点）
  problem(key,song,{manual=false}={}){
    const s=this.state,c=s.config;
    if(!song)return '口令后面要跟歌名';
    if(song.length>MAX_SONG)return `歌名最多${MAX_SONG}个字`;
    const same=sameSong(song);
    if(s.songs.some(x=>sameSong(x.song)===same)||(s.current&&sameSong(s.current.song)===same))return `《${song}》已经在队里了`;
    if(s.songs.length>=c.max_queue)return `队列满了（${c.max_queue}首）`;
    if(manual)return null;
    if(s.songs.filter(x=>x.key===key).length>=c.per_user)return `已经排了${c.per_user}首，等唱完再点`;
    const last=s.last[key];
    if(c.cooldown_seconds&&Number.isFinite(last)&&this.now()-last<c.cooldown_seconds*1000)return `还要等${Math.ceil((c.cooldown_seconds*1000-(this.now()-last))/1000)}秒才能再点`;
    return null;
  }
  // 把「正在唱」换成 next（null = 不唱了），原来正在唱的进已唱记录
  sing(next,text){
    const s=this.state;
    if(s.current){s.history.unshift({...s.current,done:this.now()});s.history.length=Math.min(s.history.length,MAX_HISTORY);}
    s.current=next||null;s.sequence++;
    // 连唱开着、自动计数：换上一首新歌就 +1
    if(next&&s.config.goal&&s.config.goal_auto)s.goal_count=Math.min(MAX_GOAL,s.goal_count+1);
    if(text!==undefined)this.note('next',text);
  }
  started(song){return song?`开始唱《${song.song}》（${song.user} 点的）`:'队里没有歌了';}
  receiveChat(event){
    if(event?.type!=='chat')return Promise.resolve();
    // 主播、房管发「过」「下一首」：切下一首（3 秒内只切一次，免得几个房管同时发切掉两首）
    if(event.manager&&controlWords(this.state.config.control_next).includes(bare(event.text)))return this.serial(()=>{
      if(this.now()-this.lastControl<CONTROL_GAP)return;
      this.lastControl=this.now();
      const who=String(event.user||'房管').trim().slice(0,MAX_NAME)||'房管';
      return this.commit(()=>{const next=this.state.songs.shift();this.sing(next,`${who} 切歌：${this.started(next)}`);});
    });
    // 主播、房管的连唱口令：「连唱+1」「连唱-1」「连唱 23」「连唱目标 100」「连唱清零」「连唱开」「连唱关」「连唱标题 生日连唱」
    const goal=event.manager?goalFrom(event.text,this.state.config.goal_command):null;
    if(goal)return this.serial(()=>{
      const who=String(event.user||'房管').trim().slice(0,MAX_NAME)||'房管';
      return this.goalRun(goal,who);
    });
    const song=songFrom(event.text,this.state.config.keyword);
    if(song===null)return Promise.resolve();
    return this.serial(()=>{
      const s=this.state,key=playerKey(event),user=String(event.user||'观众').trim().slice(0,MAX_NAME)||'观众';
      if(key==='name:')return;
      const why=this.problem(key,song);
      // 点不上的只记在控制台的记录里（不存盘，免得刷屏的弹幕一直写文件）
      if(why){this.note('reject',`${user}：${why}`);this.emit('state',this.snapshot());return;}
      return this.commit(()=>{
        const face=safeFace(event.face);
        s.songs.push({id:randomUUID(),song,user,key,...(face?{face}:{}),time:this.now()});
        s.last[key]=this.now();
        // 冷却记录只留最近点过的 500 人
        const keys=Object.keys(s.last);if(keys.length>500)for(const k of keys.slice(0,keys.length-500))delete s.last[k];
        s.sequence++;
        this.note('add',`${user} 点了《${song}》，排第${s.songs.length}首`);
      });
    });
  }
  // 头像有时比弹幕晚到（B站要另外查）：排队里和正在唱的同一个人补上头像
  rememberFace(event){
    const face=safeFace(event?.face),key=playerKey(event||{});
    if(!face||key==='name:')return Promise.resolve();
    return this.serial(()=>{
      const s=this.state,mine=[s.current,...s.songs].filter(x=>x&&x.key===key&&x.face!==face);
      if(!mine.length)return;
      return this.commit(()=>{for(const x of mine)x.face=face;});
    });
  }
  action(input={}){return this.serial(()=>this.run(input||{}));}
  // 连唱计数和设置（控制台按钮、主播房管弹幕都走这里）；who 是谁改的，记在点歌记录里
  goalRun(goal,who='主播'){
    const s=this.state,c=s.config;
    const count=n=>Math.max(0,Math.min(MAX_GOAL,n));
    switch(goal.op){
      case 'add':{const next=count(s.goal_count+goal.n);if(next===s.goal_count)return this.snapshot();return this.commit(()=>{s.goal_count=next;this.note('goal',`${who}：连唱${goal.n>0?'+':''}${goal.n}，现在 ${next}/${c.goal_target}`);});}
      case 'set':{const next=count(goal.n);if(next===s.goal_count)return this.snapshot();return this.commit(()=>{s.goal_count=next;this.note('goal',`${who}：连唱改成 ${next}/${c.goal_target}`);});}
      case 'reset':return this.commit(()=>{if(!s.goal_count)return false;s.goal_count=0;this.note('goal',`${who}：连唱清零`);});
      case 'target':{const config=normalizeConfig({goal_target:goal.n},c);return this.commit(()=>{s.config=config;this.note('goal',`${who}：连唱目标改成 ${config.goal_target} 首`);});}
      case 'title':{const config=normalizeConfig({goal_title:goal.text},c);return this.commit(()=>{s.config=config;this.note('goal',`${who}：连唱标题改成「${config.goal_title||config.goal_target+'首连唱'}」`);});}
      case 'show':return this.commit(()=>{if(c.goal===goal.on)return false;s.config={...c,goal:goal.on};this.note('goal',`${who}：${goal.on?'打开':'关掉'}了连唱显示`);});
      default:throw new Error('未知连唱操作');
    }
  }
  run(input){
    const s=this.state;
    const find=id=>{const i=s.songs.findIndex(x=>x.id===id);if(i<0)throw new Error('这首歌已经不在队里了');return i;};
    switch(input.action){
      case 'configure':{
        const config=normalizeConfig(input.config,s.config),source=config.source!==s.config.source;
        if(config.cd!==s.config.cd||config.auto_match!==s.config.auto_match||source)this.heard='';
        // 换了音源：马上按新音源的歌再对一次排队
        return this.commit(()=>{s.config=config;}).then(async state=>source?(await this.followPlayer(JSON.stringify(this.playerView())))||this.snapshot():state);
      }
      // 下一首：排第一的变成「正在唱」，原来正在唱的进已唱记录
      case 'next':return this.commit(()=>{const next=s.songs.shift();this.sing(next,this.started(next));});
      case 'play':{const i=find(input.id);return this.commit(()=>{const next=s.songs.splice(i,1)[0];this.sing(next,this.started(next));});}
      case 'finish':return this.commit(()=>{if(!s.current)return false;this.sing(null);});
      case 'top':{const i=find(input.id);return this.commit(()=>{if(i===0)return false;s.songs.unshift(s.songs.splice(i,1)[0]);s.sequence++;});}
      case 'remove':{const i=find(input.id);return this.commit(()=>{const [x]=s.songs.splice(i,1);s.sequence++;this.note('remove',`删掉了《${x.song}》`);});}
      case 'clear':return this.commit(()=>{if(!s.songs.length)return false;s.songs=[];s.sequence++;this.note('clear','清空了排队');});
      // 画面上用鼠标拖完一块：存整份布局（{} = 恢复默认）
      case 'layout':{const config=normalizeConfig({layout:input.layout},s.config);return this.commit(()=>{s.config=config;});}
      // 连唱：控制台的 +1 / -1 / 改成几首 / 清零
      case 'goal':{
        const op=input.op,n=Number(input.n);
        if(op==='reset')return this.goalRun({op});
        if(!['add','set'].includes(op)||!Number.isInteger(n)||Math.abs(n)>MAX_GOAL)throw new Error('连唱数字无效');
        return this.goalRun({op,n});
      }
      case 'reset_cooldown':return this.commit(()=>{s.last={};});
      // 主播手动加歌：不受冷却和每人上限限制
      case 'add':{
        const song=typeof input.song==='string'?input.song.replace(/\s+/g,' ').trim():'';
        const user=typeof input.user==='string'&&input.user.trim()?input.user.trim().slice(0,MAX_NAME):'主播';
        const why=this.problem('host',song,{manual:true});if(why)throw new Error(why);
        return this.commit(()=>{s.songs.push({id:randomUUID(),song,user,key:'host',time:this.now()});s.sequence++;this.note('add',`${user} 点了《${song}》，排第${s.songs.length}首`);});
      }
      default:throw new Error('未知点歌台操作');
    }
  }
  // 电脑上在放什么（NowPlaying 的状态）：画面显示歌名；开了自动换歌，放的歌在队里就换成「正在唱」。
  // 同一首歌只换一次：主播手动切走以后，不会因为电脑还在放这首又被换回来
  setPlayer(player={}){
    const clean=t=>t&&typeof t==='object'&&typeof t.title==='string'?{id:String(t.id??t.app??'').slice(0,200),title:String(t.title).slice(0,80),artist:String(t.artist||'').slice(0,60),app:String(t.app||'').slice(0,20),playing:!!t.playing,cover:/^[0-9a-f]{16,64}$/.test(String(t.cover||''))?t.cover:''}:null;
    const tracks=(Array.isArray(player.tracks)?player.tracks:[player.track]).map(clean).filter(Boolean).slice(0,12);
    const raw={available:!!player.available,running:!!player.running,error:String(player.error||''),tracks};
    return this.serial(()=>{const before=JSON.stringify(this.playerView());this.rawPlayer=raw;return this.followPlayer(before);});
  }
  // 画面和控制台看到的播放器：按设置的音源挑一首（自动 = 正在放的优先）；sources = 现在报了歌名的播放器，一个播放器一项
  playerView(){
    const r=this.rawPlayer,source=this.state?.config.source||'';
    const pool=source?r.tracks.filter(t=>t.id===source):r.tracks;
    const track=pool.find(t=>t.playing)||pool[0]||null,sources=[];
    for(const t of r.tracks){
      const item={id:t.id,app:t.app,title:t.title,playing:t.playing},i=sources.findIndex(x=>x.id===t.id);
      if(i<0)sources.push(item);else if(t.playing&&!sources[i].playing)sources[i]=item;
    }
    return {available:r.available,running:r.running,error:r.error,track:track&&{...track},sources};
  }
  setAudio(info={}){
    const next={available:!!info.available,devices:Array.isArray(info.devices)?info.devices.filter(x=>typeof x==='string').map(x=>x.slice(0,100)).slice(0,40):[],device:String(info.device||'').slice(0,100),error:String(info.error||'').slice(0,200)};
    return this.serial(()=>{if(JSON.stringify(next)===JSON.stringify(this.audio))return;this.audio=next;this.emit('state',this.snapshot());});
  }
  // 按现在选中的那首对排队（自动换歌），播放器信息变了就通知画面；before = 变之前的 playerView
  followPlayer(before){
    const view=this.playerView(),changed=JSON.stringify(view)!==before;
    const s=this.state,t=view.track,heard=t?`${t.title}|${t.artist}`:'';
    if(t&&t.playing&&heard!==this.heard){
      this.heard=heard;
      if(s.config.cd&&s.config.auto_match&&!(s.current&&songMatches(s.current.song,t.title))){
        const i=s.songs.findIndex(x=>songMatches(x.song,t.title));
        if(i>=0)return this.commit(()=>{const song=s.songs.splice(i,1)[0];this.sing(song,`听到电脑在放《${t.title}》，自动换成正在唱（${song.user} 点的）`);});
      }
    }
    if(!t)this.heard='';
    if(changed)this.emit('state',this.snapshot());
  }
  async close(){await this.queue;}
}
module.exports={SONG_FONTS,SongRequest,goalFrom,normalizeConfig,songFrom,sameSong,songMatches,controlWords,STYLES,DEFAULTS,MAX_SONG};
