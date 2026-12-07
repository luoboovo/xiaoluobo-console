const {EventEmitter}=require('node:events');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {readJson,atomicJson}=require('./storage.cjs');
const {normalizeMedia}=require('./overtime-media.cjs');
const {PK_FIELDS,PK_FIELD_IDS,linkState,lookupRoom,rivalAudience,pkVars}=require('./pk-lookup.cjs');
const blindCsv=require('./blind-csv.cjs');

// 直播间机器人：欢迎进场、感谢礼物与关注、@机器人查询盲盒记录、@机器人由 DeepSeek 按人设回复。
// AI 服务商：都走 OpenAI 兼容接口（{base}/chat/completions、{base}/models），免费的排在前面。
// 免费模型名单经常变，模型列表以服务商实时返回为准；free 只是给页面标注用。
const AI_PROVIDERS={
  zhipu:{name:'智谱 BigModel',base:'https://open.bigmodel.cn/api/paas/v4',free:'GLM Flash 系列模型免费',models:['glm-4.7-flash','glm-4.5-flash','glm-4-flash-250414'],isFree:id=>/flash/i.test(id),keyUrl:'https://open.bigmodel.cn/usercenter/apikeys'},
  siliconflow:{name:'硅基流动 SiliconFlow',base:'https://api.siliconflow.cn/v1',free:'有免费模型，以控制台模型广场的 Free 标签为准',models:['THUDM/GLM-4-9B-0414'],isFree:()=>false,keyUrl:'https://cloud.siliconflow.cn/account/ak'},
  openrouter:{name:'OpenRouter',base:'https://openrouter.ai/api/v1',free:'名字带 :free 的模型免费，每天约 50 次',models:[],isFree:(id,m)=>id.endsWith(':free')||Boolean(m?.pricing)&&Number(m.pricing.prompt)===0&&Number(m.pricing.completion)===0,keyUrl:'https://openrouter.ai/keys'},
  ollama:{name:'本机 Ollama',base:'http://127.0.0.1:11434/v1',free:'模型跑在自己电脑上，完全免费，需要先安装 Ollama 并下载模型',noKey:true,editableBase:true,models:[],isFree:()=>true,keyUrl:'https://ollama.com/download',timeout:90000},
  deepseek:{name:'DeepSeek 官方',base:'https://api.deepseek.com',free:'',models:['deepseek-chat','deepseek-reasoner'],isFree:()=>false,keyUrl:'https://platform.deepseek.com/api_keys'},
  custom:{name:'自定义（OpenAI 兼容）',base:'',free:'',optionalKey:true,editableBase:true,models:[],isFree:()=>false,keyUrl:''}
};
// 服务地址只接受 http(s)，去掉末尾的 /。
function baseUrlOf(value){
  if(value===undefined||value===null||value==='')return '';
  let url;try{url=new URL(String(value).trim());}catch{throw new Error('服务地址无效，请填 http:// 或 https:// 开头的地址');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error('服务地址无效，请填 http:// 或 https:// 开头的地址');
  return url.href.replace(/\/+$/,'');
}
const DEFAULT_GIFT_TIERS=[
  {min:0,max:10,lines:'谢谢{user}送的{gift}×{count}',use_ai:false},
  {min:10,max:100,lines:'感谢{user}送的{gift}×{count}，老板破费啦！\n谢谢{user}的{gift}×{count}，爱了爱了！',use_ai:false},
  {min:100,max:1000,lines:'哇！{user}送了{gift}×{count}！谢谢老板，老板大气！',use_ai:false},
  {min:1000,max:null,lines:'天哪！！感谢{user}的{gift}×{count}，给老板磕一个！',use_ai:false}
];
const DEFAULTS={
  enabled:false,
  names:'',
  max_length:20,
  interval_seconds:2,
  welcome:{enabled:false,template:'欢迎{user}来到直播间~',merge_seconds:5,user_cooldown_minutes:30,back_days:1,back_template:'好久不见呀{user}，都{ago}没来啦，想你了~'},
  gift:{enabled:false,ai_all:false,tiers:DEFAULT_GIFT_TIERS,template:'谢谢{user}送的{gift}×{count}',blind_template:'谢谢{user}的{box}×{count}，开出了{gift}，{profit}',guard_template:'感谢{user}开通{gift}，欢迎上船！',merge_seconds:3,min_value:0,big_value:30},
  follow:{enabled:false,template:'谢谢{user}的关注~'},
  blindbox:{enabled:false,keyword:'查询盲盒记录',require_mention:true,template:'{user}今天开了{today_count}个盲盒，{today_profit}；累计{count}个，投入{cost}元，开出{value}元，{profit}',empty_template:'{user}还没有盲盒记录哦',today_keyword:'今日盲盒',today_template:'今日盲盒：{users}人开了{count}个，投入{cost}元，开出{value}元，{profit}',today_box_template:'{box}{count}个：投{cost}元开{value}元，{profit}',today_empty:'今天还没有人开盲盒'},
  cue:{enabled:false,interval_minutes:3,silent_minutes:5,active_minutes:30,user_cooldown_minutes:60,use_ai:false,templates:'来了好一会儿啦，冒个泡聊聊天呗~\n还在吗？弹幕区等你哦\n别潜水啦，来说句话嘛',random_templates:'被我随机点到啦，跟大家打个招呼吧~\n恭喜被点名！今天过得怎么样呀？\n点到你啦，给主播扣个1吧'},
  scene_command:{enabled:false,who:'admin',users:''},
  // 专属进场视频：按 UID 认人（改昵称、戴装扮都不影响），进场时在素材窗口 / OBS 素材源播一段视频。
  entrance:{enabled:false,cooldown_minutes:60,muted:false,list:[]},
  // 连麦查对手（功能名沿用 pk）：一连麦（普通连麦、多人连线、PK 都算）就查连麦对象的直播间，把勾上的几项发到弹幕里；打开 ask 后观众发口令也能查。
  // visit：连麦时对面的观众（在那边在线榜 / 大航海名单里，或戴着那边的粉丝牌）来了，说「来串门啦」。
  pk:{enabled:false,fields:['guards','online','followers','fansClub'],template:'连麦的是{name}，{info}',ask:false,keyword:'查对手',idle_template:'现在没在连麦哦~',visit:true,visit_template:'欢迎{rival}家的{user}来串门啦~'},
  ai:{enabled:false,model:'deepseek-chat',persona:'你是小萝卜直播间的小助手“萝卜酱”，性格活泼可爱，说话简短俏皮，会热情地和观众聊天。',max_chars:40,user_cooldown_seconds:10},
  // AI 应答：弹幕里说到关键词（不用 @ 机器人）就用 AI 回复。words 每行一个关键词；match：contains 包含就算 / exact 整条弹幕一模一样才算。
  // 用的服务商、模型、Key、人设和「AI 聊天」是同一套。
  ai_answer:{enabled:false,words:'',match:'contains',user_cooldown_seconds:10}
};
// 机器人页最上面的「功能开关」：每个功能单独开，默认全关。
const FEATURES=['welcome','entrance','gift','follow','blindbox','pk','ai','ai_answer','cue','scene_command'];
const FEATURE_NAMES={welcome:'欢迎进场',entrance:'专属进场视频',gift:'感谢礼物',follow:'感谢关注',blindbox:'盲盒查询',pk:'PK 查对手',ai:'AI 聊天',ai_answer:'AI 应答',cue:'点名冒泡',scene_command:'直播场景口令'};
// 授权（lib/license.cjs）：机器人总开关叫 robot，各功能叫 robot.<功能>。没授权时打不开；授权到期会被自动关掉。
const licenseError=name=>Object.assign(new Error(`「${name}」需要授权，请到 配置 → 授权 里激活`),{code:'LICENSE'});
// 机器人没授权时，这些会往直播间发东西的操作也不让用。
const SENDING_ACTIONS=new Set(['say','like','cue_now','cue_random','scene_start','test_gift','entrance_test']);
// 配置里记着这个版本号；旧版（各功能默认开着）的配置第一次读取时把功能全部关掉，想用哪个再到最上面打开。
const SWITCHES_VERSION=1;
function featuresOff(saved){
  if(!saved||typeof saved!=='object'||Array.isArray(saved)||saved.switches===SWITCHES_VERSION)return saved;
  const out={...saved};
  for(const key of FEATURES)out[key]={...(out[key]&&typeof out[key]==='object'?out[key]:{}),enabled:false};
  return out;
}
const PRIORITY={manual:0,query:0,ai:0,ai_answer:0,pk:1,visit:4,guard:1,gift:2,follow:3,welcome:4,cue:4,scene:4};
// 直播场景：主播切到某个场景（唱歌、跳舞…），机器人按间隔发应援话术并配上这个场景的表情。
const DEFAULT_SCENES=[
  {id:'sing',name:'唱歌',lines:'好听好听！\n打call打call！\n太好听啦，再来一首~',interval_seconds:40,emoticons:[]},
  {id:'dance',name:'跳舞',lines:'跳得太好看了！\n这个舞好绝！\n冲鸭冲鸭~',interval_seconds:40,emoticons:[]},
  {id:'game',name:'打游戏',lines:'加油加油！\n冲冲冲！\n这把稳了~',interval_seconds:60,emoticons:[]}
];
const MAX_SCENES=8;
// 感谢礼物按金额分档：每档有「从多少元」和「到多少元（不含）」，最高一档可以不封顶；
// 每档有自己的话术（每行一句随机挑），也可以让 AI 现写。不在任何档位里的礼物用默认一句。
const MAX_GIFT_TIERS=8,GIFT_VARS=['user','gift','count','value'];
const tierRange=t=>t.max===null?`${t.min}元以上`:`${t.min}～${t.max}元`;
function giftTiers(list){
  if(!Array.isArray(list)||!list.length||list.length>MAX_GIFT_TIERS)throw new Error(`感谢礼物需要1～${MAX_GIFT_TIERS}档`);
  // 旧版只有「从多少元」：到下一档为止，最高一档不封顶。
  if(list.every(t=>t&&typeof t==='object'&&!Object.hasOwn(t,'max'))){
    const sorted=[...list].sort((a,b)=>(Number(a.min)||0)-(Number(b.min)||0));
    list=sorted.map(t=>({...t,max:sorted.find(x=>(Number(x.min)||0)>(Number(t.min)||0))?.min??null}));
  }
  const tiers=list.map(t=>{
    if(!t||typeof t!=='object')throw new Error('礼物档位无效');
    const min=num(t.min,0,0,100000,'档位金额');
    const label=`「${min}元起」这一档`;
    const max=t.max===null||t.max===undefined||t.max===''?null:num(t.max,0,0,100000,`${label}的上限`);
    if(max!==null&&max<=min)throw new Error(`${label}的上限要比起点大`);
    const lines=str(t.lines,'',600,`${label}的话术`),use_ai=bool(t.use_ai,false),parts=cueLines(lines),ai_style=str(t.ai_style,'',100,`${label}的 AI 要求`);
    if(parts.length>10||parts.some(line=>Array.from(line).length>60))throw new Error(`${label}的话术最多10行，每行最多60个字`);
    if(!parts.length&&!use_ai)throw new Error(`${label}还没有话术，填几句或勾上「AI 现写」`);
    const unknown=parts.join('').match(/\{(\w+)\}/g)?.find(v=>!GIFT_VARS.includes(v.slice(1,-1)));
    if(unknown)throw new Error(`${label}的话术里 ${unknown} 不认识，只能用 {user} {gift} {count} {value}`);
    return {min,max,lines,use_ai,ai_style};
  }).sort((a,b)=>a.min-b.min);
  for(let i=1;i<tiers.length;i++){
    const prev=tiers[i-1],cur=tiers[i];
    if(prev.min===cur.min)throw new Error('礼物档位的起点不能重复');
    if(prev.max===null)throw new Error(`「${prev.min}元起」这一档不封顶，会和「${cur.min}元起」那一档重叠，请给它填个上限`);
    if(prev.max>cur.min)throw new Error(`「${tierRange(prev)}」和「${tierRange(cur)}」重叠了`);
  }
  return tiers;
}
// 送礼总价值（厘）落在哪一档（含起点、不含上限）；不在任何档位里返回 -1。
function tierIndex(tiers,milli){
  return tiers.findIndex(t=>milli>=t.min*1000&&(t.max===null||milli<t.max*1000));
}
// 盲盒开出了什么：「小花花×2、棒棒糖×1」。
function boxResults(p){return [...(p.results||[])].map(([name,n])=>`${name}×${n}`).join('、');}
// B站价值换成电池（1 电池 = 0.1 元），人设里按电池写规矩时也对得上。
function battery(milli){const n=Math.round(milli/10)/10;return Number.isInteger(n)?String(n):n.toFixed(1);}
// 让 AI 谢礼物时的要求：说清楚送了什么、值多少，语气按人设来。
// 金额落在哪一档由程序判断好，这一档的「AI 要求」直接交代给 AI，不让模型自己比大小。
function giftInstruction(p,tier,examples,limit,platform){
  const st=p.box&&p.stats;
  const what=p.guard?`开通了${p.gift}${p.count>1?`×${p.count}`:''}，上船成为舰队成员`:p.box?`开了${p.box}×${p.count}，开出了${boxResults(p)}${st?`，花了${yuan(st.cost)}元，开出的礼物值${yuan(st.gain)}元，这次${st.profit}（今天累计${st.today_profit}）。感谢时要说出这次的盈亏，赚了就一起开心，亏了就安慰一下`:''}`:`送了${p.gift}×${p.count}`;
  const worth=!p.box&&p.value>0?`，价值${yuan(p.value)}元${platform==='bilibili'?`（${battery(p.value)}电池）`:''}`:'';
  const rule=p.valueUnknown?'这份礼物的价值查不到，不要猜它值多少钱，也不要说它便宜或贵，正常热情地感谢。':tier?.ai_style?`这份礼物在「${tierRange(tier)}」这一档，这一档的要求必须照做：${tier.ai_style}。语气以这条要求为准，身份和自称还是按人设。`
    :p.value>0?`人设里如果对不同金额有不同的说法，就按这次的${yuan(p.value)}元来判断；没有的话金额越高感谢越隆重热情。`:'';
  const style=examples.length?`可以参考这些话术的内容（不要照抄）：${examples.slice(0,3).join(' / ')}。`:'';
  return `观众「${String(p.user).slice(0,40)}」${what}${worth}。请完全用你人设的身份、自称和说话方式写一句感谢弹幕，要提到观众的名字和礼物，不超过${limit}个字。${rule}${style}`;
}
const SCENE_AI_CHARS=30,GIFT_AI_CHARS=40,GIFT_AI_PARALLEL=3;
// 旧版盲盒感谢的默认话术：没改过的自动换成带盈亏的新默认。
const OLD_BLIND_TEMPLATE='谢谢{user}的{box}×{count}，开出了{gift}';
const DAY=86400000,VISIT_LIMIT=30000;
// 多久没来：不到一天按小时，不到一个月按天，再久按月、按年。
function awayText(ms){
  const days=Math.floor(ms/DAY);
  if(days<1)return `${Math.max(1,Math.floor(ms/3600000))}小时`;
  if(days<30)return `${days}天`;
  if(days<365)return `${Math.floor(days/30)}个月`;
  return `${Math.floor(days/365)}年`;
}
// AI 现编应援时给模型的要求：写好的话术当风格参考，最近发过的别重复。
function sceneInstruction(scene,lines,recent,limit){
  const examples=lines.length?`可以参考这种风格（不要照抄）：${lines.slice(0,5).join(' / ')}。`:'';
  const avoid=recent.length?`不要和这些刚发过的重复：${recent.join(' / ')}。`:'';
  return `主播正在「${scene.name}」，你在直播间给主播应援打call。请写一句新的应援弹幕，不超过${limit}个字，热情、口语化，不要@任何人。${examples}${avoid}`;
}
function liveScenes(value){
  const list=value===undefined?DEFAULT_SCENES:value;
  if(!Array.isArray(list)||list.length>MAX_SCENES)throw new Error(`直播场景最多${MAX_SCENES}个`);
  const scenes=list.map((s,i)=>{
    if(!s||typeof s!=='object')throw new Error('直播场景无效');
    const id=String(s.id||'');if(!/^[a-z0-9-]{1,40}$/.test(id))throw new Error('直播场景编号无效');
    const name=str(s.name,'',12,`第${i+1}个场景的名字`,{required:true});
    const lines=str(s.lines,'',600,`「${name}」的应援话术`);
    const parts=cueLines(lines);
    if(parts.length>10||parts.some(line=>Array.from(line).length>60))throw new Error(`「${name}」的应援话术最多10行，每行最多60个字`);
    return {id,name,lines,use_ai:bool(s.use_ai,false),interval_seconds:num(s.interval_seconds,40,10,600,`「${name}」的发送间隔`),emoticons:emoticonPool(s.emoticons)};
  });
  if(new Set(scenes.map(s=>s.id)).size!==scenes.length)throw new Error('直播场景编号重复');
  return scenes;
}
// 每次发言后按情景配一个表情：每个情景是一组表情，发言时从中挑一个；情景没配就依次用后备情景，最后用「通用」。
const EMOTICON_SLOTS=['default','welcome','gift','gift_big','guard','follow','query_profit','query_loss','query_empty','ai','cue'];
const EMOTICON_FALLBACK={gift_big:['gift'],guard:['gift_big','gift']};
const KIND_SCENE={pk:'default',visit:'welcome',welcome:'welcome',gift:'gift',guard:'guard',follow:'follow',query:'query_profit',ai:'ai',ai_answer:'ai',manual:'default',cue:'cue',scene:'default'};
const MAX_POOL=12;
function emoticonPool(value){
  if(value===null||value===undefined||value==='')return [];
  const list=(Array.isArray(value)?value:[value]).map(emoticonOf).filter(Boolean);
  if(list.length>MAX_POOL)throw new Error(`每个情景最多${MAX_POOL}个表情`);
  return list.filter((e,i)=>list.findIndex(other=>other.unique===e.unique)===i);
}
const bareName=name=>String(name||'').replace(/[[\]【】\s]/g,'');
const EMOTICON_TAG=/[【[]\s*表情\s*[:：]\s*([^】\]]{1,40})[】\]]/;
function emoticonOf(value){
  if(value===null||value===undefined||value==='')return null;
  if(typeof value!=='object'||Array.isArray(value)||typeof value.unique!=='string'||!/^[\w-]{1,100}$/.test(value.unique))throw new Error('表情无效');
  let url='';
  try{const parsed=new URL(String(value.url||''));if(parsed.protocol==='https:'&&(parsed.hostname==='hdslb.com'||parsed.hostname.endsWith('.hdslb.com')))url=parsed.href;}catch{}
  return {unique:value.unique,name:String(value.name||'表情').slice(0,40),url};
}
const MAX_OUTBOX=20,MAX_LOG=100,MAX_CHUNKS=4;
// AI 出错、弹幕发送失败都再试 3 次，还不行才放弃（AI 改用写好的话术）。
const RETRIES=3,SEND_RETRY_MS=3000;
// 这些 AI 错误重试也没用（Key 不对、没余额、没权限、模型不存在、没填 Key），直接放弃。
const aiRetryable=error=>![401,402,403,404].includes(error?.status)&&!/请先填写|不支持网络请求/.test(error?.message||'');

function str(value,fallback,max,label,{required=false}={}){
  if(value===undefined)return fallback;
  if(typeof value!=='string')throw new Error(`${label}格式无效`);
  const text=value.trim();
  if(required&&!text)throw new Error(`请填写${label}`);
  if(Array.from(text).length>max)throw new Error(`${label}最多${max}个字`);
  return text;
}
function num(value,fallback,min,max,label,integer=false){
  if(value===undefined)return fallback;
  if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max||integer&&!Number.isInteger(value))throw new Error(`${label}需要${min}～${max}${integer?'的整数':''}`);
  return value;
}
const bool=(value,fallback)=>typeof value==='boolean'?value:fallback;
const MAX_ENTRANCE=50;
function entranceVolume(value){
  if(value===undefined||value===null)return 100;
  if(!Number.isInteger(value)||value<0||value>100)throw new Error('进场视频音量要 0～100 的整数');
  return value;
}
function entranceConfig(e,base){
  const list=e.list===undefined?base.list:e.list;
  if(!Array.isArray(list)||list.length>MAX_ENTRANCE)throw new Error(`专属进场视频最多设 ${MAX_ENTRANCE} 个人`);
  const seen=new Set();
  // 每个视频单独的音量（0～100，默认 100）；muted 是「一键全部静音」，各自的音量留着，取消静音就恢复。
  return {enabled:bool(e.enabled,base.enabled),cooldown_minutes:num(e.cooldown_minutes,base.cooldown_minutes,0,1440,'同一个人多久内不重复播'),muted:bool(e.muted,base.muted??false),list:list.map(item=>{
    if(!item||typeof item!=='object')throw new Error('专属进场视频设置无效');
    const text=String(item.uid??'').trim(),uid=/^\d{1,16}$/.test(text)?Number(text):0;
    if(!Number.isSafeInteger(uid)||uid<=0)throw new Error(`进场视频的 UID 要填数字（B站个人空间网址里的那串数字），「${text.slice(0,20)}」不对`);
    if(seen.has(uid))throw new Error(`UID ${uid} 重复了`);seen.add(uid);
    if(!item.media)throw new Error(`UID ${uid} 还没选视频`);
    return {uid,note:str(item.note,'',30,'备注'),media:normalizeMedia(item.media),volume:entranceVolume(item.volume)};
  })};
}
function normalizeConfig(input={},base=DEFAULTS){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('机器人设置无效');
  const part=key=>{const value=input[key]??{};if(typeof value!=='object'||Array.isArray(value))throw new Error('机器人设置无效');return value;};
  const w=part('welcome'),g=part('gift'),f=part('follow'),b=part('blindbox'),a=part('ai'),q=part('cue'),qb=base.cue||DEFAULTS.cue,sc=part('scene_command'),scb=base.scene_command||DEFAULTS.scene_command;
  const config={
    enabled:bool(input.enabled,base.enabled),
    names:str(input.names,base.names,100,'机器人昵称'),
    max_length:num(input.max_length,base.max_length,10,100,'单条弹幕字数',true),
    interval_seconds:num(input.interval_seconds,base.interval_seconds,1,30,'发言间隔'),
    welcome:{enabled:bool(w.enabled,base.welcome.enabled),template:str(w.template,base.welcome.template,60,'欢迎语',{required:true}),merge_seconds:num(w.merge_seconds,base.welcome.merge_seconds,0,60,'欢迎合并时间'),user_cooldown_minutes:num(w.user_cooldown_minutes,base.welcome.user_cooldown_minutes,0,1440,'同一观众欢迎间隔'),back_days:num(w.back_days,base.welcome.back_days??DEFAULTS.welcome.back_days,0,365,'多久没来算好久不见'),back_template:str(w.back_template,base.welcome.back_template??DEFAULTS.welcome.back_template,60,'好久不见欢迎语',{required:true})},
    gift:{enabled:bool(g.enabled,base.gift.enabled),ai_all:bool(g.ai_all,base.gift.ai_all??false),template:str(g.template,base.gift.template,60,'谢礼物话术',{required:true}),blind_template:str(g.blind_template===OLD_BLIND_TEMPLATE?undefined:g.blind_template,base.gift.blind_template===OLD_BLIND_TEMPLATE?DEFAULTS.gift.blind_template:base.gift.blind_template,80,'盲盒感谢话术',{required:true}),guard_template:str(g.guard_template,base.gift.guard_template,60,'大航海感谢话术',{required:true}),merge_seconds:num(g.merge_seconds,base.gift.merge_seconds,0,30,'礼物合并时间'),min_value:num(g.min_value,base.gift.min_value,0,100000,'感谢的最低价值'),big_value:num(g.big_value,base.gift.big_value??DEFAULTS.gift.big_value,0,100000,'大礼物价值')},
    follow:{enabled:bool(f.enabled,base.follow.enabled),template:str(f.template,base.follow.template,60,'关注感谢话术',{required:true})},
    blindbox:{enabled:bool(b.enabled,base.blindbox.enabled),keyword:str(b.keyword,base.blindbox.keyword,20,'盲盒查询口令',{required:true}),require_mention:bool(b.require_mention,base.blindbox.require_mention),template:str(b.template,base.blindbox.template,120,'盲盒查询回复',{required:true}),empty_template:str(b.empty_template,base.blindbox.empty_template,60,'无记录回复',{required:true}),today_keyword:str(b.today_keyword,base.blindbox.today_keyword??DEFAULTS.blindbox.today_keyword,20,'今日盲盒口令',{required:true}),today_template:str(b.today_template,base.blindbox.today_template??DEFAULTS.blindbox.today_template,120,'今日盲盒总结',{required:true}),today_box_template:str(b.today_box_template,base.blindbox.today_box_template??DEFAULTS.blindbox.today_box_template,80,'每种盲盒一条',{required:true}),today_empty:str(b.today_empty,base.blindbox.today_empty??DEFAULTS.blindbox.today_empty,60,'今天没人开盲盒时',{required:true})},
    ai:{enabled:bool(a.enabled,base.ai.enabled),provider:a.provider??base.ai.provider??'deepseek',base_url:baseUrlOf(a.base_url??base.ai.base_url),model:str(a.model,base.ai.model,100,'模型名称',{required:true}),persona:str(a.persona,base.ai.persona,2000,'人设',{required:true}),max_chars:num(a.max_chars,base.ai.max_chars,10,200,'回复字数',true),user_cooldown_seconds:num(a.user_cooldown_seconds,base.ai.user_cooldown_seconds,0,600,'每人提问间隔')}
  };
  if(!/^[\w.:/@+-]+$/.test(config.ai.model))throw new Error('模型名称只能包含字母、数字和 . _ - : / @ +');
  if(!Object.hasOwn(AI_PROVIDERS,config.ai.provider))throw new Error('AI 服务商无效');
  if(config.ai.provider==='custom'&&!config.ai.base_url)throw new Error('自定义服务商需要填写服务地址');
  const aa=part('ai_answer'),aab=base.ai_answer||DEFAULTS.ai_answer,match=aa.match??aab.match??'contains';
  if(!['contains','exact'].includes(match))throw new Error('AI 应答的匹配方式无效');
  config.ai_answer={enabled:bool(aa.enabled,aab.enabled),words:str(aa.words,aab.words,500,'AI 应答关键词'),match,user_cooldown_seconds:num(aa.user_cooldown_seconds,aab.user_cooldown_seconds,0,600,'AI 应答每人间隔')};
  if(answerWords(config.ai_answer.words).some(word=>Array.from(word).length>30))throw new Error('AI 应答的关键词每个最多 30 个字');
  if(config.ai_answer.enabled&&!answerWords(config.ai_answer.words).length)throw new Error('AI 应答还没填关键词（每行一个）');
  config.cue={enabled:bool(q.enabled,qb.enabled),interval_minutes:num(q.interval_minutes,qb.interval_minutes,0.5,120,'点名间隔'),silent_minutes:num(q.silent_minutes,qb.silent_minutes,1,240,'没说话多久'),active_minutes:num(q.active_minutes,qb.active_minutes,5,600,'进场多久内'),user_cooldown_minutes:num(q.user_cooldown_minutes,qb.user_cooldown_minutes,0,1440,'同一观众点名间隔'),use_ai:bool(q.use_ai,qb.use_ai),templates:str(q.templates,qb.templates,600,'点名话术',{required:true}),random_templates:str(q.random_templates,qb.random_templates??DEFAULTS.cue.random_templates,600,'随机点名话术',{required:true})};
  for(const [key,label] of [['templates','点名话术'],['random_templates','随机点名话术']]){
    const lines=cueLines(config.cue[key]);
    if(!lines.length||lines.length>10||lines.some(line=>Array.from(line).length>60))throw new Error(`${label}需要1～10行，每行最多60个字`);
  }
  if(config.cue.active_minutes<=config.cue.silent_minutes)throw new Error('“进场多久内”要大于“没说话多久”');
  const emoticons={...(input.emoticons??base.emoticons??{})};
  if(typeof emoticons!=='object'||Array.isArray(emoticons))throw new Error('表情设置无效');
  // 旧版只有一个「盲盒查询」表情：赚、亏、无记录都沿用它。
  if(emoticons.query!==undefined)for(const slot of ['query_profit','query_loss','query_empty'])emoticons[slot]??=emoticons.query;
  config.emoticons=Object.fromEntries(EMOTICON_SLOTS.map(slot=>[slot,emoticonPool(emoticons[slot])]));
  config.live_scenes=liveScenes(input.live_scenes??base.live_scenes);
  config.entrance=entranceConfig(part('entrance'),base.entrance||DEFAULTS.entrance);
  // 旧版只有一句「礼物」话术：改过的话放进最低一档。
  const oldTemplate=g.tiers===undefined&&typeof g.template==='string'&&g.template.trim()&&g.template!==DEFAULTS.gift.template?g.template:'';
  config.gift.tiers=giftTiers(g.tiers??(oldTemplate?[{...DEFAULT_GIFT_TIERS[0],lines:oldTemplate},...DEFAULT_GIFT_TIERS.slice(1)]:base.gift.tiers??DEFAULT_GIFT_TIERS));
  const who=sc.who??scb.who;if(!['admin','all'].includes(who))throw new Error('谁能开启场景的设置无效');
  config.scene_command={enabled:bool(sc.enabled,scb.enabled),who,users:str(sc.users,scb.users,500,'可以开启场景的观众')};
  const pk=part('pk'),pkb=base.pk||DEFAULTS.pk,pkFields=pk.fields??pkb.fields;
  // 3.3.5 / 3.3.6 的默认话术只说 PK，没改过的换成连麦的说法。
  for(const [key,old] of [['template','本场PK对手：{name}，{info}'],['idle_template','现在没在PK哦~']]){if(pk[key]===old)pk[key]=DEFAULTS.pk[key];if(pkb[key]===old)pkb[key]=DEFAULTS.pk[key];}
  if(!Array.isArray(pkFields))throw new Error('PK 查对手要查的数据无效');
  config.pk={enabled:bool(pk.enabled,pkb.enabled),fields:PK_FIELD_IDS.filter(id=>pkFields.includes(id)),template:str(pk.template,pkb.template,80,'PK 对手话术',{required:true}),ask:bool(pk.ask,pkb.ask??false),keyword:str(pk.keyword,pkb.keyword??DEFAULTS.pk.keyword,20,'查对手口令',{required:true}),idle_template:str(pk.idle_template,pkb.idle_template??DEFAULTS.pk.idle_template,40,'没在 PK 时的回复',{required:true}),visit:bool(pk.visit,pkb.visit??DEFAULTS.pk.visit),visit_template:str(pk.visit_template,pkb.visit_template??DEFAULTS.pk.visit_template,60,'串门欢迎语',{required:true})};
  if(!config.pk.fields.length)throw new Error('PK 查对手至少勾一项要查的数据');
  config.switches=SWITCHES_VERSION;
  return config;
}
const cueLines=text=>String(text||'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
// AI 应答关键词：每行一个，去掉空行和重复的。
const answerWords=text=>[...new Set(cueLines(text))];
// 弹幕算不算说到了关键词：英文字母不分大小写；exact 时整条弹幕（去掉首尾空格）要和关键词一模一样。
function answerMatch(text,config){
  const said=String(text||'').trim().toLowerCase();
  if(!said)return false;
  return answerWords(config.words).some(word=>{const w=word.toLowerCase();return config.match==='exact'?said===w:said.includes(w);});
}
const fill=(template,vars)=>template.replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(vars,key)?String(vars[key]):all);
const userKey=event=>{const uid=String(event.uid??'');return uid&&uid!=='0'?'uid:'+uid:'name:'+String(event.user||'').trim();};
const yuan=milli=>{const value=Math.round(milli/10)/100;return Number.isInteger(value)?String(value):value.toFixed(2).replace(/0$/,'');};
const profit=milli=>milli>0?`赚了${yuan(milli)}元`:milli<0?`亏了${yuan(-milli)}元`:'不赚不亏';
const dayOf=time=>{const d=new Date(time);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
// 按字数切成多条弹幕，尽量在标点处断开。
function splitText(input,max){
  const chars=Array.from(String(input).replace(/\s+/g,' ').trim()),chunks=[];
  while(chars.length){
    if(chars.length<=max){chunks.push(chars.splice(0).join(''));break;}
    let cut=max;
    for(let i=max;i>max-8&&i>0;i--)if(/[，。！？、,.!?；;~ ]/.test(chars[i-1])){cut=i;break;}
    chunks.push(chars.splice(0,cut).join('').trim());
  }
  return chunks.filter(Boolean);
}
// 礼物流水的字段没有公开文档：把一条流水里所有字符串/数字字段（含嵌套和 JSON 字符串）摊平后再找盲盒信息。
function streamFields(value,depth=0,prefix='',out=[]){
  if(depth>3||!value||typeof value!=='object')return out;
  for(const [key,item] of Object.entries(value)){
    const name=prefix?`${prefix}.${key}`:key;
    if(typeof item==='string'){
      if(/^\s*[{[]/.test(item)){try{streamFields(JSON.parse(item),depth+1,name,out);continue;}catch{}}
      out.push({key:name,value:item.trim()});
    }else if(typeof item==='number')out.push({key:name,value:item});
    else if(item&&typeof item==='object')streamFields(item,depth+1,name,out);
  }
  return out;
}
// 返回 {box,gift,count}：盲盒开出的礼物；{boxOnly:true}：流水只记了盲盒本身；null：不是盲盒。
function parseStreamItem(item,catalog){
  if(!item||typeof item!=='object')return null;
  const giftName=String(item.gift_name||'').trim(),count=Number.isSafeInteger(Number(item.gift_num))&&Number(item.gift_num)>0?Number(item.gift_num):1;
  const fields=streamFields(item).filter(f=>!['gift_name','uname'].includes(f.key));
  if(catalog.boxNames.has(giftName)){
    const result=fields.find(f=>typeof f.value==='string'&&f.value!==giftName&&catalog.priceByName.has(f.value)&&!catalog.boxNames.has(f.value));
    return result?{box:giftName,gift:result.value,count}:{boxOnly:true};
  }
  let box=fields.find(f=>typeof f.value==='string'&&catalog.boxNames.has(f.value))?.value;
  if(!box){const idField=fields.find(f=>typeof f.value==='number'&&/blind|original|box/i.test(f.key)&&catalog.boxIds.has(f.value));if(idField)box=catalog.boxIds.get(idField.value);}
  return box&&giftName?{box,gift:giftName,count}:null;
}
// 流水时间是北京时间字符串（"2026-11-10 20:01:02"），也兼容秒/毫秒时间戳。
function streamTime(value){
  if(typeof value==='number'&&Number.isFinite(value))return value<1e12?value*1000:value;
  const text=String(value||'').trim();
  if(/^\d{9,13}$/.test(text))return streamTime(Number(text));
  const m=text.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  return m?Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]-8,+m[5],+(m[6]||0)):NaN;
}
function cleanReply(text,max){
  let reply=String(text||'').replace(/<think>[\s\S]*?<\/think>/g,'').replace(/[*#`>_~]+/g,'').replace(/\s+/g,' ').trim();
  reply=reply.replace(/^(萝卜酱|助手|机器人|回复)[:：]\s*/,'');
  const chars=Array.from(reply);
  if(chars.length<=max)return reply;
  // 超长时尽量在标点处截断（至少留一半），不把一句话从中间切开；句末的逗号顿号去掉。
  const cut=chars.slice(0,max);
  for(let i=cut.length;i>=Math.ceil(max/2);i--){
    if(/[。！？!?~～，,；;、 ]/.test(cut[i-1]))return cut.slice(0,i).join('').replace(/[，,；;、\s]+$/,'');
  }
  return cut.join('');
}

class LiveRobot extends EventEmitter{
  constructor(dir,{services,keyStore={get:()=>'',set:async()=>{}},fetchImpl=globalThis.fetch,now=Date.now,diagnostics,sleep=ms=>new Promise(resolve=>this.timer(resolve,ms)),random=Math.random,pkGuestMs=60000,pkPollMs=30000,aiRetryMs=1500,allows=()=>true}={}){
    super();this.sleep=sleep;this.allows=allows;this.random=random;this.aiRetryMs=aiRetryMs;
    this.file=path.join(dir,'robot.json');this.blindFile=path.join(dir,'robot-blindbox.json');this.visitsFile=path.join(dir,'robot-visitors.json');
    this.services=services;this.keyStore=keyStore;this.fetch=fetchImpl;this.now=now;this.diagnostics=diagnostics;
    this.outbox=[];this.log=[];this.welcomed=new Map();this.welcomeNames=[];this.welcomeBack=[];this.giftPending=new Map();this.cooldowns=new Map();this.memory=new Map();this.seen=new Map();this.recentSent=new Map();
    this.pkGuestMs=pkGuestMs;this.pkPollMs=pkPollMs;this.pkPartners=new Map();this.pkGreeted=new Set();this.pkVisitNames=[];this.pkAnnounced=new Set();this.pkMissing=new Map();this.pkCache=new Map();
    this.aiBusy=0;this.lastSent=0;this.saving=Promise.resolve();this.viewers=new Map();
  }
  async init(){
    const saved=await readJson(this.file,null);
    try{this.config=normalizeConfig(featuresOff(saved)||{});}catch{this.config=normalizeConfig({});}
    const visits=await readJson(this.visitsFile,null);
    this.visits=visits?.version===1&&visits.platforms&&typeof visits.platforms==='object'?visits:{version:1,platforms:{}};
    const blind=await readJson(this.blindFile,null);
    this.blind=blind?.version===1&&blind.platforms&&typeof blind.platforms==='object'?blind:{version:1,platforms:{}};
    for(const key of ['imported','imported_meta','live_since','csv_imported','daily'])if(!this.blind[key]||typeof this.blind[key]!=='object')this.blind[key]={};
    // 旧存档没有“实时记账起点”：取已记录里最早的一条。
    for(const [platform,records] of Object.entries(this.blind.platforms)){
      if(this.blind.live_since[platform])continue;
      const times=Object.values(records).flatMap(r=>(r.recent||[]).map(x=>x.time)).filter(Number.isFinite);
      if(times.length)this.blind.live_since[platform]=Math.min(...times);
    }
    this.importState=null;
    // 每 20 秒看一次要不要点名；真正的间隔由「点名间隔」决定。
    this.cueTimer=setInterval(async()=>{
      try{await this.cueTick();}catch(error){this.diagnostics?.log('warn','robot.cue_failed',{error});}
      // 随着时间推移会有新的人“没说话满 N 分钟”，名单变了就刷新页面。
      const count=`${this.cueCandidates().length}:${this.presentViewers().length}`;
      if(count!==this.cueWaiting){this.cueWaiting=count;this.publish();}
    },20000);this.cueTimer.unref?.();
    // 直播间来了 PK 消息（开始、比分变化、结束）就看看要不要报对手。
    this.onPk=command=>this.pkMessage(command);this.services?.on?.('pk',this.onPk);
    // 刚连上直播间（或换了直播间）也查一次：连上时可能已经在 PK 了。
    // 断线重连不算断开连麦（已经报过的不再报）；换了直播间才从头算。
    this.onLive=()=>{
      const live=this.services?.state?.live,room=live?.status==='connected'?Number(live.roomId)||0:0;
      if(room===this.pkRoom)return;this.pkRoom=room;
      if(!room){clearTimeout(this.pkPollTimer);this.pkPollTimer=null;return;}
      if(this.pkLastRoom&&this.pkLastRoom!==room){this.pkAnnounced.clear();this.pkMissing.clear();this.pkStopGuests();}
      this.pkLastRoom=room;this.pkMessage('START');
    };
    this.services?.on?.('state',this.onLive);this.onLive();
    return this;
  }
  get platform(){return this.services?.platform||'bilibili';}
  // 机器人的名字：登录账号的昵称、「其他触发昵称」，还有直播间里看到的机器人自己的显示名（比如穿神秘人皮套时的名字）。
  names(){
    const account=this.services?.state?.account;
    // 抖音登录态拿不到昵称（只显示「抖音登录态已保存」），靠「其他触发昵称」和机器人自己发出去的评论认名字。
    return [...new Set([account?.loggedIn&&this.platform==='bilibili'?account.name:'',...this.config.names.split(/[\s,，、]+/),...(this.selfNames||[])].map(n=>String(n||'').trim()).filter(Boolean))];
  }
  // 机器人自己发的弹幕回到直播间时，记下它显示的名字和是不是神秘人；换平台时清掉。
  learnSelf(event){
    if(event.type!=='chat')return;
    // 只认确定是自己的：UID 对得上，或者是神秘人（神秘人没有 UID，靠刚发过的原话认）。观众照抄机器人的话不算。
    // 抖音：第一次看到机器人刚发的原话回到直播间，就记下发它的账号 UID（之后靠 UID 认自己和被 @）。
    if(this.platform==='douyin'&&!this.douyinSelf&&event.uid&&String(event.uid)!=='0')this.douyinSelf=String(event.uid);
    const self=this.selfId();
    if(!(self&&String(event.uid)===self)&&!event.mystery)return;
    if(event.mystery)this.selfMystery=true;
    const name=String(event.user||'').trim();
    if(!name||this.names().includes(name))return;
    this.selfNames=[...(this.selfNames||[]),name].slice(-5);
  }
  // 机器人账号的 UID（字符串，抖音 UID 超出安全整数）；不知道时为空。
  selfId(){
    if(this.platform==='douyin')return this.douyinSelf||'';
    const uid=Number(this.services?.selfUid)||0;return uid?String(uid):'';
  }
  // 单条弹幕最多几个字：抖音评论最多 50 字。
  chunkLimit(){return this.platform==='douyin'?Math.min(50,this.config.max_length):this.config.max_length;}
  // 机器人穿着神秘人（看到过自己的神秘人弹幕，或「其他触发昵称」里填了神秘人）。
  get mysteryMode(){return !!this.selfMystery||this.names().some(name=>name.startsWith('神秘人'));}
  snapshot(){
    const key=this.apiKey(),hint=value=>value?'••••'+value.slice(-4):'';
    // 各服务商只给页面看是否保存过 Key 和末四位，不回传 Key 本身。
    const providers=Object.entries(AI_PROVIDERS).map(([id,p])=>({id,name:p.name,free:p.free,noKey:!!p.noKey,optionalKey:!!p.optionalKey,editableBase:!!p.editableBase,base:p.base,keyUrl:p.keyUrl,models:p.models,free_models:p.models.filter(id=>p.isFree(id)),keyHint:p.noKey?'':hint(this.apiKey(id))}));
    return {pk_fields:PK_FIELDS,pk_guests:this.pkPartners.size?{rivals:[...this.pkPartners.values()].map(x=>x.name),count:[...this.pkPartners.values()].reduce((n,x)=>n+x.guests.size,0),greeted:this.pkGreeted.size}:null,config:structuredClone(this.config),hasKey:!!key,keyHint:hint(key),aiReady:this.aiReady(),providers,platform:this.platform,canSend:this.platform==='bilibili'||!!this.services?.canSendDouyin,names:this.names(),outbox:this.outbox.length,log:this.log.slice(0,60),blindbox:this.blindList(),import:this.importState,imported:this.blind.imported_meta[this.platform]||null,blind_csv:this.blind.csv_imported[this.platform]||null,live_since:this.blind.live_since[this.platform]||null,cue:this.cueSummary(),active_scene:this.activeScene?{id:this.activeScene.id,started_at:this.activeScene.started_at,sent:this.activeScene.sent}:null,likes_today:this.likesToday(),recent_members:this.recentMembers||[],can_entrance:this.listenerCount('entrance')>0,live:{status:this.services?.state?.live?.status||'disconnected',title:this.services?.state?.live?.title||'',room_id:this.services?.state?.live?.roomId||null}};
  }
  cueSummary(){
    const waiting=this.cueCandidates();
    return {waiting:waiting.slice(0,20).map(v=>({name:v.name,entered_at:v.entered_at})),waiting_count:waiting.length,present_count:this.presentViewers().length,tracked:this.viewers.size,last_at:this.lastCueAt||null};
  }
  // 一位观众的盲盒账 = 实时记录 + 补录的历史（补录只取实时记账开始之前的流水，两者不重叠）。
  blindRecord(key,platform=this.platform){
    const live=this.blind.platforms[platform]?.[key],old=this.blind.imported[platform]?.[key];
    if(!live&&!old)return null;
    if(!old)return live;if(!live)return old;
    const days={...old.days};
    for(const [day,d] of Object.entries(live.days||{})){const o=days[day]||{count:0,cost:0,value:0};days[day]={count:o.count+d.count,cost:o.cost+d.cost,value:o.value+d.value};}
    return {name:live.name||old.name,count:live.count+old.count,cost:live.cost+old.cost,value:live.value+old.value,days,updated_at:Math.max(live.updated_at||0,old.updated_at||0),recent:[...(live.recent||[]),...(old.recent||[])].sort((a,b)=>b.time-a.time).slice(0,20)};
  }
  blindList(){
    if(this.blindCache?.platform===this.platform&&this.blindCache.version===this.blindVersion)return this.blindCache.list;
    const today=dayOf(this.now()),keys=new Set([...Object.keys(this.blind.platforms[this.platform]||{}),...Object.keys(this.blind.imported[this.platform]||{})]);
    const list=[...keys].map(id=>{const r=this.blindRecord(id);return {id,name:r.name,count:r.count,cost:r.cost,value:r.value,today:r.days?.[today]||null,updated_at:r.updated_at,recent:(r.recent||[]).slice(0,5)};}).sort((a,b)=>b.updated_at-a.updated_at).slice(0,200);
    this.blindCache={platform:this.platform,version:this.blindVersion,list};
    return list;
  }
  publish(){this.emit('state',this.snapshot());}
  // —— 给直播间点赞（用登录的B站账号）——
  likesToday(){return this.likes?.day===dayOf(this.now())?this.likes.count:0;}
  async like(count){
    const clicks=num(count,10,1,1000,'点赞次数');
    if(!Number.isInteger(clicks))throw new Error('点赞次数要是整数');
    if(this.liking)throw new Error('上一次点赞还没完成');
    this.liking=true;
    try{
      await this.services.likeRoom(clicks);
      const day=dayOf(this.now());
      this.likes=this.likes?.day===day?{day,count:this.likes.count+clicks}:{day,count:clicks};
      this.addLog({kind:'like',text:`给直播间点赞 ×${clicks}`,status:'sent'});
      return {liked:clicks,likes_today:this.likes.count};
    }catch(error){
      this.addLog({kind:'like',text:`给直播间点赞 ×${clicks}`,status:'failed',error:error.message});
      throw error;
    }finally{this.liking=false;this.publish();}
  }
  addLog(entry){
    const item={id:randomUUID(),time:this.now(),status:'queued',...entry};
    this.log.unshift(item);this.log.length=Math.min(this.log.length,MAX_LOG);
    return item;
  }
  // —— 收到直播事件 ——
  receive(event){
    if(!event||typeof event!=='object'||!this.allows('robot'))return;
    try{
      if(event.type==='gift')this.handleGift(event);
      if(this.isSelf(event)){this.learnSelf(event);if(event.type==='chat'&&this.config.enabled)this.selfBlindQuery(event);return;}
      this.trackViewer(event);
      const last=this.visit(event);
      if(event.type==='member')this.handleEntrance(event);
      if(!this.config.enabled)return;
      if(event.type==='chat'){this.pkVisit(event);this.handleChat(event);}
      // 对面来串门的观众说「来串门啦」，就不再走普通欢迎。
      else if(event.type==='member'){if(!this.pkVisit(event))this.handleMember(event,last);}
      else if(event.type==='social'&&(event.follow||event.text==='关注了主播'))this.handleFollow(event);
    }catch(error){this.diagnostics?.log('warn','robot.receive_failed',{error});}
  }
  // —— 点名：记下谁进了直播间、谁说过话或送过礼，找出进场后一直没说话的人 ——
  trackViewer(event){
    if(!['member','chat','gift','like','social'].includes(event.type)||!event.user)return;
    const key=userKey(event);if(key==='name:')return;
    const now=this.now(),active=this.config.cue.active_minutes*60000;
    let v=this.viewers.get(key);
    if(!v){v={name:'',uid:0,entered_at:0,spoke_at:0,cued_at:0,last_seen:0};}
    this.viewers.delete(key);this.viewers.set(key,v);
    if(this.viewers.size>5000)this.viewers.delete(this.viewers.keys().next().value);
    v.name=String(event.user).slice(0,100);v.uid=Number(event.uid)||0;
    // 隔了很久再进来算重新进场。
    if(event.type==='member'&&(!v.entered_at||now-v.last_seen>active))v.entered_at=now;
    // 发言或送礼才算“说过话”；点赞、关注只说明人还在。
    if(event.type==='chat'||event.type==='gift')v.spoke_at=now;
    v.last_seen=now;
  }
  cueCandidates(){
    const c=this.config.cue,now=this.now(),list=[];
    for(const [key,v] of this.viewers){
      if(!v.entered_at||v.spoke_at>=v.entered_at)continue;
      if(now-v.entered_at<c.silent_minutes*60000||now-v.last_seen>c.active_minutes*60000)continue;
      if(v.cued_at&&now-v.cued_at<c.user_cooldown_minutes*60000)continue;
      list.push({key,...v});
    }
    // 最近还出现过（进场或重新进场）的更可能还在直播间。
    return list.sort((a,b)=>b.last_seen-a.last_seen||b.entered_at-a.entered_at);
  }
  async cueTick(force=false){
    const c=this.config.cue,now=this.now();
    if(!this.config.enabled||!c.enabled||this.cueBusy)return null;
    if(!force&&now-(this.lastCueAt||0)<c.interval_minutes*60000)return null;
    if(this.services?.state?.live?.status!=='connected')return null;
    // 排队的消息多时先不点名，免得刷屏。
    if(this.outbox.length>=3)return null;
    const target=this.cueCandidates()[0];
    if(!target)return null;
    this.lastCueAt=now;this.viewers.get(target.key).cued_at=now;this.cueBusy=true;
    try{
      const text=await this.cueText(target,false);
      if(!this.config.enabled||!c.enabled)return null;
      this.enqueue('cue',text,{to:{user:target.name,uid:target.uid}});
      return target.name;
    }finally{this.cueBusy=false;}
  }
  // 点名说的话：开了 AI 就按人设搭话，否则（或 AI 出错）从话术里随机挑一句。
  async cueText(target,random){
    const c=this.config.cue,name=target.name.slice(0,40);
    if(c.use_ai&&this.config.ai.enabled&&this.aiReady()){
      const instruction=random?`你在直播间随机点名，点到了观众「${name}」。请你热情地跟他互动一下，可以问个轻松的问题，或者邀请他跟主播打个招呼。`:`观众「${name}」进直播间好一会儿了，一直没说话。请你主动跟他搭话，找个轻松的话题邀请他发弹幕聊天。`;
      try{return (await this.ask(target.name,'',target.key,{instruction})).reply;}
      catch(error){this.diagnostics?.log('warn','robot.cue_ai_failed',{error});}
    }
    const lines=cueLines(random?c.random_templates:c.templates);
    return fill(lines[Math.min(lines.length-1,Math.floor(this.random()*lines.length))],{user:target.name});
  }
  // —— 直播场景 ——
  startScene(id,announce){
    const scene=this.config.live_scenes.find(s=>s.id===id);
    if(!scene)throw new Error('找不到这个直播场景，请先保存场景');
    if(scene.use_ai&&!this.aiReady())throw new Error(`「${scene.name}」开了 AI 现编，请先在「AI 聊天」里填好 ${this.provider().name} 的 API Key`);
    if(!scene.use_ai&&!cueLines(scene.lines).length&&!scene.emoticons.length&&!this.config.emoticons.default.length)throw new Error(`「${scene.name}」还没有应援话术，也没有配表情`);
    if(this.services?.state?.live?.status!=='connected')throw new Error('直播间未连接');
    this.stopScene(false);
    this.activeScene={id,started_at:this.now(),sent:0,lastLine:'',lastEmoticon:'',recent:[]};
    announce?.();
    this.sceneTick();
  }
  stopScene(publish=true){
    clearTimeout(this.sceneTimer);this.sceneTimer=null;
    if(!this.activeScene)return;
    this.activeScene=null;if(publish)this.publish();
  }
  // 发一条应援：开了 AI 现编就让模型按场景现写一句（并从场景表情里按语气挑一个），
  // 否则（或 AI 出错）随机一句写好的话术（不连着重复）+ 这个场景的表情；场景没配表情就用「通用」。
  async sceneTick(){
    this.sceneTimer=null;
    const active=this.activeScene,scene=active&&this.config.live_scenes.find(s=>s.id===active.id);
    if(!scene){this.stopScene();return;}
    if(this.services?.state?.live?.status==='connected'&&this.outbox.length<3){
      const lines=cueLines(scene.lines),choose=(list,last)=>{const pool=list.length>1?list.filter(x=>x!==last):list;return pool[Math.min(pool.length-1,Math.floor(this.random()*pool.length))];};
      const pickEmo=()=>scene.emoticons.length?scene.emoticons.find(e=>e.unique===choose(scene.emoticons.map(x=>x.unique),active.lastEmoticon)):this.pickEmoticon('default');
      let line='',emo;
      if(scene.use_ai&&this.aiReady()){
        try{
          const limit=this.aiLimit(SCENE_AI_CHARS),result=await this.ask('','','',{instruction:sceneInstruction(scene,lines,active.recent,limit),emoticons:scene.emoticons.length?scene.emoticons:undefined,maxChars:limit});
          line=result.reply;emo=result.emoticon;
        }catch(error){this.diagnostics?.log('warn','robot.scene_ai_failed',{error});}
        // 等 AI 期间场景被停掉或换了，就不发了。
        if(this.activeScene!==active)return;
      }
      if(!line&&lines.length)line=choose(lines,active.lastLine);
      if(emo===undefined||emo&&scene.emoticons.length&&!scene.emoticons.some(e=>e.unique===emo.unique))emo=pickEmo();
      if(line||emo){
        active.lastLine=line;active.lastEmoticon=emo?.unique||'';active.sent++;
        if(line)active.recent=[...active.recent,line].slice(-6);
        this.enqueue('scene',line,{emoticon:emo||null});
      }
    }
    if(this.activeScene===active)this.sceneTimer=this.timer(()=>this.sceneTick(),scene.interval_seconds*1000);
  }
  // 让 AI 按场景写几句应援话术，给主播挑着填进「应援话术」。
  async sceneLines(name,count=5){
    const sceneName=str(name,'',12,'场景名字',{required:true});
    return this.aiLines(`主播正在「${sceneName}」。请写${count}句不同的应援弹幕，每句不超过${Math.min(SCENE_AI_CHARS,this.config.max_length)}个字，口语化、热情，不要编号、不要引号、不要表情符号，每句单独一行，只输出这${count}行。`,Math.min(SCENE_AI_CHARS,this.config.max_length),count);
  }
  // 按人设让 AI 一次写几句话术（每行一句），去掉编号、引号和重复。
  async aiLines(prompt,maxChars,count){
    const data=await this.aiRequest('/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:this.config.ai.model,messages:[
      {role:'system',content:`${this.config.ai.persona}\n\n你在${this.platform==='douyin'?'抖音':'B站'}直播间里帮主播写弹幕话术。`},
      {role:'user',content:prompt}
    ],max_tokens:/reason|r1|think|z1/i.test(this.config.ai.model)?2000:500,temperature:1,stream:false})});
    const raw=String(data?.choices?.[0]?.message?.content||'').replace(/<think>[\s\S]*?<\/think>/g,'');
    const lines=[...new Set(raw.split(/\r?\n/).map(line=>cleanReply(line.replace(/^\s*(\d+[.、)）]|[-*•])\s*/,'').replace(/^["“「]|["”」]$/g,''),maxChars)).filter(Boolean))].slice(0,count);
    if(!lines.length)throw new Error(`${this.provider().name} 没有返回内容`);
    return lines;
  }
  // 最近「进场多久内」出现过（进场、发言、送礼）的观众，视为还在直播间。
  presentViewers(){
    const now=this.now(),limit=this.config.cue.active_minutes*60000,list=[];
    for(const [key,v] of this.viewers)if(now-v.last_seen<=limit)list.push({key,...v});
    return list;
  }
  // 随机点名：房间里任意一位观众（说没说过话都可以），尽量不连着点同一个人。
  async cueRandom(){
    if(this.services?.state?.live?.status!=='connected')throw new Error('直播间未连接');
    if(this.cueBusy)throw new Error('正在点名，请稍等');
    const present=this.presentViewers();
    if(!present.length)throw new Error(`最近 ${this.config.cue.active_minutes} 分钟内还没有观众进场或发言`);
    const choices=present.length>1?present.filter(v=>v.key!==this.lastRandomKey):present;
    const target=choices[Math.min(choices.length-1,Math.floor(this.random()*choices.length))];
    this.lastRandomKey=target.key;this.lastCueAt=this.now();this.viewers.get(target.key).cued_at=this.now();this.cueBusy=true;
    try{this.enqueue('cue',await this.cueText(target,true),{to:{user:target.name,uid:target.uid}});}
    finally{this.cueBusy=false;}
    return target.name;
  }
  isSelf(event){
    const self=this.selfId();
    if(self&&String(event.uid)===self)return true;
    const sent=this.recentSent.get(String(event.text||'').trim());
    return event.type==='chat'&&!!sent&&this.now()-sent<60000;
  }
  // 用机器人自己的账号手打「查询盲盒记录」：不用 @ 自己，直接回这个账号的盲盒账（不回复、不 @ 自己）。
  // 机器人刚发出去的原话回到直播间不算（防止话术里带口令时自问自答）。
  selfBlindQuery(event){
    const b=this.config.blindbox,text=String(event.text||'').trim();
    if(!b.enabled||this.now()-(this.recentSent.get(text)??-Infinity)<60000)return;
    if(text.includes(b.today_keyword)){if(!this.cooling('today-blind',10))this.sendTodayBlind();return;}
    if(!text.includes(b.keyword))return;
    if(this.cooling('query:'+userKey(event),5))return;
    const answer=this.blindAnswer(event);this.enqueue('query',answer.text,{scene:answer.scene});
  }
  // 观众在叫机器人：@ 了机器人的名字，或点了「回复」机器人（回复里的 UID 就是机器人账号）。
  // 机器人穿着神秘人时，观众看到和 @ 的都是「神秘人…」，回复里也可能没有 UID：@ 神秘人且没带别人的 UID，也算叫机器人。
  mentioned(event){
    const text=String(event.text||''),mention=event.mention,self=this.selfId(),uid=mention?.uid&&String(mention.uid)!=='0'?String(mention.uid):'';
    if(self&&uid===self)return true;
    if(this.names().some(name=>mention?.name===name||text.includes('@'+name)||text.includes('＠'+name)))return true;
    if(this.mysteryMode&&mention&&!uid&&String(mention.name).startsWith('神秘人'))return true;
    if(mention&&(String(mention.name).startsWith('神秘人')||/[@＠]神秘人/.test(text)))this.diagnostics?.log('info','robot.mention_unmatched',{mention:{name:String(mention.name).slice(0,40),uid},selfUid:self,mystery:this.mysteryMode,names:this.names().length});
    return false;
  }
  cooling(key,seconds){
    const now=this.now(),last=this.cooldowns.get(key);
    if(last!==undefined&&now-last<seconds*1000)return true;
    this.cooldowns.set(key,now);
    if(this.cooldowns.size>5000)this.cooldowns.delete(this.cooldowns.keys().next().value);
    return false;
  }
  handleChat(event){
    const c=this.config,text=String(event.text||'').trim();
    if(event.superChat&&c.gift.enabled){const value=Math.max(0,Number(event.price)||0)*1000;this.giftThanks({user:event.user||'观众',gift:'醒目留言',count:1,value},this.giftScene(value));}
    const mentioned=this.mentioned(event),b=c.blindbox;
    // 「今日盲盒」只给主播和房管用（不用 @ 机器人）：先发总的，再按盲盒种类一种一条
    if(b.enabled&&text.includes(b.today_keyword)&&this.isManager(event)){
      if(!this.cooling('today-blind',10))this.sendTodayBlind();
      return;
    }
    if(b.enabled&&text.includes(b.keyword)&&(mentioned||!b.require_mention)){
      if(!this.cooling('query:'+userKey(event),5)){const answer=this.blindAnswer(event);this.enqueue('query',answer.text,{to:event,scene:answer.scene});}
      return;
    }
    const p=c.pk;
    // 口令查询只给主播和房管用，普通观众发了不理（也不挡住后面的 AI 聊天）。
    if(p.enabled&&p.ask&&this.platform==='bilibili'&&text.includes(p.keyword)&&this.isManager(event)){
      if(!this.cooling('pk:'+userKey(event),10))this.pkAnswer(event);
      return;
    }
    if(mentioned&&this.sceneCommand(event,text))return;
    if(mentioned&&c.ai.enabled){this.replyAi(event);return;}
    // AI 应答：不用 @，弹幕说到关键词就回（@ 了机器人又开着 AI 聊天时上面已经回过，不重复）。
    if(c.ai_answer.enabled&&answerMatch(mentioned?this.stripNames(text):text,c.ai_answer))this.replyAi(event,'ai_answer');
  }
  // @机器人「开启唱歌模式」「唱歌打call」「关闭打call」：开关直播场景。识别成指令就返回 true，不再交给 AI。
  sceneCommand(event,text){
    const sc=this.config.scene_command;
    if(!sc.enabled)return false;
    const body=this.names().reduce((t,name)=>t.split('@'+name).join(' ').split('＠'+name).join(' '),text);
    const stop=/(关闭|关掉|停止|停下|结束|别再?|不要再?|退出)/.test(body)&&/(模式|打\s*call|应援|场景)/i.test(body);
    const scene=[...this.config.live_scenes].sort((a,b)=>b.name.length-a.name.length).find(s=>body.includes(s.name));
    const start=!stop&&scene&&/(开启|开始|打开|切换|切到|进入|模式|打\s*call|应援)/i.test(body);
    if(!stop&&!start)return false;
    if(this.cooling('scene_cmd:'+userKey(event),5))return true;
    if(!this.canCommandScene(event)){
      if(!this.cooling('scene_cmd_denied:'+userKey(event),60))this.enqueue('manual',sc.who==='admin'?'只有主播和房管可以切换场景哦~':'你还不能切换场景哦~',{to:event});
      return true;
    }
    const active=this.activeScene&&this.config.live_scenes.find(s=>s.id===this.activeScene.id);
    if(stop){
      if(!active){this.enqueue('manual','现在没有在打call哦~',{to:event});return true;}
      this.stopScene();
      this.enqueue('manual',`好的，${active.name}模式结束啦~`,{to:event});
      return true;
    }
    if(active?.id===scene.id){this.enqueue('manual',`已经在${scene.name}模式啦，一起打call~`,{to:event});return true;}
    try{
      this.startScene(scene.id,()=>this.enqueue('manual',`收到！${scene.name}模式开启，一起打call~`,{to:event}));
      this.publish();
    }catch(error){this.enqueue('manual',`开启失败：${String(error.message||error).slice(0,40)}`,{to:event});}
    return true;
  }
  // 谁能用 @机器人 切换场景：主播、房管，或名单里的观众；设成「所有观众」就都可以。
  // 主播本人或房管。
  isManager(event){
    const anchor=Number(this.services?.state?.live?.anchorUid)||0;
    return !!event.admin||!!anchor&&Number(event.uid)===anchor;
  }
  canCommandScene(event){
    const sc=this.config.scene_command;
    if(sc.who==='all')return true;
    if(this.isManager(event))return true;
    const users=String(sc.users||'').split(/[\s,，、]+/).filter(Boolean);
    return users.includes(String(event.user||''))||!!event.uid&&users.includes(String(event.uid));
  }
  // —— 连麦查对手：连着直播间时每 30 秒看一次在跟谁连线（普通连麦、多人连线、PK 都算），PK 开始这类消息来了马上看 ——
  // 比分变化这类消息很多，15 秒内只看一次。
  pkMessage(command){
    const p=this.config.pk;
    if(!this.config.enabled||!p.enabled||this.platform!=='bilibili'||this.services?.state?.live?.status!=='connected')return;
    if(!/PRE|START/.test(String(command))&&this.now()-(this.pkCheckedAt||0)<15000)return;
    this.pkCheckedAt=this.now();
    clearTimeout(this.pkTimer);
    this.pkTimer=this.timer(()=>{this.pkTimer=null;this.pkCheck().catch(error=>{this.diagnostics?.log('warn','robot.pk_failed',{error});this.addLog({kind:'pk',text:'查连麦对象',status:'failed',error:error.message});this.publish();});},1500);
  }
  pkPollOn(){return this.config.enabled&&this.config.pk.enabled&&this.platform==='bilibili'&&this.services?.state?.live?.status==='connected';}
  // 每个连麦对象连上时报一次；断开后再连上会再报。
  // 同一时间只跑一次检查；多人连麦一家一家来：上一条（连同表情）发出去了，再查、再发下一家。
  async pkCheck(){
    if(this.pkChecking)return;
    this.pkChecking=true;
    try{
      const link=await linkState(this.services,this.services?.state?.live?.roomId,this.diagnostics);
      if(!this.pkPollOn())return;
      this.pkTrack(link);
      for(const partner of link.partners){
        if(this.pkAnnounced.has(partner.room))continue;
        this.pkAnnounced.add(partner.room);
        let text;
        try{text=this.pkText(await this.pkRival(partner.room),link,partner.room);}
        catch(error){this.pkAnnounced.delete(partner.room);throw error;}
        if(!this.pkPollOn())return;
        await this.waitSent(this.enqueue('pk',text));
      }
    }finally{
      this.pkChecking=false;
      clearTimeout(this.pkPollTimer);this.pkPollTimer=null;
      if(this.pkPollOn())this.pkPollTimer=this.timer(()=>{this.pkPollTimer=null;this.pkMessage('START');},this.pkPollMs);
    }
  }
  // 等这条发完（发出去、失败或被跳过），最多等 1 分钟。
  waitSent(entry,limit=60000){
    if(!entry)return Promise.resolve();
    const start=this.now();
    return new Promise(resolve=>{const check=()=>{if(!['queued','sending'].includes(entry.status)||this.now()-start>limit)return resolve();this.timer(check,200);};check();});
  }
  // 同一个直播间 1 分钟内不重复查（比分每次都是新的）。
  async pkRival(room){
    const rankScore=this.config.pk.fields.includes('rankScore'),key=room+':'+rankScore,hit=this.pkCache.get(key);
    if(hit&&this.now()-hit.at<60000)return hit.rival;
    const rival=await lookupRoom(this.services,room,this.diagnostics,{rankScore});
    this.pkCache.set(key,{at:this.now(),rival});
    if(this.pkCache.size>20)this.pkCache.delete(this.pkCache.keys().next().value);
    return rival;
  }
  // 比分和票数：连线时是每家头上的票数，PK / 巅峰赛时是对战票数；单独查一个房间号时没有。
  pkText(rival,link,room){
    const p=this.config.pk,theirs=link?.votes?.get(room),pk=link?{ourVotes:link.ourVotes??null,rivalVotes:theirs??null}:null;
    return fill(p.template,pkVars(rival,pk,p.fields,this.now())).replace(/[，,、\s]+$/,'');
  }
  async pkAnswer(event){
    try{
      const link=await linkState(this.services,this.services?.state?.live?.roomId,this.diagnostics);
      this.pkTrack(link);
      if(!link.partners.length){this.enqueue('pk',this.config.pk.idle_template,{to:event});return;}
      let first=true;
      for(const partner of link.partners.slice(0,4)){
        this.pkAnnounced.add(partner.room);
        const entry=this.enqueue('pk',this.pkText(await this.pkRival(partner.room),link,partner.room),first?{to:event}:{});first=false;
        await this.waitSent(entry);
      }
    }catch(error){this.addLog({kind:'pk',text:'查连麦对象',to:event.user,status:'failed',error:error.message});this.publish();}
  }
  // —— 串门：连麦期间每分钟拉一次每个连麦对象的在线榜（大航海每次连麦拉一次），名单一直累积到断开 ——
  // 某家连续两次（拿到完整连线信息时）都不在了，才算断开：B站偶尔漏一次、断线重连都不会重报。
  // 报过的连麦对象一直记着（只报第一次连上，断开再连也不报）；换直播间、重启控制台才从头算。
  // 串门名单：某家连续两次（拿到完整连线信息时）都不在了才停，B站偶尔漏一次、断线重连都不影响。
  pkTrack(link){
    const p=this.config.pk,partners=link?.partners||[],current=new Map(partners.map(x=>[x.room,x]));
    let changed=false;
    for(const room of current.keys())this.pkMissing.delete(room);
    if(link?.complete){
      for(const room of [...this.pkPartners.keys()]){
        if(current.has(room))continue;
        const missed=(this.pkMissing.get(room)||0)+1;
        if(missed<2){this.pkMissing.set(room,missed);continue;}
        this.pkMissing.delete(room);
        if(this.pkPartners.delete(room))changed=true;
      }
    }
    if(!(this.config.enabled&&p.enabled&&p.visit)){this.pkStopGuests();return;}
    if(!this.pkPartners.size&&!partners.length){if(this.pkGreeted.size||this.pkVisitNames.length){this.pkGreeted=new Set();this.pkVisitNames=[];}if(changed)this.publish();return;}
    for(const x of partners){
      const old=this.pkPartners.get(x.room);
      if(old){old.name=x.name||old.name;old.uid=x.uid||old.uid;}
      else{this.pkPartners.set(x.room,{...x,guests:new Set(),guardsLoaded:false});changed=true;this.pkGuestsAt=0;}
    }
    if(this.now()-(this.pkGuestsAt||0)>=this.pkGuestMs)this.pkLoadGuests();
    else if(changed)this.publish();
  }
  async pkLoadGuests(){
    if(this.pkGuestLoading)return;
    this.pkGuestLoading=true;this.pkGuestsAt=this.now();
    try{
      const partners=[...this.pkPartners.values()],pages=partners.length>2?4:10;
      for(const partner of partners){
        if(!partner.uid)continue;
        try{
          const {online,guards}=await rivalAudience(this.services,partner.room,partner.uid,{guards:!partner.guardsLoaded,pages});
          if(this.pkPartners.get(partner.room)!==partner)continue;
          for(const id of [...online,...guards])partner.guests.add(id);
          partner.guardsLoaded=true;
        }catch(error){this.diagnostics?.log('warn','robot.pk_guests_failed',{error});}
      }
      this.publish();
    }finally{this.pkGuestLoading=false;}
  }
  pkStopGuests(){
    clearTimeout(this.pkVisitTimer);this.pkVisitTimer=null;
    const had=this.pkPartners.size>0;
    this.pkPartners=new Map();this.pkGreeted=new Set();this.pkVisitNames=[];
    if(had)this.publish();
  }
  // 是连麦对象家的观众：在那边的名单里，或者戴着那边的粉丝牌（戴着自己家牌子的不算）。每次连麦每人只说一次。
  pkVisit(event){
    const p=this.config.pk;
    if(!this.pkPartners.size||!p.enabled||!p.visit||!event.user)return false;
    const uid=Number(event.uid)||0,medal=event.medal,anchor=Number(this.services?.state?.live?.anchorUid)||0;
    if(uid&&uid===anchor||medal&&anchor&&medal.targetId===anchor)return false;
    const partners=[...this.pkPartners.values()];
    const from=medal&&partners.find(x=>medal.targetId&&medal.targetId===x.uid||medal.roomId&&medal.roomId===x.room)||uid&&partners.find(x=>x.guests.has(uid));
    if(!from)return false;
    const key=uid?'uid:'+uid:'name:'+event.user;
    if(this.pkGreeted.has(key))return true;
    this.pkGreeted.add(key);this.pkVisitNames.push({name:String(event.user),room:from.room});
    if(!this.pkVisitTimer)this.pkVisitTimer=this.timer(()=>this.flushVisit(),3000);
    return true;
  }
  // 3 秒内来的一起说，按是哪家的分开：超过 3 个人就说「A、B、C等5人」。
  flushVisit(){
    this.pkVisitTimer=null;
    const groups=new Map();
    for(const v of this.pkVisitNames){if(!groups.has(v.room))groups.set(v.room,new Set());groups.get(v.room).add(v.name);}
    this.pkVisitNames=[];
    for(const [room,set] of groups){
      const partner=this.pkPartners.get(room);if(!partner)continue;
      const names=[...set],user=names.length>3?`${names.slice(0,3).join('、')}等${names.length}人`:names.join('、');
      const rival=partner.name||(this.pkCache.get(room+':false')||this.pkCache.get(room+':true'))?.rival.name||'对面';
      this.enqueue('visit',fill(this.config.pk.visit_template,{user,rival}));
    }
  }
  // —— 记住每位观众最后一次出现的时间（存盘，重启后也记得），欢迎时用来判断是不是好久没来 ——
  visit(event){
    if(!['member','chat','gift','like','social'].includes(event.type)||!event.user)return 0;
    const key=userKey(event);if(key==='name:')return 0;
    const list=this.visits.platforms[this.platform]??={},prev=list[key];
    list[key]=[String(event.user).slice(0,100),this.now()];
    this.saveVisits();
    return Array.isArray(prev)?Number(prev[1])||0:0;
  }
  saveVisits(){
    if(this.visitsTimer)return;
    this.visitsTimer=setTimeout(()=>{this.visitsTimer=null;this.writeVisits();},10000);this.visitsTimer.unref?.();
  }
  writeVisits(){
    // 人太多时只留最近来过的。
    for(const [platform,list] of Object.entries(this.visits.platforms)){
      const keys=Object.keys(list);
      if(keys.length<=VISIT_LIMIT)continue;
      this.visits.platforms[platform]=Object.fromEntries(keys.map(k=>[k,list[k]]).sort((a,b)=>b[1][1]-a[1][1]).slice(0,Math.floor(VISIT_LIMIT*0.8)));
    }
    this.saving=this.saving.then(()=>atomicJson(this.visitsFile,this.visits,{compact:true})).catch(error=>this.diagnostics?.log('warn','robot.visitors_save_failed',{error}));
  }
  // —— 专属进场视频：名单里的 UID 进场就播（机器人关着也播），同一个人冷却时间内不重复 ——
  handleEntrance(event){
    const uid=Number(event.uid)||0;
    if(uid){
      this.recentMembers=(this.recentMembers||[]).filter(m=>m.uid!==uid);
      this.recentMembers.unshift({uid,name:String(event.user||'').slice(0,40),time:this.now()});
      this.recentMembers.length=Math.min(this.recentMembers.length,30);
    }
    const e=this.config.entrance;
    // 没人接收（机器人的其他直播间）就不播。
    if(!e.enabled||!uid||!this.listenerCount('entrance'))return;
    const item=e.list.find(x=>x.uid===uid);if(!item)return;
    this.entranceAt??=new Map();
    const last=this.entranceAt.get(uid),now=this.now();
    if(last!==undefined&&now-last<e.cooldown_minutes*60000)return;
    this.entranceAt.set(uid,now);
    this.playEntrance(item,event.user);
  }
  playEntrance(item,user){
    const who=item.note||user||`UID ${item.uid}`;
    const entry=this.addLog({kind:'entrance',text:`${who} 进场，播放「${item.media.name}」`,status:'sent'});
    this.emit('entrance',{uid:item.uid,user:user||'',media:item.media,volume:this.entranceVolume(item.uid),fail:error=>{entry.status='failed';entry.error=error.message;this.publish();}});
    this.publish();
  }
  // 现在这个人的进场视频该用多大音量：全部静音时是 0，否则用这个视频自己的音量（名单里没有就 100）。
  entranceVolume(uid){
    const e=this.config.entrance;
    return e.muted?0:e.list.find(x=>x.uid===Number(uid))?.volume??100;
  }
  handleMember(event,lastVisit=0){
    const w=this.config.welcome;
    if(!w.enabled||!event.user)return;
    const key=userKey(event),now=this.now(),last=this.welcomed.get(key);
    if(last!==undefined&&now-last<w.user_cooldown_minutes*60000)return;
    this.welcomed.delete(key);this.welcomed.set(key,now);
    if(this.welcomed.size>20000)this.welcomed.delete(this.welcomed.keys().next().value);
    const away=lastVisit?now-lastVisit:0;
    if(w.back_days>0&&away>=w.back_days*DAY){if(!this.welcomeBack.some(b=>b.user===event.user))this.welcomeBack.push({user:event.user,away});}
    else if(!this.welcomeNames.includes(event.user))this.welcomeNames.push(event.user);
    if(!this.welcomeTimer)this.welcomeTimer=this.timer(()=>this.flushWelcome(),w.merge_seconds*1000);
  }
  flushWelcome(){
    this.welcomeTimer=null;
    const names=this.welcomeNames.splice(0),back=this.welcomeBack.splice(0),w=this.config.welcome;
    if(!names.length&&!back.length||!this.config.enabled||!w.enabled)return;
    // 消息排队太多时先保证感谢和回复，跳过这一批欢迎。
    if(this.outbox.length>=8){this.addLog({kind:'welcome',text:`欢迎 ${names.length+back.length} 位观众`,status:'skipped',error:'待发消息较多，已跳过'});this.publish();return;}
    // 好久没来的单独打招呼（一批最多 3 位），再多的并进普通欢迎。
    for(const b of back.slice(0,3))this.enqueue('welcome',fill(w.back_template,{user:b.user,days:Math.max(1,Math.floor(b.away/DAY)),ago:awayText(b.away)}));
    names.unshift(...back.slice(3).map(b=>b.user));
    if(!names.length)return;
    const user=names.length===1?names[0]:`${names.slice(0,2).join('、')}${names.length>2?`等${names.length}位`:''}`;
    this.enqueue('welcome',fill(w.template,{user}));
  }
  handleFollow(event){
    const f=this.config.follow;
    if(!f.enabled||!event.user||this.cooling('follow:'+userKey(event),3600))return;
    this.enqueue('follow',fill(f.template,{user:event.user}));
  }
  // 知不知道这份礼物的价格：消息里带了单价、是免费的银瓜子礼物，或者礼物库里查得到。
  priceKnown(event){
    if(event.giftFree||event.giftPrice>0)return true;
    const ids=[event.giftId,...(event.giftAliases||[])].filter(Boolean);
    return Boolean(this.services?.gifts?.some(g=>ids.includes(g.id)&&g.price>0));
  }
  giftPrice(event){
    if(event.giftFree)return 0;
    if(event.giftPrice)return event.giftPrice;
    const ids=[event.giftId,...(event.giftAliases||[])].filter(Boolean);
    return this.services?.gifts?.find(g=>ids.includes(g.id))?.price||0;
  }
  // 礼物价格换算成“厘”（千分之一元）：B站金瓜子 1000=1元，抖币 1=0.1元。
  milli(price){return this.platform==='douyin'?price*100:price;}
  duplicate(event){
    if(!event.transactionId)return false;
    const key=`${event.uid}:${event.giftId}:${event.transactionId}`,now=this.now();
    for(const [id,at] of this.seen){if(now-at<=300000)break;this.seen.delete(id);}
    if(this.seen.has(key))return true;
    this.seen.set(key,now);return false;
  }
  handleGift(event){
    if(this.duplicate(event))return;
    const count=Number.isSafeInteger(event.count)&&event.count>0?event.count:1;
    if(event.blindGiftName)this.recordBlind(event,count);
    const g=this.config.gift;
    // 机器人账号自己送的礼物、开的盲盒也和观众一样感谢、报盈亏
    if(!this.config.enabled||!g.enabled)return;
    const guard=!!event.guardName,box=event.blindGiftName||'';
    const key=`${userKey(event)}:${guard?'guard:'+event.guardName:box?'box:'+box:'gift:'+event.giftName}`;
    let pending=this.giftPending.get(key);
    if(!pending){pending={user:event.user||'观众',key:userKey(event),gift:guard?event.guardName:event.giftName||'礼物',box,guard,count:0,value:0,gain:0,results:new Map(),started:this.now()};this.giftPending.set(key,pending);}
    pending.count+=count;
    if(box){pending.results.set(event.giftName,(pending.results.get(event.giftName)||0)+count);pending.value+=this.milli(this.boxPrice(event))*count;pending.gain+=this.milli(this.giftPrice(event))*count;}
    else if(this.priceKnown(event))pending.value+=this.milli(this.giftPrice(event))*count;
    // 价格不知道的先记下来，发感谢前再去查。
    else{const id=Number(event.giftId)||0;(pending.unknown??=new Map()).set(id,(pending.unknown.get(id)||0)+count);}
    clearTimeout(pending.timer);
    // 连击期间不断顺延，最多等 15 秒合并成一句。
    const wait=Math.max(0,Math.min(g.merge_seconds*1000,pending.started+15000-this.now()));
    pending.timer=this.timer(()=>this.flushGift(key),wait);
  }
  flushGift(key){
    const p=this.giftPending.get(key);this.giftPending.delete(key);
    if(!p)return;
    if(p.unknown?.size)return this.findUnknownPrices(p).then(()=>this.finishGift(p));
    return this.finishGift(p);
  }
  // 礼物库里没有的礼物：问一下 B站这个直播间的礼物面板（最多等 5 秒）。还是查不到就当「价值不清楚」，不归进任何档。
  async findUnknownPrices(p){
    for(const [id,count] of p.unknown){
      let price=null;
      if(id&&typeof this.services?.giftPriceOf==='function'){
        try{price=await Promise.race([this.services.giftPriceOf(id),new Promise(resolve=>this.timer(()=>resolve(null),5000))]);}
        catch(error){this.diagnostics?.log('warn','robot.gift_price_failed',{error});}
      }
      if(Number.isFinite(price)&&price>=0){p.value+=this.milli(price)*count;p.unknown.delete(id);}
    }
    p.valueUnknown=p.unknown.size>0;
  }
  finishGift(p){
    const g=this.config.gift;
    if(!this.config.enabled||!g.enabled)return;
    if(!p.guard&&!p.valueUnknown&&p.value<g.min_value*1000)return;
    if(p.box)p.stats=this.boxStats(p);
    this.giftThanks(p,p.guard?KIND_SCENE.guard:this.giftScene(p.value));
  }
  // 发礼物感谢：AI 现写，或从写好的话术里挑（大航海、盲盒用各自的话术）。
  giftThanks(p,scene){
    const kind=p.guard?'guard':'gift';
    const send=({text,emoticon})=>{if(text&&this.config.enabled&&this.config.gift.enabled)this.enqueue(kind,text,{scene,...(emoticon!==undefined?{emoticon}:{})});};
    // 不用 AI 的当场发，保持和其他消息的先后顺序。
    if(!this.giftUsesAi(p))return send(this.giftLine(p));
    return this.giftText(p,scene).then(send);
  }
  // 打开「每个礼物都用 AI 谢」时，礼物、盲盒、大航海、醒目留言全都交给 AI，忙的时候排队等，不换成话术。
  // 没打开时只有勾了「AI 现写」的档用 AI，同时最多 3 个，送礼高峰时其余的直接用写好的话术。
  giftUsesAi(p){
    if(!this.aiReady())return false;
    const g=this.config.gift;
    if(g.ai_all)return true;
    if(p.guard||p.box)return false;
    const index=p.valueUnknown?-1:tierIndex(g.tiers,p.value);
    return index>=0&&g.tiers[index].use_ai&&(this.giftAiBusy||0)<GIFT_AI_PARALLEL;
  }
  // 占一个 AI 名额：有空位马上占上，没有就排队，等前面的写完把名额交过来。
  giftAiTurn(){
    if((this.giftAiBusy||0)<GIFT_AI_PARALLEL){this.giftAiBusy=(this.giftAiBusy||0)+1;return;}
    return new Promise(resolve=>(this.giftAiWait??=[]).push(resolve));
  }
  giftAiDone(){const next=this.giftAiWait?.shift();if(next)next();else this.giftAiBusy--;}
  async giftText(p,scene,{test=false}={}){
    if(!this.giftUsesAi(p))return this.giftLine(p);
    const tiers=this.config.gift.tiers,index=p.guard||p.box||p.valueUnknown?-1:tierIndex(tiers,p.value),tier=tiers[index];
    const vars={user:p.user,gift:p.gift,count:p.count,value:yuan(p.value)};
    // 只有勾了「AI 现写」的档，写好的话术才给 AI 当参考；其余的话术只在 AI 出错时用。
    const examples=tier?.use_ai?cueLines(tier.lines).map(line=>fill(line,vars)):[],limit=this.aiLimit(GIFT_AI_CHARS);
    await this.giftAiTurn();
    try{
      const pool=this.platform==='bilibili'?this.emoticonPoolFor(scene):[];
      const {reply,emoticon}=await this.ask('','','',{instruction:giftInstruction(p,tier,examples,limit,this.platform),emoticons:pool.length?pool:undefined,maxChars:limit,task:'gift'});
      return {text:reply,emoticon:pool.length?emoticon:undefined,tier:index,ai:true};
    }catch(error){
      this.diagnostics?.log('warn','robot.gift_ai_failed',{error});
      if(!test){this.addLog({kind:p.guard?'guard':'gift',text:`${p.user} 的${p.box||p.gift}×${p.count}`,status:'failed',error:`AI 没写出来（${error.message}），改用写好的话术`});this.publish();}
    }
    finally{this.giftAiDone();}
    return this.giftLine(p);
  }
  // 从这一档写好的话术里挑一句（不连着重复）；大航海、盲盒用各自的话术。
  giftLine(p){
    const g=this.config.gift;
    if(p.guard)return {text:fill(g.guard_template,{user:p.user,gift:p.gift,count:p.count}),tier:-1,ai:false};
    if(p.box){const st=p.stats||this.boxStats(p);return {text:fill(g.blind_template,{user:p.user,box:p.box,count:p.count,gift:boxResults(p),cost:yuan(st.cost),value:yuan(st.gain),profit:st.profit,today_profit:st.today_profit,total_profit:st.total_profit}),tier:-1,ai:false};}
    const tiers=g.tiers,index=p.valueUnknown?-1:tierIndex(tiers,p.value);
    const vars={user:p.user,gift:p.gift,count:p.count,value:yuan(p.value)};
    // 不在任何档位里：用默认一句。这一档没写话术（只开了 AI）又用不了 AI：往下找有话术的档，再不行用默认一句。
    let pool=index>=0?cueLines(tiers[index].lines):[];
    for(let i=index-1;!pool.length&&i>=0;i--)pool=cueLines(tiers[i].lines);
    if(!pool.length)pool=[DEFAULTS.gift.template];
    this.lastGiftLine??=new Map();
    const last=this.lastGiftLine.get(index),choices=pool.length>1?pool.filter(line=>line!==last):pool;
    const line=choices[Math.min(choices.length-1,Math.floor(this.random()*choices.length))];
    this.lastGiftLine.set(index,line);
    return {text:fill(line,vars),tier:index,ai:false};
  }
  // 让 AI 写几句某一档的感谢话术，带 {user} {gift} {count} 占位，给主播挑着填。
  async giftLines(min,max,count=5,style=''){
    const from=num(min,0,0,100000,'档位金额'),to=max===null||max===undefined||max===''?null:num(max,0,0,100000,'档位上限');
    if(to!==null&&to<=from)throw new Error('这一档的上限要比起点大');
    const limit=Math.min(GIFT_AI_CHARS,this.config.max_length);
    const lines=await this.aiLines(`观众送了价值${tierRange({min:from,max:to})}的礼物。请写${count}句不同的感谢弹幕，${style?`语气要求（必须照做）：${style}。`:'金额越高越隆重热情（直播间礼物从几毛钱到几千元都有）。'}每句不超过${limit}个字，必须原样用 {user} 表示观众名字、{gift} 表示礼物名、{count} 表示数量，不要写具体的名字和数字；不要编号、不要引号、不要表情符号，每句单独一行，只输出这${count}行。`,limit,count);
    const ok=lines.filter(line=>line.includes('{user}')&&!(line.match(/\{(\w+)\}/g)||[]).some(v=>!GIFT_VARS.includes(v.slice(1,-1))));
    if(!ok.length)throw new Error('AI 写的话术没带 {user}，再点一次试试');
    return ok;
  }
  // 礼物总价值（厘）达到「大礼物」就用大礼物表情。
  giftScene(milli){
    const big=this.config.gift.big_value;
    return big>0&&milli>=big*1000?'gift_big':'gift';
  }
  // 这一次开盲盒的盈亏，以及今天、累计的盈亏（记账在收到时就做了，已经包含这一次）。
  boxStats(p){
    const r=p.key?this.blindRecord(p.key):null,d=r?.days?.[dayOf(this.now())],self=profit((p.gain||0)-p.value);
    return {cost:p.value,gain:p.gain||0,profit:self,today_profit:d?.count?profit(d.value-d.cost):self,total_profit:r?.count?profit(r.value-r.cost):self};
  }
  boxPrice(event){
    if(event.blindGiftPrice)return event.blindGiftPrice;
    return this.services?.gifts?.find(g=>g.name===event.blindGiftName)?.price||0;
  }
  recordBlind(event,count){
    const records=this.blind.platforms[this.platform]??={},key=userKey(event);
    if(key==='name:')return;
    const now=this.now(),day=dayOf(now),cost=this.milli(this.boxPrice(event))*count,value=this.milli(this.giftPrice(event))*count;
    this.blind.live_since[this.platform]??=now;
    const r=records[key]??={name:'',count:0,cost:0,value:0,days:{},recent:[]};
    r.name=String(event.user||r.name||'观众').slice(0,100);r.count+=count;r.cost+=cost;r.value+=value;r.updated_at=now;
    const d=r.days[day]??={count:0,cost:0,value:0};d.count+=count;d.cost+=cost;d.value+=value;
    const days=Object.keys(r.days).sort();for(const old of days.slice(0,Math.max(0,days.length-60)))delete r.days[old];
    r.recent.unshift({box:event.blindGiftName,gift:event.giftName||'',count,cost,value,time:now});r.recent.length=Math.min(r.recent.length,20);
    // 按天、按盲盒种类再记一份（主播和房管查「今日盲盒」用），只留最近 7 天
    const daily=this.blind.daily[this.platform]??={},today=daily[day]??={boxes:{},users:[]};
    const box=String(event.blindGiftName).slice(0,40),b=today.boxes[box]??={count:0,cost:0,value:0};b.count+=count;b.cost+=cost;b.value+=value;
    if(!today.users.includes(key)&&today.users.length<20000)today.users.push(key);
    for(const old of Object.keys(daily).sort().slice(0,-7))delete daily[old];
    this.blindVersion=(this.blindVersion||0)+1;this.saveBlind();this.publish();
  }
  // —— 盲盒记录 CSV：导出全部（实时 + 补录合在一起），导入时覆盖当前平台的全部记录 ——
  blindKeys(platform=this.platform){return [...new Set([...Object.keys(this.blind.platforms[platform]||{}),...Object.keys(this.blind.imported[platform]||{})])];}
  exportBlindCsv(){
    const today=dayOf(this.now());
    const rows=this.blindKeys().map(key=>{const r=this.blindRecord(key);return {key,name:r.name,count:r.count,cost:r.cost,value:r.value,today:r.days?.[today]||null,updated_at:r.updated_at};}).sort((a,b)=>(b.updated_at||0)-(a.updated_at||0));
    return blindCsv.toCsv(rows);
  }
  async importBlindCsv(text){
    if(this.importRun)throw new Error('正在补录，请先停止补录');
    const rows=blindCsv.parseCsv(text),platform=this.platform,now=this.now(),today=dayOf(now),records={};
    for(const row of rows){
      // 最近明细（鼠标悬停看的那几条）CSV 里没有，同一位观众沿用原来的。
      const old=this.blindRecord(row.key,platform);
      records[row.key]={name:row.name,count:row.count,cost:row.cost,value:row.value,days:row.today.count||row.today.cost||row.today.value?{[today]:row.today}:{},updated_at:row.updated_at||old?.updated_at||now,recent:old?.recent||[]};
    }
    const before=this.blindKeys(platform).length;
    this.blind.platforms[platform]=records;
    // 补录的数已经合进 CSV 里了，不再单独算。
    delete this.blind.imported[platform];delete this.blind.imported_meta[platform];this.importState=null;
    this.blind.live_since[platform]??=now;
    this.blind.csv_imported[platform]={at:now,users:rows.length};
    this.blindVersion=(this.blindVersion||0)+1;
    clearTimeout(this.blindTimer);this.blindTimer=null;await this.writeBlind();
    this.publish();
    return {users:rows.length,before};
  }
  blindReply(event){return this.blindAnswer(event).text;}
  // 今天直播间所有人开的盲盒：先一条总的，再每种盲盒一条（开得多的在前）。
  todayBlind(){
    const b=this.config.blindbox,today=this.blind.daily[this.platform]?.[dayOf(this.now())];
    const boxes=Object.entries(today?.boxes||{}).map(([box,x])=>({box,...x})).filter(x=>x.count>0).sort((a,c)=>c.count-a.count||c.cost-a.cost||a.box.localeCompare(c.box));
    if(!boxes.length)return [{text:b.today_empty,scene:'query_empty'}];
    const sum=boxes.reduce((t,x)=>({count:t.count+x.count,cost:t.cost+x.cost,value:t.value+x.value}),{count:0,cost:0,value:0});
    const line=(template,x,extra={})=>fill(template,{...extra,count:x.count,cost:yuan(x.cost),value:yuan(x.value),profit:profit(x.value-x.cost)});
    return [{text:line(b.today_template,sum,{users:today.users.length,kinds:boxes.length}),scene:sum.value<sum.cost?'query_loss':'query_profit'},
      ...boxes.map(x=>({text:line(b.today_box_template,x,{box:x.box}),scene:x.value<x.cost?'query_loss':'query_profit'}))];
  }
  sendTodayBlind(){
    const lines=this.todayBlind().slice(0,MAX_OUTBOX-2);
    // 一种盲盒一条弹幕；表情只跟在最后一条后面
    lines.forEach((line,i)=>this.enqueue('query',line.text,i===lines.length-1?{scene:lines[0].scene}:{emoticon:null}));
  }
  // 回复文字 + 表情情景：今天开过按今天的盈亏，否则按累计。
  blindAnswer(event){
    const b=this.config.blindbox,r=this.blindRecord(userKey(event));
    if(!r||!r.count)return {text:fill(b.empty_template,{user:event.user}),scene:'query_empty'};
    const d=r.days?.[dayOf(this.now())]||{count:0,cost:0,value:0},diff=d.count?d.value-d.cost:r.value-r.cost;
    return {text:fill(b.template,{user:event.user,count:r.count,cost:yuan(r.cost),value:yuan(r.value),profit:profit(r.value-r.cost),today_count:d.count,today_cost:yuan(d.cost),today_value:yuan(d.value),today_profit:d.count?profit(d.value-d.cost):'今天还没开'}),scene:diff<0?'query_loss':'query_profit'};
  }
  saveBlind(){
    if(this.blindTimer)return;
    this.blindTimer=setTimeout(()=>{this.blindTimer=null;this.writeBlind();},1000);this.blindTimer.unref?.();
  }
  writeBlind(){
    this.saving=this.saving.then(()=>atomicJson(this.blindFile,this.blind,{compact:true})).catch(error=>this.diagnostics?.log('warn','robot.blindbox_save_failed',{error}));
    return this.saving;
  }
  // —— 补录历史盲盒（主播礼物流水） ——
  streamCatalog(){
    const gifts=this.services?.biliGifts||this.services?.gifts||[],catalog={boxNames:new Set(),boxIds:new Map(),priceByName:new Map()};
    for(const g of gifts){
      if(!catalog.priceByName.has(g.name))catalog.priceByName.set(g.name,g.price);
      if(/盲盒/.test(g.name)){catalog.boxNames.add(g.name);for(const id of [g.id,...(g.alias_ids||[])])catalog.boxIds.set(id,g.name);}
    }
    return catalog;
  }
  async probeStream(){
    if(this.platform!=='bilibili')throw new Error('礼物流水补录只支持B站');
    const catalog=this.streamCatalog(),start=this.now();
    for(let d=0;d<7;d++){
      const date=dayOf(start-d*86400000),{list}=await this.services.giftStream(date);
      if(!list.length){await this.sleep(300);continue;}
      const blindLike=list.filter(item=>JSON.stringify(item).includes('盲盒')),parsed=list.map(item=>parseStreamItem(item,catalog)).filter(Boolean);
      return {date,rows:list.length,keys:[...new Set(list.flatMap(item=>Object.keys(item||{})))],blind_rows:blindLike.length,parsed:parsed.filter(p=>!p.boxOnly).length,box_only:parsed.filter(p=>p.boxOnly).length,samples:(blindLike.length?blindLike:list).slice(0,3)};
    }
    return {date:null,rows:0,keys:[],blind_rows:0,parsed:0,box_only:0,samples:[]};
  }
  startImport(days){
    // 导入过 CSV：表里已经包含补录过的数，再补录会重复算。
    if(this.blind.csv_imported[this.platform])throw new Error('盲盒记录是从 CSV 导入的（里面已经包含补录过的数），再补录会重复算。要重新补录，请先清空记录');
    if(this.platform!=='bilibili')throw new Error('礼物流水补录只支持B站');
    if(this.importRun)throw new Error('正在补录，请等这次完成');
    if(!Number.isInteger(days)||days<1||days>180)throw new Error('补录天数需要1～180天');
    const run={cancelled:false};this.importRun=run;
    this.importState={status:'running',days,done:0,day:'',rows:0,found:0,box_only:0,skipped:0,started_at:this.now(),error:''};
    this.importJob=this.runImport(run,days);
  }
  async runImport(run,days){
    const platform='bilibili',s=this.importState,start=this.now(),cutoff=this.blind.live_since[platform]||start,catalog=this.streamCatalog(),result={},seen=new Set();
    try{
      for(let d=0;d<days&&!run.cancelled;d++){
        const date=dayOf(start-d*86400000);let lastId='';
        for(let page=0;page<200&&!run.cancelled;page++){
          const {list,hasMore}=await this.services.giftStream(date,lastId);
          s.rows+=list.length;
          for(const item of list)this.importItem(result,item,catalog,cutoff,seen,s);
          const next=list.at(-1)?.id;
          if(!hasMore||!list.length||next===undefined||String(next)===String(lastId))break;
          lastId=next;await this.sleep(400);
        }
        if(run.cancelled)break;
        s.done=d+1;s.day=date;this.publish();
        if(d<days-1)await this.sleep(400);
      }
      if(run.cancelled){s.status='cancelled';return;}
      if(this.platform!==platform)throw new Error('补录期间切换了平台，已放弃');
      for(const r of Object.values(result))r.recent=r.recent.sort((a,b)=>b.time-a.time).slice(0,20);
      // 每次补录整体替换上一次的补录结果，重复补录不会重复计数。
      this.blind.imported[platform]=result;
      this.blind.imported_meta[platform]={at:this.now(),days,rows:s.rows,found:s.found,box_only:s.box_only,skipped:s.skipped,users:Object.keys(result).length,cutoff};
      this.blindVersion=(this.blindVersion||0)+1;
      clearTimeout(this.blindTimer);this.blindTimer=null;await this.writeBlind();
      s.status='done';
    }catch(error){s.status='failed';s.error=error.message;this.diagnostics?.log('warn','robot.import_failed',{error});}
    finally{if(this.importRun===run)this.importRun=null;s.finished_at=this.now();this.publish();}
  }
  importItem(result,item,catalog,cutoff,seen,s){
    if(!item||typeof item!=='object')return;
    const time=streamTime(item.time);
    // 实时记账开始之后的盲盒已经记过，不再补。
    if(!Number.isFinite(time)||time>=cutoff)return;
    const id=item.id!==undefined?'id:'+item.id:`${item.uid}:${item.time}:${item.gift_id}:${item.gift_num}`;
    if(seen.has(id))return;seen.add(id);
    const parsed=parseStreamItem(item,catalog);
    if(!parsed)return;
    if(parsed.boxOnly){s.box_only++;return;}
    const boxPrice=catalog.priceByName.get(parsed.box)||0;
    if(!boxPrice){s.skipped++;return;}
    const unit=catalog.priceByName.get(parsed.gift),cost=boxPrice*parsed.count,value=unit?unit*parsed.count:Math.max(0,Number(item.normal_gold)||0);
    const uid=String(item.uid??''),key=uid&&uid!=='0'?'uid:'+uid:'name:'+String(item.uname||'').trim();
    if(key==='name:')return;
    const r=result[key]??={name:'',count:0,cost:0,value:0,days:{},recent:[],updated_at:0};
    r.name||=String(item.uname||'观众').slice(0,100);r.count+=parsed.count;r.cost+=cost;r.value+=value;r.updated_at=Math.max(r.updated_at,time);
    const d=r.days[dayOf(time)]??={count:0,cost:0,value:0};d.count+=parsed.count;d.cost+=cost;d.value+=value;
    r.recent.push({box:parsed.box,gift:parsed.gift,count:parsed.count,cost,value,time,imported:true});
    if(r.recent.length>60)r.recent=r.recent.sort((a,b)=>b.time-a.time).slice(0,20);
    s.found+=parsed.count;
  }
  cancelImport(){if(this.importRun)this.importRun.cancelled=true;}
  // —— AI 回复 ——
  // feature：ai = @ 机器人的「AI 聊天」；ai_answer = 说到关键词的「AI 应答」。两个各有各的每人间隔，对话记忆共用。
  async replyAi(event,feature='ai'){
    const a=this.config[feature],key=userKey(event),kind=feature==='ai_answer'?'ai_answer':'ai';
    if(this.cooling(feature+':'+key,a.user_cooldown_seconds))return;
    if(this.aiBusy>=2){this.addLog({kind,text:`${event.user}：${event.text}`,status:'skipped',error:'AI 正忙，已跳过'});this.publish();return;}
    this.aiBusy++;
    try{
      const question=this.stripNames(event.text);
      const {reply,emoticon}=await this.ask(event.user,question,key);
      if(reply&&this.config.enabled&&this.config[feature].enabled)this.enqueue(kind,reply,{to:event,question,...(emoticon?{emoticon}:{})});
    }catch(error){this.addLog({kind,text:`${event.user}：${event.text}`,status:'failed',error:error.message});this.publish();}
    finally{this.aiBusy--;}
  }
  stripNames(text){
    let result=String(text||'');
    for(const name of this.names())result=result.split('@'+name).join('').split('＠'+name).join('');
    return result.trim()||'你好';
  }
  // —— AI 服务商 ——
  provider(id=this.config.ai.provider){return AI_PROVIDERS[id]||AI_PROVIDERS.deepseek;}
  aiBase(id=this.config.ai.provider){const p=this.provider(id);return (p.editableBase&&id===this.config.ai.provider&&this.config.ai.base_url)||p.base;}
  apiKey(id=this.config.ai.provider){return String(this.keyStore.get(id)||'');}
  // 能不能调用 AI：要么不需要 Key（本机 Ollama、可选 Key 的自定义），要么已经保存了 Key。
  aiReady(id=this.config.ai.provider){const p=this.provider(id);return Boolean(p.noKey||p.optionalKey&&this.aiBase(id)||this.apiKey(id));}
  async aiRequest(path,init={}){
    const id=this.config.ai.provider,p=this.provider(id),base=this.aiBase(id),key=this.apiKey(id);
    if(!base)throw new Error('请先填写服务地址');
    if(!p.noKey&&!p.optionalKey&&!key)throw new Error(`请先填写并保存 ${p.name} 的 API Key`);
    if(typeof this.fetch!=='function')throw new Error('当前环境不支持网络请求');
    let response;
    try{response=await this.fetch(base+path,{...init,headers:{...init.headers,...(key?{Authorization:`Bearer ${key}`}:{})},signal:AbortSignal.timeout(init.timeout||p.timeout||30000)});}
    catch(error){throw new Error(error.name==='TimeoutError'?`${p.name} 响应超时`:id==='ollama'?'连不上本机 Ollama，请确认已经安装并打开':`无法连接 ${p.name}，请检查网络`);}
    const data=await response.json().catch(()=>null);
    if(!response.ok){
      const hint={401:'API Key 无效',402:'账户余额不足',403:'没有权限使用这个模型',404:'找不到这个模型或接口',429:'请求太频繁，或免费额度用完了'}[response.status];
      const error=new Error(`${p.name}：${hint||data?.error?.message||response.status}`);error.status=response.status;throw error;
    }
    return data;
  }
  // 服务商当前可用的全部模型（GET /models），免费的排前面；接口不支持时用内置推荐。
  async listModels(){
    const p=this.provider();
    let data;
    try{data=await this.aiRequest('/models',{timeout:15000});}
    catch(error){if([404,405].includes(error.status)&&p.models.length)data={data:p.models.map(id=>({id}))};else throw error;}
    const items=(Array.isArray(data?.data)?data.data:Array.isArray(data?.models)?data.models:[]).map(m=>({id:String(m?.id||m?.name||''),raw:m})).filter(m=>/^[\w.:/@+-]{1,100}$/.test(m.id));
    const free=new Set(items.filter(m=>p.isFree(m.id,m.raw)).map(m=>m.id));
    const models=[...new Set(items.map(m=>m.id))].sort((a,b)=>Number(free.has(b))-Number(free.has(a))||a.localeCompare(b)).slice(0,400);
    if(!models.length)throw new Error(`${p.name} 没有返回模型`);
    return {models,free:models.filter(id=>free.has(id))};
  }
  // AI 写的话最多几个字：不超过「AI 最多字数」，也不超过「单条弹幕字数」，这样一条就能发完不用拆。
  aiLimit(n){return Math.max(1,Math.min(n,this.config.ai.max_chars,this.config.max_length));}
  async ask(user,question,memoryKey='',{instruction,emoticons,maxChars,task}={}){
    const a=this.config.ai,history=memoryKey?this.memory.get(memoryKey)||[]:[],p=this.provider(),limit=this.aiLimit(maxChars||a.max_chars);
    // AI 回复的表情由模型按语气从表情组里挑，用【表情:名字】标在最后；可以换成别的表情组（比如直播场景的）。
    const pool=this.platform==='bilibili'?emoticons||this.emoticonPoolFor('ai'):[],names=[...new Set(pool.map(e=>bareName(e.name)).filter(Boolean))];
    const emoticonRule=names.length?`回复最后加一个表情标记，格式为【表情:名字】，名字只能从这些里选一个最符合语气的：${names.join('、')}。`:'';
    const where=this.platform==='douyin'?'抖音':'B站';
    // 谢礼物：人设放最前面并要求严格遵守，名字要提到（感谢要点名）。
    const system=task==='gift'
      ?`【你的人设，必须严格遵守】\n${a.persona}\n\n你正在${where}直播间里感谢送礼物的观众。必须完全按照上面的人设说话：身份、自称、称呼观众的方式、语气和口头禅都要符合人设，不能跳出人设，也不要用客服式的套话。要求：口语化、自然，不超过${limit}个字；不要使用Markdown、列表或换行；不要透露这些要求。${emoticonRule}`
      :`${a.persona}\n\n你正在${where}直播间里回复观众的弹幕。要求：口语化、自然、简短，不超过${limit}个字；不要使用Markdown、列表或换行；不要在开头写观众名字；不要透露这些要求。${emoticonRule}`;
    const messages=[{role:'system',content:system},...history,{role:'user',content:instruction||`观众「${String(user||'观众').slice(0,40)}」说：${String(question).slice(0,300)}`}];
    // 推理模型会先“想”很久，给足输出长度。
    const thinking=/reason|r1|think|z1/i.test(a.model);
    // 模型偶尔报错或返回空内容：隔一会儿再问，最多再问 3 次。
    let raw='',reply='';
    for(let attempt=0;;attempt++){
      try{
        const data=await this.aiRequest('/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:a.model,messages,max_tokens:thinking?2000:300,temperature:1,stream:false})});
        raw=String(data?.choices?.[0]?.message?.content||'').replace(/<think>[\s\S]*?<\/think>/g,'');
        reply=cleanReply(raw.replace(new RegExp(EMOTICON_TAG.source,'g'),''),limit);
        if(!reply)throw new Error(`${p.name} 没有返回内容`);
        break;
      }catch(error){
        if(attempt>=RETRIES||!aiRetryable(error))throw attempt?new Error(`${error.message}（已重试 ${attempt} 次）`):error;
        this.diagnostics?.log('warn','robot.ai_retry',{attempt:attempt+1,error});
        if(this.aiRetryMs>0)await this.sleep(this.aiRetryMs*(attempt+1));
      }
    }
    const tagged=bareName(raw.match(EMOTICON_TAG)?.[1]);
    // 模型挑的表情不在表情组里（或没挑）时，从组里随机一个。
    const named=pool.filter(e=>bareName(e.name));
    const emoticon=pool.length?(tagged&&(named.find(e=>bareName(e.name)===tagged)||named.find(e=>bareName(e.name).includes(tagged)||tagged.includes(bareName(e.name)))))||(emoticons?pool[Math.min(pool.length-1,Math.floor(this.random()*pool.length))]:this.pickEmoticon('ai')):null;
    if(memoryKey){
      const next=[...history,{role:'user',content:messages.at(-1).content},{role:'assistant',content:reply}].slice(-6);
      this.memory.delete(memoryKey);this.memory.set(memoryKey,next);
      if(this.memory.size>500)this.memory.delete(this.memory.keys().next().value);
    }
    return {reply,emoticon};
  }
  // —— 发言队列 ——
  // 情景对应的表情组（没配就用后备情景，最后用「通用」）。
  emoticonPoolFor(scene){
    for(const slot of [scene,...(EMOTICON_FALLBACK[scene]||[]),'default'])if(this.config.emoticons[slot]?.length)return this.config.emoticons[slot];
    return [];
  }
  // 随机挑一个，尽量不和上一个重复。
  pickEmoticon(scene){
    const pool=this.emoticonPoolFor(scene);
    if(!pool.length)return null;
    const choices=pool.length>1?pool.filter(e=>e.unique!==this.lastEmoticon):pool;
    return choices[Math.min(choices.length-1,Math.floor(this.random()*choices.length))];
  }
  // 返回这条的发言记录（等它发完用）；没东西可发返回 undefined。
  enqueue(kind,text,{to,question,emoticon,scene}={}){
    const toName=to?.user?String(to.user):'',uid=Number(to?.uid)||0;
    const replyMid=this.platform==='bilibili'&&uid?uid:0;
    // 拿不到观众 uid 时，用文字 @ 对方。
    const body=text&&to&&!replyMid?`@${toName} ${text}`:text;
    const chunks=text?splitText(body,this.chunkLimit()).slice(0,MAX_CHUNKS).map(part=>({text:part})):[];
    // B站表情要单独发一条，放在文字后面；没指定就按情景挑。
    const emo=this.platform!=='bilibili'?null:emoticon!==undefined?emoticon:this.pickEmoticon(scene||KIND_SCENE[kind]);
    if(emo)this.lastEmoticon=emo.unique;
    if(emo)chunks.push({text:emo.name,emoticon:emo.unique});
    if(!chunks.length)return;
    const words=chunks.filter(c=>!c.emoticon).map(c=>c.text).join('');
    const entry=this.addLog({kind,text:words||`[表情] ${emo.name}`,to:toName||undefined,question,...(emo?{emoticon:{name:emo.name,url:emo.url}}:{})});
    const item={entry,kind,chunks,replyMid,toName,priority:PRIORITY[kind]??5,tries:0};
    // 正在发（或已发出一部分）的那条不能被插队，否则分段会被打断、发完也会移错条目。
    const busy=this.outbox[0]&&(this.sending||this.outbox[0].entry.status==='sending')?1:0;
    const index=this.outbox.findIndex((other,i)=>i>=busy&&other.priority>item.priority);
    if(index<0)this.outbox.push(item);else this.outbox.splice(index,0,item);
    while(this.outbox.length>MAX_OUTBOX){const dropped=this.outbox.pop();dropped.entry.status='skipped';dropped.entry.error='待发消息过多，已跳过';}
    this.publish();this.pump();
    return entry;
  }
  pump(){
    if(this.sending||this.sendTimer||!this.outbox.length)return;
    const wait=Math.max(0,this.lastSent+this.config.interval_seconds*1000-this.now());
    this.sendTimer=this.timer(()=>{this.sendTimer=null;this.sendNext();},wait);
  }
  dropItem(item){const i=this.outbox.indexOf(item);if(i>=0)this.outbox.splice(i,1);}
  async sendNext(){
    const item=this.outbox[0];
    if(!item||this.sending)return;
    this.sending=true;
    const chunk=item.chunks[0],first=item.entry.status==='queued';
    try{
      if(chunk.emoticon)await this.services.sendChat(chunk.emoticon,{emoticon:true});
      else await this.services.sendChat(chunk.text,{replyMid:first?item.replyMid:0});
      this.lastSent=this.now();this.remember(chunk.text);
      item.chunks.shift();
      if(!item.chunks.length){this.dropItem(item);item.entry.status='sent';}
      else item.entry.status='sending';
    }catch(error){
      this.lastSent=this.now();
      // 发送失败：隔 3 秒左右再发，最多再发 3 次（被 B站屏蔽的弹幕重发也一样被屏蔽，不重试）。
      // 抖音没登录、要验证、字数超限这类，重发也没用。
      const retry=!['UNSUPPORTED','FILTERED','LOGIN','VERIFY','TOO_LONG','EMPTY'].includes(error.code)&&item.tries<RETRIES;
      if(retry)this.diagnostics?.log('warn','robot.send_retry',{attempt:item.tries+1,error});
      if(error.code==='UNSUPPORTED'){this.dropItem(item);item.entry.status='preview';item.entry.error=error.message;}
      else if(retry&&first&&item.replyMid&&!chunk.emoticon&&!(error.code===10030||/频率|频繁|过快|未连接|登录/.test(error.message))){
        // 回复功能被拒时，改用文字 @ 再试（算一次重试）。
        item.tries++;
        const words=item.chunks.filter(c=>!c.emoticon).map(c=>c.text).join(''),emo=item.chunks.filter(c=>c.emoticon);
        item.replyMid=0;item.chunks=[...splitText(`@${item.toName} ${words}`,this.chunkLimit()).slice(0,MAX_CHUNKS).map(part=>({text:part})),...emo];
      }else if(retry){item.tries++;this.lastSent=this.now()+SEND_RETRY_MS;}
      else if(chunk.emoticon&&item.chunks.length>0&&item.entry.status==='sending'){
        // 文字已发出、只有表情失败：记下原因，不算整条失败。
        this.dropItem(item);item.entry.status='sent';item.entry.error=`表情没发出去：${error.message}${item.tries?`（已重试 ${item.tries} 次）`:''}`;
      }else{this.dropItem(item);item.entry.status='failed';item.entry.error=item.tries?`${error.message}（已重试 ${item.tries} 次）`:error.message;}
    }finally{this.sending=false;}
    this.publish();this.pump();
  }
  remember(text){
    this.recentSent.set(text.trim(),this.now());
    for(const [key,at] of this.recentSent){if(this.now()-at<=60000)break;this.recentSent.delete(key);}
  }
  timer(work,ms){const timer=setTimeout(work,ms);timer.unref?.();return timer;}
  clearPending(){
    this.stopScene(false);
    clearTimeout(this.sendTimer);this.sendTimer=null;clearTimeout(this.welcomeTimer);this.welcomeTimer=null;this.welcomeNames=[];this.welcomeBack=[];
    for(const p of this.giftPending.values())clearTimeout(p.timer);
    this.giftPending.clear();
    for(const item of this.outbox){item.entry.status='skipped';item.entry.error='机器人已停止';}
    this.outbox=[];
  }
  // 保存设置时：没授权的功能不能新打开；原来开着但授权没了的，悄悄关掉。
  licensed(next){
    if(!this.allows('robot')){
      // 整个机器人没授权时机器人本身关着就行，各功能的开关保持原样，续上授权后不用重新打开。
      if(next.enabled){if(!this.config.enabled)throw licenseError('直播机器人');next={...next,enabled:false};}
      return next;
    }
    for(const key of FEATURES){
      if(!next[key]?.enabled||this.allows(`robot.${key}`))continue;
      if(!this.config[key]?.enabled)throw licenseError(FEATURE_NAMES[key]);
      next={...next,[key]:{...next[key],enabled:false}};
    }
    return next;
  }
  // 授权变了（到期、被停用、收费功能变了）：把没授权还开着的关掉，返回关掉了哪些。
  async enforceLicense(){
    const off=[];
    if(!this.allows('robot')){
      if(!this.config.enabled)return off;
      off.push('直播机器人');await this.action({action:'toggle',enabled:false});
    }else{
      for(const key of FEATURES)if(this.config[key]?.enabled&&!this.allows(`robot.${key}`))off.push(FEATURE_NAMES[key]);
      if(!off.length)return off;
      await this.action({action:'configure',config:{}});
    }
    this.publish();
    return off;
  }
  // 切换平台时清掉待发内容和对话记忆。
  reset(){this.selfNames=[];this.selfMystery=false;this.douyinSelf='';this.pkStopGuests();this.pkAnnounced.clear();this.pkMissing.clear();this.pkLastRoom=0;this.pkCache.clear();clearTimeout(this.pkTimer);clearTimeout(this.pkPollTimer);this.pkPollTimer=null;this.cancelImport();this.clearPending();this.memory.clear();this.viewers.clear();this.lastCueAt=0;this.cooldowns.clear();this.welcomed.clear();this.blindCache=null;this.publish();}
  async action(input){
    if(!input||typeof input!=='object')throw new Error('机器人操作无效');
    if(SENDING_ACTIONS.has(input.action)&&!this.allows('robot'))throw licenseError('直播机器人');
    switch(input.action){
      case 'configure':{
        const pkWasOn=this.config.enabled&&this.config.pk.enabled;
        const next=this.licensed(normalizeConfig({...this.config,...input.config,emoticons:{...this.config.emoticons,...input.config?.emoticons},welcome:{...this.config.welcome,...input.config?.welcome},gift:{...this.config.gift,...input.config?.gift},follow:{...this.config.follow,...input.config?.follow},blindbox:{...this.config.blindbox,...input.config?.blindbox},ai:{...this.config.ai,...input.config?.ai},ai_answer:{...this.config.ai_answer,...input.config?.ai_answer},cue:{...this.config.cue,...input.config?.cue},scene_command:{...this.config.scene_command,...input.config?.scene_command},pk:{...this.config.pk,...input.config?.pk},entrance:{...this.config.entrance,...input.config?.entrance}},this.config));
        await atomicJson(this.file,next);this.config=next;
        this.emit('entrance_volume');
        if(!next.enabled)this.clearPending();
        // 正在 PK 时才打开这个功能：马上查一次。
        if(!pkWasOn)this.pkMessage('START');
        if(!(next.enabled&&next.pk.enabled&&next.pk.visit))this.pkStopGuests();
        if(!(next.enabled&&next.pk.enabled)){clearTimeout(this.pkPollTimer);this.pkPollTimer=null;this.pkAnnounced.clear();}
        break;
      }
      case 'toggle':{
        if(input.enabled&&!this.allows('robot'))throw licenseError('直播机器人');
        const pkWasOn=this.config.enabled&&this.config.pk.enabled;
        const next={...this.config,enabled:!!input.enabled};
        await atomicJson(this.file,next);this.config=next;
        if(!next.enabled)this.clearPending();
        if(!pkWasOn)this.pkMessage('START');
        if(!next.enabled){this.pkStopGuests();clearTimeout(this.pkPollTimer);this.pkPollTimer=null;this.pkAnnounced.clear();}
        break;
      }
      case 'set_key':{
        if(typeof input.key!=='string'||input.key.length>300||/\s/.test(input.key.trim()))throw new Error('API Key 格式无效');
        const provider=input.provider??this.config.ai.provider;
        if(!Object.hasOwn(AI_PROVIDERS,provider)||AI_PROVIDERS[provider].noKey)throw new Error('这个服务商不需要 API Key');
        await this.keyStore.set(provider,input.key.trim());break;
      }
      case 'test':{
        const text=str(input.text,'',300,'测试内容',{required:true});
        const {reply,emoticon}=await this.ask(str(input.user,'测试观众',40,'观众昵称')||'测试观众',text);
        return {reply:emoticon?`${reply}  [表情：${emoticon.name}]`:reply};
      }
      case 'test_blindbox':{
        const user=str(input.user,'',100,'观众昵称',{required:true});
        const record=this.blindList().find(r=>r.name===user);
        const answer=this.blindAnswer(record?{uid:record.id.startsWith('uid:')?record.id.slice(4):0,user}:{user}),emoticon=this.emoticonPoolFor(answer.scene).length?this.pickEmoticon(answer.scene):null;
        return {reply:emoticon?`${answer.text}  [表情：${emoticon.name}]`:answer.text};
      }
      case 'test_today_blindbox':{
        const lines=this.todayBlind();
        return {reply:lines.map(line=>line.text).join('\n')};
      }
      case 'test_pk':{
        if(this.platform!=='bilibili')throw new Error('PK 查对手只支持 B站');
        const room=String(input.text??'').trim();
        const rankScore=this.config.pk.fields.includes('rankScore');
        if(room)return {reply:this.pkText(await lookupRoom(this.services,room,this.diagnostics,{rankScore}))};
        const link=await linkState(this.services,this.services?.state?.live?.roomId,this.diagnostics);
        if(!link.partners.length)return {reply:'现在没在连麦；测试时可以在「测试内容」填一个房间号'};
        const lines=[];
        for(const partner of link.partners.slice(0,4))lines.push(this.pkText(await lookupRoom(this.services,partner.room,this.diagnostics,{rankScore}),link,partner.room));
        return {reply:lines.join('\n')};
      }
      case 'probe_stream':return {probe:await this.probeStream()};
      case 'import_history':this.startImport(input.days);break;
      case 'cancel_import':this.cancelImport();break;
      case 'like':return await this.like(input.count);
      case 'say':{
        if(input.emoticon!==undefined){
          if(this.platform!=='bilibili')throw new Error('抖音暂不支持表情包');
          this.enqueue('manual','',{emoticon:emoticonOf(input.emoticon)});break;
        }
        const text=str(input.text,'',100,'发言内容',{required:true});
        this.enqueue('manual',text);break;
      }
      case 'emoticons':return {emoticons:await this.services.emoticons()};
      case 'models':return await this.listModels();
      case 'cue_random':return {picked:await this.cueRandom()};
      case 'cue_now':{
        if(!this.config.enabled)throw new Error('请先启动机器人');
        if(!this.config.cue.enabled)throw new Error('请先在最上面的功能开关里打开「点名冒泡」');
        if(this.services?.state?.live?.status!=='connected')throw new Error('直播间未连接');
        if(!this.cueCandidates().length)throw new Error('现在没有进场后一直没说话的观众');
        if(this.outbox.length>=3)throw new Error('待发消息较多，稍后再点名');
        await this.cueTick(true);break;
      }
      case 'save_scenes':{
        const scenes=liveScenes(input.scenes);
        const next={...this.config,live_scenes:scenes};
        await atomicJson(this.file,next);this.config=next;
        if(this.activeScene&&!scenes.some(s=>s.id===this.activeScene.id))this.stopScene(false);
        break;
      }
      case 'gift_lines':return {lines:await this.giftLines(input.min,input.max,5,str(input.style,'',100,'AI 要求'))};
      case 'test_gift':{
        const value=num(input.value,0,0,100000,'礼物金额')*1000,p={user:str(input.user,'测试观众',40,'观众昵称')||'测试观众',gift:str(input.gift,'小花花',20,'礼物名')||'小花花',count:1,value};
        const scene=this.giftScene(value),{text,emoticon,tier,ai}=await this.giftText(p,scene,{test:true}),emo=emoticon!==undefined?emoticon:this.emoticonPoolFor(scene).length?this.pickEmoticon(scene):null;
        const t=this.config.gift.tiers[tier],label=t?`${tierRange(t)}这一档`:ai?'不在任何档位':'不在任何档位，用默认一句';
        return {reply:`[${label}${ai?' · AI':''}] ${text}${emo?`  [表情：${emo.name}]`:''}`};
      }
      case 'scene_lines':return {lines:await this.sceneLines(input.name)};
      // 按昵称找 UID：先找来过这个直播间的观众（本地到访记录，最准），再用 B站搜索补充（同名的看头像、等级分辨）。
      case 'find_user':{
        const keyword=str(input.keyword,'',40,'昵称').trim();
        if(!keyword)throw new Error('请填要找的昵称');
        const lower=keyword.toLowerCase();
        const local=Object.entries(this.visits.platforms[this.platform]||{})
          .filter(([key,v])=>key.startsWith('uid:')&&Array.isArray(v)&&String(v[0]).toLowerCase().includes(lower))
          .map(([key,[name,time]])=>({uid:Number(key.slice(4)),name:String(name),last_seen:Number(time)||0}))
          .sort((a,b)=>Number(b.name===keyword)-Number(a.name===keyword)||b.last_seen-a.last_seen).slice(0,10);
        let online=[],error='';
        if(this.platform!=='bilibili')error='抖音不支持按昵称搜索';
        else if(typeof this.services?.searchUsers==='function'){
          try{online=await this.services.searchUsers(keyword);}
          catch(e){error=e.message;}
        }
        return {users:{local,online,error}};
      }
      // 试播：不管冷却，直接播名单里这个人的视频（OBS 里能看到）。
      // 调音量 / 一键静音：马上存盘，正在播的进场视频也跟着变（不用点「保存机器人设置」）。
      case 'entrance_volume':{
        const e=this.config.entrance,next={...e,list:e.list.map(x=>({...x}))};
        if(input.muted!==undefined){if(typeof input.muted!=='boolean')throw new Error('静音设置无效');next.muted=input.muted;}
        if(input.volume!==undefined){
          const item=next.list.find(x=>x.uid===Number(input.uid));
          if(!item)throw new Error('名单里没有这个 UID，先保存设置');
          item.volume=entranceVolume(input.volume);
        }
        const config={...this.config,entrance:next};
        await atomicJson(this.file,config);this.config=config;
        this.emit('entrance_volume');break;
      }
      case 'entrance_test':{
        if(!this.listenerCount('entrance'))throw new Error('专属进场视频只在主直播间可用');
        const uid=Number(input.uid),item=this.config.entrance.list.find(x=>x.uid===uid);
        if(!item)throw new Error('名单里没有这个 UID，先保存设置');
        this.playEntrance(item,'');break;
      }
      case 'scene_start':this.startScene(input.id);break;
      case 'scene_stop':this.stopScene(false);break;
      // 在某个情景（或直播场景 live:编号）的表情组里加入或移除一个表情（已在组里就移除）。
      case 'toggle_emoticon':{
        const emo=emoticonOf(input.emoticon);
        if(typeof input.slot==='string'&&input.slot.startsWith('live:')){
          const scene=this.config.live_scenes.find(s=>s.id===input.slot.slice(5));
          if(!scene)throw new Error('找不到这个直播场景，请先保存场景');
          if(!emo)throw new Error('表情无效');
          const has=scene.emoticons.some(e=>e.unique===emo.unique),pool=has?scene.emoticons.filter(e=>e.unique!==emo.unique):[...scene.emoticons,emo];
          if(pool.length>MAX_POOL)throw new Error(`每个场景最多${MAX_POOL}个表情`);
          const next={...this.config,live_scenes:this.config.live_scenes.map(s=>s.id===scene.id?{...s,emoticons:pool}:s)};
          await atomicJson(this.file,next);this.config=next;break;
        }
        if(!EMOTICON_SLOTS.includes(input.slot))throw new Error('表情场景无效');
        if(!emo)throw new Error('表情无效');
        const pool=this.config.emoticons[input.slot]||[],has=pool.some(e=>e.unique===emo.unique);
        const nextPool=has?pool.filter(e=>e.unique!==emo.unique):[...pool,emo];
        if(nextPool.length>MAX_POOL)throw new Error(`每个情景最多${MAX_POOL}个表情`);
        const next={...this.config,emoticons:{...this.config.emoticons,[input.slot]:nextPool}};
        await atomicJson(this.file,next);this.config=next;break;
      }
      case 'clear_emoticons':{
        if(!EMOTICON_SLOTS.includes(input.slot))throw new Error('表情场景无效');
        const next={...this.config,emoticons:{...this.config.emoticons,[input.slot]:[]}};
        await atomicJson(this.file,next);this.config=next;break;
      }
      case 'clear_log':this.log=this.log.filter(e=>['queued','sending'].includes(e.status));break;
      case 'clear_blindbox':{
        if(this.importRun)throw new Error('正在补录，请先停止补录');
        this.blind.platforms[this.platform]={};this.blindVersion=(this.blindVersion||0)+1;
        delete this.blind.imported[this.platform];delete this.blind.imported_meta[this.platform];delete this.blind.live_since[this.platform];delete this.blind.csv_imported[this.platform];delete this.blind.daily[this.platform];this.importState=null;
        clearTimeout(this.blindTimer);this.blindTimer=null;await this.writeBlind();break;
      }
      default:throw new Error('未知机器人操作');
    }
    this.publish();return this.snapshot();
  }
  async close(){
    clearInterval(this.cueTimer);clearTimeout(this.pkTimer);clearTimeout(this.pkPollTimer);this.pkStopGuests();this.services?.off?.('pk',this.onPk);this.services?.off?.('state',this.onLive);
    this.cancelImport();await this.importJob;
    this.clearPending();
    if(this.blindTimer){clearTimeout(this.blindTimer);this.blindTimer=null;this.writeBlind();}
    if(this.visitsTimer){clearTimeout(this.visitsTimer);this.visitsTimer=null;this.writeVisits();}
    await this.saving;
  }
}
module.exports={LiveRobot,normalizeConfig,featuresOff,FEATURES,FEATURE_NAMES,splitText,cleanReply,parseStreamItem,streamTime,DEFAULTS,AI_PROVIDERS};
