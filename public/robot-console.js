import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';
import {probe} from './overtime-console.js';
import {licenseAllows,openLicense} from './license-console.js';

const form=$('#robot-settings'),testForm=$('#robot-test-form');
// 表单字段与配置路径一一对应；数字字段提交时转成数字。
const FIELDS=['names','max_length','interval_seconds','welcome.template','welcome.merge_seconds','welcome.user_cooldown_minutes','welcome.back_days','welcome.back_template','gift.ai_all','gift.blind_template','gift.guard_template','gift.merge_seconds','gift.min_value','gift.big_value','follow.template','blindbox.keyword','blindbox.require_mention','blindbox.template','blindbox.empty_template','blindbox.today_keyword','blindbox.today_template','blindbox.today_box_template','blindbox.today_empty','ai.provider','ai.base_url','ai.model','ai.persona','ai.max_chars','ai.user_cooldown_seconds','ai_answer.words','ai_answer.match','ai_answer.user_cooldown_seconds','cue.interval_minutes','cue.silent_minutes','cue.active_minutes','cue.user_cooldown_minutes','cue.templates','cue.random_templates','cue.use_ai','scene_command.who','scene_command.users','entrance.cooldown_minutes'];
const KINDS={welcome:'欢迎',gift:'谢礼',guard:'大航海',follow:'关注',query:'盲盒',ai:'AI',ai_answer:'AI应答',manual:'手动',cue:'点名',scene:'场景',like:'点赞',entrance:'进场',pk:'连麦',visit:'串门'};
const STATUS={queued:'待发送',sending:'发送中',sent:'已发送',failed:'失败',skipped:'已跳过',preview:'仅显示'};
const time=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
let robot,pending=false,dirty=false,configStamp='',logStamp='',blindStamp='';
// 多直播间：页面一次只显示一个直播间的机器人，所有操作都带上它的编号（main 是控制台连接的主直播间）。
let currentRoom='main',rooms=[];
const robotApi=(input)=>api('/api/robot/action',{...input,room:currentRoom});
const get=(object,key)=>key.split('.').reduce((value,part)=>value?.[part],object);
function readForm(){
  const config={};
  for(const key of FIELDS){
    const el=form.elements[key],value=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value;
    const [head,tail]=key.split('.');
    if(tail)(config[head]??={})[tail]=value;else config[head]=value;
  }
  config.entrance.list=entranceDraft.map(x=>({uid:String(x.uid??'').trim(),note:String(x.note||'').trim(),media:x.media,volume:x.volume??100}));
  config.gift.tiers=tiersDraft.map(t=>({min:Number(t.min),max:t.max===null||t.max===undefined||String(t.max).trim()===''?null:Number(t.max),lines:t.lines,use_ai:!!t.use_ai,ai_style:String(t.ai_style||'').trim()}));
  return config;
}
const yuan=milli=>{const value=Math.round(milli/10)/100;return Number.isInteger(value)?String(value):value.toFixed(2).replace(/0$/,'');};
function note(){
  if(!robot)return;
  const live=robot.live?.status==='connected',douyin=robot.platform==='douyin',account=consoleState?.account,main=currentRoom==='main';
  $('#robot-note').textContent=dirty?'设置还没保存':douyin&&!robot.canSend?'抖音发言需要桌面客户端：回复只显示在这里，可以由主播念出来。':douyin&&main&&!account?.loggedIn?'请先在控制台点「登录抖音」，机器人会用这个账号发评论（不支持表情包）。':!douyin&&main&&!account?.loggedIn?'请先在控制台扫码登录 B 站账号，机器人会用这个账号发弹幕。':!live?(main?'连接直播间后才会发言。':'这个直播间还没连上，点上面的「连接」。'):robot.config.enabled?'机器人正在值班。':'机器人已关闭。';
  $('#robot-names').textContent=robot.names.length?`当前触发昵称：${robot.names.join('、')}`:(robot.platform==='douyin'?'抖音读不到登录账号的昵称：请在「其他触发昵称」里填上机器人抖音号的昵称，观众 @ 它才会回复。':'登录 B 站后，默认用登录账号的昵称触发。');
}
function render(next){
  if(next){if((next.room||'main')!==currentRoom)return;robot=next;}
  if(!robot)return;
  const on=robot.config.enabled;
  $('#robot-status').textContent=on?'值班中':'已关闭';$('#robot-status').classList.toggle('on',on);
  const robotLocked=!robotAllows('robot');
  $('#robot-toggle').textContent=on?'停止机器人':robotLocked?'🔒 需要授权':'启动机器人';$('#robot-toggle').disabled=pending;
  $('#robot-outbox').textContent=`${robot.outbox} 条待发`;
  const outboxTag=$('#robot-tab-outbox');outboxTag.hidden=!robot.outbox;outboxTag.textContent=robot.outbox||'';
  renderProviderOptions();
  const stamp=JSON.stringify(robot.config);
  if(!dirty&&stamp!==configStamp){
    configStamp=stamp;
    if(modelProvider!==robot.config.ai.provider){modelProvider=robot.config.ai.provider;modelList=providerInfo(modelProvider)?.models||[];freeModels=new Set(providerInfo(modelProvider)?.free_models||[]);modelsTried=false;}
    setModelOptions(modelList,robot.config.ai.model);
    for(const key of FIELDS){const el=form.elements[key],value=get(robot.config,key);if(el.type==='checkbox')el.checked=!!value;else el.value=value??'';}
    tiersDraft=structuredClone(robot.config.gift.tiers);renderTiers();
    syncEntrance();
  }
  renderEntranceMute();
  renderProvider();
  const nextLog=JSON.stringify(robot.log);
  if(nextLog!==logStamp){
    logStamp=nextLog;
    $('#robot-log').innerHTML=robot.log.length?robot.log.map(entry=>`<li class="robot-entry ${escapeHtml(entry.status)}"><span class="robot-kind">${KINDS[entry.kind]||'发言'}</span><div><strong>${escapeHtml(entry.to?`@${entry.to} `:'')}${escapeHtml(entry.text)}${entry.emoticon?`<span class="robot-log-emo">${emoImage(entry.emoticon)}</span>`:''}</strong>${entry.question?`<span>问：${escapeHtml(entry.question)}</span>`:''}${entry.error?`<span class="robot-error">${escapeHtml(entry.error)}</span>`:''}</div><span class="robot-state">${STATUS[entry.status]||''}<time>${time.format(entry.time)}</time></span></li>`).join(''):'<li class="lottery-empty">还没有发言。启动后，欢迎、感谢和回复都会记在这里。</li>';
  }
  const giftAiNote=$('#robot-gift-ai-note');
  giftAiNote.textContent=!robot.config.gift.ai_all?'':robot.aiReady?'已打开：每条礼物感谢都由 AI 按人设现写，下面的话术只在 AI 出错时用。':'已打开，但还没填 API Key，现在仍用写好的话术。去「AI 聊天」里填好 Key 就生效。';
  giftAiNote.hidden=!giftAiNote.textContent;
  $('#robot-like-note').textContent=robot.likes_today?`今天已经点了 ${robot.likes_today} 个赞（从这次打开控制台算起）。`:'今天还没点赞。';
  $('#robot-like-form button').disabled=pending;
  renderFeatures();renderPk();renderBlind();renderImport();renderSlots();renderCue();renderScenes();renderRecent();note();
  if(robot.aiReady&&!modelsTried&&modelProvider===robot.config.ai.provider){modelsTried=true;loadModels(false);}
}
// —— AI 服务商：下拉里免费的排前面；切换后先存服务商，再读这家的模型 ——
let providerStamp='';
const providerInfo=id=>robot?.providers?.find(p=>p.id===id);
function renderProviderOptions(){
  const next=JSON.stringify(robot.providers.map(p=>[p.id,p.name,p.free]));if(next===providerStamp)return;providerStamp=next;
  const select=$('#robot-provider'),value=select.value||robot.config.ai.provider;
  select.innerHTML=robot.providers.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}${p.free?'（有免费模型）':''}</option>`).join('');
  select.value=value;
}
function renderProvider(){
  const p=providerInfo($('#robot-provider').value);if(!p)return;
  $('#robot-provider-note').textContent=p.free?`免费：${p.free}。`:p.id==='deepseek'?'按用量付费，机器人回复很短，花费很少。':'填写任意兼容 OpenAI 接口的服务地址，例如自己部署的模型。';
  const base=form.elements['ai.base_url'];$('#robot-base-label').hidden=!p.editableBase;base.placeholder=p.base||'https://…/v1';
  $('#robot-key-block').hidden=p.noKey;
  $('#robot-key-label').textContent=`${p.name} API Key${p.optionalKey?'（没有可不填）':''}`;
  $('#robot-key-link').hidden=!p.keyUrl;if(p.keyUrl)$('#robot-key-link').href=p.keyUrl;
  $('#robot-key-status').textContent=p.keyHint?`已保存 ${p.keyHint}（留空不修改）`:'未填写';
  $('#robot-key-clear').hidden=!p.keyHint;
}
// 模型下拉：服务商返回的全部模型（免费的标出来）+ 当前选中的（即使已下线也保留，方便看出来）。
let modelList=[],freeModels=new Set(),modelsTried=false,modelProvider='';
function setModelOptions(list,selected){
  const select=form.elements['ai.model'],value=selected??select.value,names=[...new Set([...list,value].filter(Boolean))];
  select.innerHTML=names.map(name=>`<option value="${escapeHtml(name)}">${escapeHtml(name)}${freeModels.has(name)?'（免费）':list.includes(name)?'':'（不在列表里）'}</option>`).join('');
  select.value=value;
}
async function loadModels(report=true){
  const note=$('#robot-models-note'),button=$('#robot-models-refresh'),p=providerInfo(robot.config.ai.provider);
  button.disabled=true;note.textContent=`正在读取 ${p?.name||''} 的模型列表…`;
  try{
    const result=await robotApi({action:'models'});
    modelList=result.models;freeModels=new Set(result.free||[]);
    setModelOptions(modelList);
    const shown=modelList.slice(0,8).join('、');
    note.textContent=`可用 ${modelList.length} 个模型${freeModels.size?`，其中 ${freeModels.size} 个免费（排在最前面）`:''}：${shown}${modelList.length>8?' 等':''}`;
    if(report)toast('模型列表已更新');
  }catch(error){note.textContent=`读取模型列表失败：${error.message}`;if(report)toast(error.message,true);}
  finally{button.disabled=false;}
}
// —— 直播场景：在页面上编辑草稿，点「保存场景」才生效；表情直接用已保存的那份 ——
// —— 功能开关：在页面最上面，点一下马上存，不跟着下面的设置表单（表单保存时也不带这些开关）——
const featureBox=$('#robot-features'),featureBusy=new Set();
// 其他直播间的机器人还要「其他直播间」的授权。
const robotAllows=id=>licenseAllows(id)&&(currentRoom==='main'||licenseAllows('robot.rooms'));
// —— 连麦查对手：功能面板里的勾选项和话术，改了马上保存 ——
let pkStamp='',pkBusy=false;
function renderPk(){
  const p=robot.config.pk,stamp=JSON.stringify([p,robot.pk_fields,pkBusy,currentRoom]),g=robot.pk_guests;
  $('#robot-pk-state').textContent=robot.platform!=='bilibili'?'只支持 B站':!p.enabled?'没打开（在上面打开「连麦查对手」）':!robot.config.enabled?'机器人没开':g?`连麦中（${g.rivals.filter(Boolean).join('、')||'对面'}）：名单 ${g.count} 人，已欢迎串门 ${g.greeted} 人`:'开着：一连麦就查';
  $('#robot-pk-panel').classList.toggle('on',p.enabled);
  if(stamp===pkStamp)return;pkStamp=stamp;
  $('#robot-pk-fields').innerHTML=(robot.pk_fields||[]).map(f=>`<label class="robot-pk-field"><input type="checkbox" value="${escapeHtml(f.id)}" ${p.fields.includes(f.id)?'checked':''} ${pkBusy?'disabled':''}><span>${escapeHtml(f.name)}</span></label>`).join('');
  for(const [id,value] of [['#robot-pk-template',p.template],['#robot-pk-keyword',p.keyword],['#robot-pk-visit-template',p.visit_template]])if(document.activeElement!==$(id))$(id).value=value;
  $('#robot-pk-ask').checked=p.ask;$('#robot-pk-keyword').disabled=!p.ask;
  $('#robot-pk-visit').checked=p.visit;$('#robot-pk-visit-template').disabled=!p.visit;
}
async function savePk(change,done){
  if(pkBusy||!robot)return;
  pkBusy=true;renderPk();
  try{const result=await robotApi({action:'configure',config:{pk:change}});if(result.state)render(result.state);if(done)toast(done);}
  catch(error){toast(error.message,true);}
  finally{pkBusy=false;pkStamp='';if(robot)renderPk();}
}
$('#robot-pk-fields').addEventListener('change',()=>savePk({fields:[...$('#robot-pk-fields').querySelectorAll('input:checked')].map(input=>input.value)}));
$('#robot-pk-visit').addEventListener('change',event=>savePk({visit:event.target.checked},event.target.checked?'对面观众来了会说来串门':'已关掉串门欢迎'));
$('#robot-pk-ask').addEventListener('change',event=>savePk({ask:event.target.checked},event.target.checked?'主播和房管发口令就能查了':'已关掉口令查询'));
for(const [id,key] of [['#robot-pk-template','template'],['#robot-pk-keyword','keyword'],['#robot-pk-visit-template','visit_template']])$(id).addEventListener('change',event=>savePk({[key]:event.target.value.trim()},'已保存'));
function renderFeatures(){
  let on=0;
  for(const input of featureBox.querySelectorAll('[data-feature]')){
    const key=input.dataset.feature,busy=featureBusy.has(key),off=key==='entrance'&&robot.can_entrance===false,locked=!robotAllows(`robot.${key}`);
    if(!busy)input.checked=!!robot.config[key]?.enabled&&!locked;
    input.disabled=busy||off||locked;
    const item=input.closest('.robot-feature');item.classList.toggle('unavailable',off);item.classList.toggle('locked',locked);item.title=locked?'需要授权，点一下去激活':off?'专属进场视频只在主直播间可用':'';
    if(input.checked&&!off)on++;
  }
  $('#robot-features-count').textContent=on?`开了 ${on} 个`:'全部关着';
  $('#robot-features-count').classList.toggle('on',on>0);
  for(const tag of document.querySelectorAll('#robot-view [data-off]'))tag.hidden=!!robot.config[tag.dataset.off]?.enabled;
  renderPersona();
}
featureBox.addEventListener('click',event=>{const item=event.target.closest('.robot-feature.locked');if(item){event.preventDefault();openLicense();}});
featureBox.addEventListener('change',async event=>{
  const input=event.target.closest('[data-feature]');if(!input||!robot)return;
  const key=input.dataset.feature,enabled=input.checked,name=input.closest('.robot-feature').querySelector('b').textContent;
  featureBusy.add(key);input.disabled=true;
  try{const result=await robotApi({action:'configure',config:{[key]:{enabled}}});if(result.state)render(result.state);toast(`${name}已${enabled?'打开':'关闭'}`);}
  catch(error){input.checked=!enabled;toast(error.message,true);}
  finally{featureBusy.delete(key);if(robot)renderFeatures();}
});
// —— 专属进场视频（名单草稿跟着设置表单一起保存；视频用加班机的素材上传）——
let entranceDraft=[],recentStamp='';
// 这段在 run 定义之前就要挂上事件，用自己的出错提示。
function guard(work){return async event=>{try{await work(event);}catch(error){toast(error.message,true);}};}
function renderEntrance(){
  $('#robot-entrance-list').innerHTML=entranceDraft.length?entranceDraft.map((item,i)=>{
    const m=item.media;
    const extra=m?.kind==='video'?`<label><input type="checkbox" data-entrance-field="green_screen" ${m.green_screen!==false?'checked':''}>去绿幕</label>`:m?.kind==='image'?`<label><input type="number" data-entrance-field="seconds" min="0.1" max="120" step="0.1" value="${escapeHtml(String(m.duration))}" aria-label="图片显示几秒">秒</label>`:'';
    return `<div class="robot-tier robot-entrance" data-entrance="${i}">
      <div class="robot-entrance-head"><input data-entrance-field="uid" inputmode="numeric" maxlength="16" autocomplete="off" placeholder="UID" value="${escapeHtml(String(item.uid??''))}" aria-label="观众 UID"><input data-entrance-field="note" maxlength="30" autocomplete="off" placeholder="备注，比如：大哥" value="${escapeHtml(item.note||'')}" aria-label="备注"><button type="button" class="text-button" data-entrance-delete>删除</button></div>
      <div class="robot-entrance-media"><button type="button" class="text-button" data-entrance-pick>${m?'换一个':'选视频/图片'}</button><span title="${escapeHtml(m?.name||'')}">${escapeHtml(m?.name||'还没选')}</span>${extra}${m?'<button type="button" class="text-button" data-entrance-test>试播</button>':''}<input type="file" data-entrance-file accept=".png,.jpg,.jpeg,.gif,.webp,.mp4,.webm" hidden></div>
      ${m?.kind==='video'?`<div class="robot-entrance-volume"><span>音量</span><input type="range" data-entrance-field="volume" min="0" max="100" step="1" value="${item.volume??100}" aria-label="这个视频的音量"><output>${item.volume??100}%</output></div>`:''}
    </div>`;
  }).join(''):'<p class="lottery-help robot-entrance-empty">还没有人。点「加一个人」，或从下面最近进场的观众里选。</p>';
  $('#robot-entrance-add').disabled=entranceDraft.length>=50;
}
// 服务器上的名单变了：只是音量变了（拖滑块自动保存回来的）就原地改数字，不重画，正在拖的滑块不会断；别的变了才整个重画。
const entranceShape=list=>JSON.stringify(list.map(({volume,...x})=>({...x,uid:String(x.uid??'').trim()})));
function syncEntrance(){
  const list=robot.config.entrance.list;
  if(entranceShape(list)!==entranceShape(entranceDraft)){entranceDraft=structuredClone(list);renderEntrance();return;}
  list.forEach((x,i)=>{
    const slider=document.querySelector(`[data-entrance="${i}"] [data-entrance-field=volume]`);
    if(slider===document.activeElement&&volumeTimers.has(x.uid))return;
    entranceDraft[i].volume=x.volume;
    if(slider){slider.value=x.volume;slider.nextElementSibling.textContent=`${x.volume}%`;}
  });
}
function renderEntranceMute(){
  const muted=!!robot.config.entrance.muted,button=$('#robot-entrance-mute');
  button.textContent=muted?'已全部静音 · 点一下恢复':'一键全部静音';button.classList.toggle('on',muted);button.setAttribute('aria-pressed',String(muted));
  $('#robot-entrance-list').classList.toggle('all-muted',muted);
}
// 调音量：松手前也边拖边存（停 0.2 秒存一次），OBS 里正在播的进场视频马上跟着变。还没保存过的人先记在草稿里，随「保存机器人设置」一起存。
const volumeTimers=new Map();
function saveVolume(item){
  const uid=Number(item.uid),saved=robot.config.entrance.list.some(x=>x.uid===uid);
  if(!saved){dirty=true;note();return;}
  clearTimeout(volumeTimers.get(uid));
  volumeTimers.set(uid,setTimeout(async()=>{
    const volume=item.volume;
    try{const result=await robotApi({action:'entrance_volume',uid,volume});if(item.volume===volume){volumeTimers.delete(uid);if(result.state)render(result.state);}}
    catch(error){volumeTimers.delete(uid);toast(error.message,true);}
  },200));
}
$('#robot-entrance-mute').onclick=guard(async()=>{
  const muted=!robot.config.entrance.muted;
  await action({action:'entrance_volume',muted});
  toast(muted?'已全部静音':'已恢复音量');
});
$('#robot-entrance-copy').onclick=async()=>{
  const url=`${location.origin}/entrance/`;
  try{await navigator.clipboard.writeText(url);toast('专属进场视频画面地址已复制，直播软件使用 1280 × 720');}
  catch{$('#obs-url-value').value=url;$('#obs-url-dialog').showModal();$('#obs-url-value').select();}
};
// 外网地址走「公网只读访问」端口：本机 3181 只认本机，穿透出去也收不到推送，视频播不了。
$('#robot-entrance-copy-public').onclick=async()=>{
  let info;
  try{info=await api('/api/public-view');}catch(error){return toast(error.message,true);}
  if(!info.enabled)return toast('先在右上角「配置 → 公网只读访问」勾上开启并保存，内网穿透转发它的端口（默认 3190）',true);
  if(!info.running)return toast(`公网只读访问没开起来：${info.error||'未知错误'}`,true);
  if(!info.links.length)return toast('没找到可用地址，请在「配置 → 公网只读访问」填上外网地址',true);
  const url=new URL(info.links[0]);url.pathname='/entrance/';
  const text=url.href,tip=info.external?'外网进场视频地址已复制，直播软件使用 1280 × 720':'还没填外网地址，先复制了局域网地址；在「配置 → 公网只读访问」填上内网穿透的地址后，这里就复制外网地址';
  try{await navigator.clipboard.writeText(text);toast(tip,!info.external);}
  catch{$('#obs-url-value').value=text;$('#obs-url-dialog').showModal();$('#obs-url-value').select();}
};
function renderRecent(){
  const can=robot.can_entrance!==false;
  $('#robot-entrance-body').hidden=!can;$('#robot-entrance-off').hidden=can;
  const list=robot.recent_members||[],stamp=JSON.stringify(list);if(stamp===recentStamp)return;recentStamp=stamp;
  $('#robot-entrance-recent').innerHTML=`<option value="">${list.length?`最近进场的观众（${list.length}）`:'最近进场的观众（连上直播间后才有）'}</option>`+list.map(m=>`<option value="${m.uid}">${escapeHtml(m.name||'观众')} · UID ${m.uid}</option>`).join('');
  $('#robot-entrance-pick').disabled=!list.length;
}
function entranceRow(event){const row=event.target.closest('[data-entrance]');return row?[row,entranceDraft[Number(row.dataset.entrance)]]:[];}
$('#robot-entrance-list').addEventListener('input',event=>{
  const field=event.target.dataset.entranceField,[,item]=entranceRow(event);if(!field||!item)return;
  // 音量单独自动保存，不算「设置还没保存」。
  if(field==='volume'){event.stopPropagation();item.volume=Number(event.target.value);event.target.nextElementSibling.textContent=`${item.volume}%`;saveVolume(item);return;}
  if(field==='green_screen')item.media.green_screen=event.target.checked;
  else if(field==='seconds')item.media.duration=Number(event.target.value);
  else item[field]=event.target.value;
  dirty=true;note();
});
$('#robot-entrance-list').addEventListener('click',event=>{
  const button=event.target.closest('button');if(!button)return;
  const [row,item]=entranceRow(event);if(!item)return;
  if(button.hasAttribute('data-entrance-delete')){entranceDraft.splice(Number(row.dataset.entrance),1);dirty=true;note();renderEntrance();}
  else if(button.hasAttribute('data-entrance-pick'))row.querySelector('[data-entrance-file]').click();
  else if(button.hasAttribute('data-entrance-test'))guard(async()=>{
    if(dirty)throw new Error('先点「保存机器人设置」，再试播');
    await action({action:'entrance_test',uid:Number(item.uid)});toast('已在专属进场视频画面播放');
  })();
});
$('#robot-entrance-list').addEventListener('change',guard(async event=>{
  const input=event.target.closest('[data-entrance-file]');if(!input)return;
  const file=input.files[0],[row,item]=entranceRow(event);input.value='';if(!file||!item)return;
  const button=row.querySelector('[data-entrance-pick]');button.disabled=true;button.textContent='正在导入…';
  try{
    if(file.size>200*1024*1024)throw new Error('素材文件最大200MB');
    const response=await fetch(`/api/overtime/media?name=${encodeURIComponent(file.name)}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
    const media=await response.json();if(!response.ok)throw new Error(media.error||'素材导入失败');
    const duration=await probe(media);
    item.media={asset:media.asset,name:media.name,kind:media.kind,duration,green_screen:media.kind==='video'};
    dirty=true;note();toast('已导入，点「保存机器人设置」后生效');
  }finally{renderEntrance();}
}));
$('#robot-entrance-add').onclick=()=>{entranceDraft.push({uid:'',note:'',media:null});dirty=true;note();renderEntrance();};
function addEntrance(uid,name){
  if(!uid)throw new Error('先选一位观众');
  if(entranceDraft.some(x=>Number(x.uid)===uid))throw new Error(`「${name}」已经在名单里了`);
  if(entranceDraft.length>=50)throw new Error('名单最多 50 个人');
  entranceDraft.push({uid:String(uid),note:name,media:null});dirty=true;note();renderEntrance();
  toast(`已加入「${name}」（UID ${uid}），再给他选个视频`);
}
$('#robot-entrance-pick').onclick=guard(async()=>{
  const uid=Number($('#robot-entrance-recent').value),member=(robot.recent_members||[]).find(m=>m.uid===uid);
  if(!member)throw new Error('先在下拉里选一位观众');
  addEntrance(uid,member.name);
});
// —— 按昵称找 UID ——
const ago=time=>{const m=Math.max(0,Math.round((Date.now()-time)/60000));return m<1?'刚刚':m<60?`${m}分钟前`:m<1440?`${Math.round(m/60)}小时前`:`${Math.round(m/1440)}天前`;};
const fansText=n=>n>=10000?`${Math.round(n/1000)/10}万粉丝`:`${n}粉丝`;
function resultRow(user,detail){
  const listed=entranceDraft.some(x=>Number(x.uid)===user.uid);
  return `<li>${user.face?`<img src="${escapeHtml(user.face)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:'<i class="robot-result-face"></i>'}<div><strong>${escapeHtml(user.name)}</strong><span>UID ${user.uid} · ${escapeHtml(detail)}</span></div><button type="button" class="text-button" data-add-uid="${user.uid}" data-add-name="${escapeHtml(user.name)}" ${listed?'disabled':''}>${listed?'已在名单':'加入名单'}</button></li>`;
}
async function findUser(){
  const keyword=$('#robot-entrance-q').value.trim(),box=$('#robot-entrance-results'),button=$('#robot-entrance-find');
  if(!keyword)throw new Error('请填要找的昵称');
  button.disabled=true;box.hidden=false;box.innerHTML='<p class="lottery-help">正在找…</p>';
  try{
    const {users}=await robotApi({action:'find_user',keyword});
    const local=users.local.length?`<h3>来过你直播间的</h3><ul>${users.local.map(u=>resultRow(u,`上次来 ${ago(u.last_seen)}`)).join('')}</ul>`:'<p class="lottery-help">没来过你直播间的观众叫这个名字（只记从 v3.2 起进场、说话或送礼的人）。</p>';
    const online=users.error?`<p class="lottery-help robot-error">B站搜索失败：${escapeHtml(users.error)}</p>`:users.online.length?`<h3>B站搜索</h3><ul>${users.online.map(u=>resultRow(u,`Lv${u.level} · ${fansText(u.fans)}${u.sign?` · ${u.sign}`:''}`)).join('')}</ul>`:'<p class="lottery-help">B站也没搜到这个昵称。</p>';
    box.innerHTML=local+online;
  }catch(error){box.innerHTML=`<p class="lottery-help robot-error">${escapeHtml(error.message)}</p>`;throw error;}
  finally{button.disabled=false;}
}
$('#robot-entrance-find').onclick=guard(findUser);
// 搜索框在设置表单里：回车是搜索，不是保存设置。
$('#robot-entrance-q').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();guard(findUser)();}});
$('#robot-entrance-results').addEventListener('click',guard(async event=>{
  const button=event.target.closest('[data-add-uid]');if(!button)return;
  addEntrance(Number(button.dataset.addUid),button.dataset.addName);
  button.disabled=true;button.textContent='已在名单';
}));
// —— 感谢礼物分档（草稿跟着设置表单一起保存）——
let tiersDraft=[];
const yuanText=value=>String(Math.round(Number(value)*100)/100);
function renderTiers(){
  const container=$('#robot-tiers'),focused=document.activeElement?.closest?.('[data-tier-field]'),focus=focused&&{index:focused.closest('[data-tier]').dataset.tier,field:focused.dataset.tierField,start:focused.selectionStart,end:focused.selectionEnd};
  container.innerHTML=tiersDraft.map((t,i)=>`<div class="robot-tier" data-tier="${i}">
      <div class="robot-tier-head"><label><input type="number" data-tier-field="min" min="0" max="100000" step="0.1" value="${escapeHtml(String(t.min))}" aria-label="这一档从多少元起（含）">元</label><span class="robot-tier-to">到</span><label><input type="number" data-tier-field="max" min="0" max="100000" step="0.1" value="${t.max===null||t.max===undefined?'':escapeHtml(String(t.max))}" placeholder="不封顶" aria-label="这一档到多少元为止（不含），空着就是不封顶">元</label><span class="robot-tier-range"></span><button type="button" class="text-button" data-tier-delete ${tiersDraft.length<=1?'disabled':''}>删除</button></div>
      <textarea data-tier-field="lines" rows="2" maxlength="600" aria-label="这一档的感谢话术" placeholder="${t.use_ai?'AI 现写时可留空；填了会当作风格参考，AI 出错时也用它':'每行一句，随机挑，比如：谢谢{user}送的{gift}×{count}'}">${escapeHtml(t.lines)}</textarea>
      <div class="robot-scene-ai"><label><input type="checkbox" data-tier-field="use_ai" ${t.use_ai?'checked':''}>AI 现写</label><button type="button" class="text-button" data-tier-ai-lines ${pending?'disabled':''}>AI 写几句</button></div>
      <input class="robot-tier-style" data-tier-field="ai_style" maxlength="100" autocomplete="off" value="${escapeHtml(t.ai_style||'')}" placeholder="AI 写这一档时的要求（可不填），比如：阴阳怪气地谢，嫌礼物小" aria-label="AI 写这一档时的要求">
    </div>`).join('');
  if(focus){const el=container.querySelector(`[data-tier="${focus.index}"] [data-tier-field="${focus.field}"]`);if(el){el.focus();try{el.setSelectionRange(focus.start,focus.end);}catch{}}}
  $('#robot-tier-add').disabled=tiersDraft.length>=8;
}
let scenesDraft=null,scenesDirty=false,scenesStamp='';
function renderScenes(){
  // 场景全删光时已保存的列表是空的，草稿也要变成 []（不能留着 null，不然渲染和保存都会报错）。
  if(!scenesDraft||!scenesDirty&&JSON.stringify(robot.config.live_scenes.map(({emoticons,...s})=>s))!==JSON.stringify(scenesDraft.map(({emoticons,...s})=>s)))scenesDraft=structuredClone(robot.config.live_scenes||[]);
  const active=robot.active_scene,next=JSON.stringify([scenesDraft,robot.config.live_scenes.map(s=>[s.id,s.emoticons]),active,scenesDirty,pending]);
  if(next===scenesStamp)return;scenesStamp=next;
  const container=$('#robot-scenes'),focused=document.activeElement?.closest?.('[data-scene-field]'),focus=focused&&{id:focused.closest('[data-scene]').dataset.scene,field:focused.dataset.sceneField,start:focused.selectionStart,end:focused.selectionEnd};
  container.innerHTML=scenesDraft.length?scenesDraft.map(s=>{
    const saved=robot.config.live_scenes.find(x=>x.id===s.id),running=active?.id===s.id,emos=saved?.emoticons||[];
    return `<div class="robot-scene${running?' running':''}" data-scene="${escapeHtml(s.id)}">
      <div class="robot-scene-head"><input data-scene-field="name" maxlength="12" value="${escapeHtml(s.name)}" aria-label="场景名字" placeholder="场景名字"><label>每<input data-scene-field="interval_seconds" type="number" min="10" max="600" step="5" value="${s.interval_seconds}" aria-label="发送间隔（秒）">秒一次</label>
      <button type="button" class="button ${running?'dark-button':'white-button'}" data-scene-toggle ${pending||!saved?'disabled':''}>${running?'停止':'开始'}</button></div>
      ${running?`<p class="robot-scene-live">● 进行中 · 已发 ${active.sent} 条</p>`:''}
      <textarea data-scene-field="lines" rows="3" maxlength="600" placeholder="${s.use_ai?'AI 现编时可留空；填了会当作风格参考，AI 出错时也用它':'应援话术，每行一句，随机发；不填就只发表情'}" aria-label="应援话术">${escapeHtml(s.lines)}</textarea>
      <div class="robot-scene-ai"><label><input type="checkbox" data-scene-field="use_ai" ${s.use_ai?'checked':''}>AI 现编话术（每次让模型现写一句，按语气配场景表情）</label><button type="button" class="text-button" data-scene-ai-lines ${pending?'disabled':''}>AI 写几句</button></div>
      <div class="robot-scene-foot"><span class="robot-scene-emos">${emos.length?emos.map(emoImage).join(''):`<em>${saved?'还没配表情，会用「通用」组':'保存后才能配表情'}</em>`}</span><span><button type="button" class="text-button" data-scene-emo ${saved?'':'disabled'}>配表情</button><button type="button" class="text-button" data-scene-delete>删除</button></span></div>
    </div>`;}).join(''):'<p class="lottery-empty">还没有场景，点「新增场景」。</p>';
  if(focus){const el=container.querySelector(`[data-scene="${CSS.escape(focus.id)}"] [data-scene-field="${focus.field}"]`);if(el){el.focus();try{el.setSelectionRange(focus.start,focus.end);}catch{}}}
  $('#robot-scenes-save').disabled=pending||!scenesDirty;
  $('#robot-scenes-note').textContent=scenesDirty?'场景还没保存':'';
  $('#robot-scene-add').disabled=scenesDraft.length>=8;
}
function renderCue(){
  const cue=robot.cue;if(!cue)return;
  const ago=time=>{const minutes=Math.max(0,Math.round((Date.now()-time)/60000));return minutes?`${minutes} 分钟前`:'刚刚';};
  const names=cue.waiting.slice(0,5).map(v=>`${v.name}（${ago(v.entered_at)}进场）`).join('、');
  $('#robot-cue-status').textContent=!cue.tracked?'还没记录到观众进场。连上直播间后，进场的观众会出现在这里。':`房间里大约有 ${cue.present_count} 位观众可以随机点名，其中 ${cue.waiting_count} 位进场后还没说过话${names?`：${names}${cue.waiting_count>5?' 等':''}`:''}。${cue.last_at?` 上次点名 ${stamp(cue.last_at)}。`:''}`;
  $('#robot-cue-random').disabled=pending||!cue.present_count;
}
// 情景表情组：与服务端 EMOTICON_SLOTS / EMOTICON_FALLBACK 一致。
const SLOTS={default:'通用',welcome:'欢迎进场',gift:'谢礼物',gift_big:'谢大礼物',guard:'谢大航海',follow:'谢关注',query_profit:'盲盒 · 赚了',query_loss:'盲盒 · 亏了',query_empty:'盲盒 · 没记录',ai:'AI 回复',cue:'点名冒泡'};
const FALLBACK={gift_big:['gift'],guard:['gift_big','gift']};
let emoticons=[],slotStamp='';
const emoImage=e=>e?.url?`<img src="${escapeHtml(e.url)}" alt="${escapeHtml(e.name)}" loading="lazy">`:'';
const target=()=>$('#robot-emo-target').value;
// 「live:编号」是直播场景的表情组，其余是固定情景。
const liveScene=slot=>slot?.startsWith('live:')?robot.config.live_scenes.find(s=>s.id===slot.slice(5)):null;
const poolOf=slot=>(slot?.startsWith('live:')?liveScene(slot)?.emoticons:robot.config.emoticons?.[slot])||[];
const slotLabel=slot=>slot?.startsWith('live:')?`场景 · ${liveScene(slot)?.name||''}`:SLOTS[slot];
function usedSlot(slot){for(const s of [slot,...(FALLBACK[slot]||[]),'default'])if(robot.config.emoticons?.[s]?.length)return s;return null;}
// 编辑下拉里加上各个直播场景。
let sceneOptionStamp='';
function renderSceneOptions(){
  const next=JSON.stringify(robot.config.live_scenes.map(s=>[s.id,s.name]));if(next===sceneOptionStamp)return;sceneOptionStamp=next;
  const select=$('#robot-emo-target'),value=select.value;
  select.querySelectorAll('[data-live-option]').forEach(option=>option.remove());
  const send=select.querySelector('option[value="send"]');
  for(const s of robot.config.live_scenes){const option=document.createElement('option');option.value='live:'+s.id;option.textContent=`场景 · ${s.name}`;option.dataset.liveOption='';select.insertBefore(option,send);}
  select.value=[...select.options].some(o=>o.value===value)?value:'default';
}
function renderSlots(){
  renderSceneOptions();
  const current=target(),next=JSON.stringify([robot.config.emoticons,robot.config.live_scenes,robot.platform,current]);if(next===slotStamp)return;slotStamp=next;
  $('#robot-emo-slots').innerHTML=Object.entries(SLOTS).map(([slot,label])=>{
    const pool=robot.config.emoticons?.[slot]||[],used=usedSlot(slot);
    const body=pool.length?pool.map(e=>`<button type="button" class="robot-emo-chip" data-emo-remove="${slot}" data-unique="${escapeHtml(e.unique)}" title="移除「${escapeHtml(e.name)}」">${emoImage(e)}</button>`).join(''):`<em class="muted-emo">${used?`没配，用「${SLOTS[used]}」`:'不发表情'}</em>`;
    return `<div class="robot-emo-slot${slot===current?' active':''}" data-emo-slot="${slot}"><span>${label}<b>${pool.length||''}</b></span><div>${body}</div></div>`;
  }).join('');
  const hint=current==='send'?'点下面的表情会直接发到直播间。':`正在编辑「${slotLabel(current)}」：点下面的表情加入这一组，再点一次移出；${current.startsWith('live:')?'已选的表情显示在「直播场景」里。':'点上面已选的小图也能移出。'}`;
  $('#robot-emo-hint').textContent=hint;
  if(emoticons.length)renderGrid();
}
function renderGrid(){
  const picked=new Set((robot?poolOf(target()):[]).map(e=>e.unique));
  $('#robot-emo-grid').innerHTML=emoticons.length?emoticons.map((pkg,p)=>`<div class="robot-emo-pkg"><h3>${escapeHtml(pkg.name)}</h3><div>${pkg.items.map((e,i)=>`<button type="button" class="robot-emo${picked.has(e.unique)?' picked':''}" data-emo="${p}:${i}" title="${escapeHtml(e.name)}${e.usable?'':`（${escapeHtml(e.lock||'暂不可用')}）`}" aria-pressed="${picked.has(e.unique)}" ${e.usable?'':'disabled'}>${emoImage(e)}</button>`).join('')}</div></div>`).join(''):'<p class="lottery-empty">这个直播间没有可用的表情。</p>';
}
const stamp=time=>new Date(time).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
function renderImport(){
  const s=robot.import,meta=robot.imported,running=s?.status==='running',bili=robot.platform==='bilibili';
  $('#robot-import').textContent=running?'停止补录':'补录历史盲盒';
  $('#robot-import').disabled=pending||!bili;$('#robot-probe').disabled=pending||running||!bili;$('#robot-import-days').disabled=running;
  const shortage=box=>box?`另有 ${box} 条流水只记了盲盒本身、看不出开出了什么，没有计入。`:'';
  let text;
  if(!bili)text='礼物流水补录只支持 B 站。';
  else if(running)text=`正在补录：${s.done}/${s.days} 天（${s.day||'今天'}），读到 ${s.rows} 条流水，找到 ${s.found} 个盲盒…`;
  else if(s?.status==='failed')text=`补录失败：${s.error}。已有记录没有改动。`;
  else if(s?.status==='cancelled')text='已停止补录，已有记录没有改动。';
  else if(s?.status==='done')text=s.found?`补录完成：读了 ${s.days} 天共 ${s.rows} 条流水，补上 ${meta?.users||0} 位观众的 ${s.found} 个盲盒。${shortage(s.box_only)}`:s.box_only?`流水里的 ${s.box_only} 条盲盒只记了盲盒本身，看不到开出了什么，算不了盈亏，所以没有补录。`:`读了 ${s.days} 天共 ${s.rows} 条流水，没有找到盲盒。`;
  else if(robot.blind_csv)text=`记录是 ${stamp(robot.blind_csv.at)} 从 CSV 导入的（${robot.blind_csv.users} 位观众），里面已经包含补录过的数，所以不能再补录（会重复算）。要重新补录，请先清空记录。`;
  else if(meta)text=`上次补录 ${stamp(meta.at)}：近 ${meta.days} 天，${meta.users} 位观众 ${meta.found} 个盲盒。${shortage(meta.box_only)}`;
  else text='用主播本人的 B 站账号读取后台「礼物流水」，补上机器人开始记账之前的盲盒（B站只保留近 180 天）。';
  if(robot.blind_csv&&!running)$('#robot-import').disabled=true;
  if(bili&&robot.live_since&&!running&&!robot.blind_csv)text+=` 实时记账从 ${stamp(robot.live_since)} 开始，补录只取这之前的流水，不会重复。`;
  $('#robot-import-status').textContent=text;
}
function showProbe(probe){
  const box=$('#robot-probe-result');box.hidden=false;
  const verdict=!probe.rows?'近 7 天的礼物流水都是空的。请确认登录的是主播本人的账号，或者等有礼物后再试。':probe.parsed?`能认出盲盒开出的礼物（${probe.date} 有 ${probe.parsed} 条），可以补录。`:probe.box_only?`流水只记了盲盒本身（${probe.date} 有 ${probe.box_only} 条），看不出开出了什么，补录后算不了盈亏。`:probe.blind_rows?`${probe.date} 有 ${probe.blind_rows} 条流水提到盲盒，但没认出格式，请把下面的内容发给开发者。`:`${probe.date} 的 ${probe.rows} 条流水里没有盲盒。可以换个有人开盲盒的日子再看。`;
  box.innerHTML=`<strong>${escapeHtml(verdict)}</strong><span>流水字段：${escapeHtml(probe.keys.join('、')||'无')}</span>${probe.samples.length?`<pre>${escapeHtml(JSON.stringify(probe.samples,null,2))}</pre>`:''}`;
}
function renderBlind(){
  const query=$('#robot-blind-search').value.trim(),list=robot.blindbox.filter(r=>!query||r.name.includes(query));
  const stamp=JSON.stringify([robot.blindbox,query]);if(stamp===blindStamp)return;blindStamp=stamp;
  $('#robot-blind-count').textContent=robot.blindbox.length;
  $('#robot-blind-export').href=`/api/robot/blindbox/export?room=${encodeURIComponent(currentRoom)}`;
  $('#robot-blind').innerHTML=list.length?`<table><thead><tr><th>观众</th><th>盲盒</th><th>投入</th><th>开出</th><th>盈亏</th><th>今天</th></tr></thead><tbody>${list.map(r=>{const diff=r.value-r.cost,today=r.today;return `<tr title="${escapeHtml(r.recent.map(x=>`${x.box}→${x.gift}×${x.count}`).join('\n'))}"><td>${escapeHtml(r.name)}</td><td>${r.count}</td><td>¥${yuan(r.cost)}</td><td>¥${yuan(r.value)}</td><td class="${diff>0?'up':diff<0?'down':''}">${diff>0?'+':diff<0?'-':''}¥${yuan(Math.abs(diff))}</td><td>${today?`${today.count}个 ${today.value-today.cost>=0?'+':'-'}¥${yuan(Math.abs(today.value-today.cost))}`:'—'}</td></tr>`;}).join('')}</tbody></table>`:`<p class="lottery-empty">${query?'没有找到这位观众。':'还没有盲盒记录。'}</p>`;
}
async function action(input){
  pending=true;render();
  try{const result=await robotApi(input);if(result.state)render(result.state);return result;}
  finally{pending=false;render();}
}
const run=work=>async event=>{event?.preventDefault();try{await work(event);}catch(error){toast(error.message,true);}};
form.addEventListener('input',()=>{dirty=true;note();});
// 人设卡片在页面左上方（不在右边的设置表单里），用 form 属性归到同一张表单，改动一样算「还没保存」。
for(const el of document.querySelectorAll('[form="robot-settings"]'))el.addEventListener('input',()=>{dirty=true;note();renderPersona();});
function renderPersona(){
  const persona=form.elements['ai.persona'],ai=robot?.config?.ai;
  $('#robot-persona-count').textContent=`${persona.value.length} / 2000`;
  $('#robot-persona-note').textContent=!ai?'':!ai.enabled?'「AI 聊天」还没打开：开了以后机器人才会按这个人设现编回复。':robot.aiReady?'AI 已就绪，机器人会按这个人设说话。':`还没填 ${robot.providers?.find(p=>p.id===ai.provider)?.name||'AI 服务商'} 的 API Key，到右边「AI 聊天」里填。`;
}
form.addEventListener('submit',run(async()=>{
  const key=form.elements.ai_key.value.trim(),provider=$('#robot-provider').value;
  if(key){await action({action:'set_key',provider,key});form.elements.ai_key.value='';}
  await action({action:'configure',config:readForm()});
  dirty=false;configStamp='';render();toast('机器人设置已保存');
  if(key||!modelList.length&&robot.aiReady){modelsTried=true;loadModels(false);}
}));
$('#robot-tiers').addEventListener('input',event=>{
  const field=event.target.closest('[data-tier-field]');if(!field)return;
  const tier=tiersDraft[Number(field.closest('[data-tier]').dataset.tier)];if(!tier)return;
  tier[field.dataset.tierField]=field.type==='checkbox'?field.checked:field.value;
  dirty=true;note();
  if(field.type==='checkbox'||field.dataset.tierField==='min')renderTiers();
});
const tierClick=run(async event=>{
  const row=event.target.closest('[data-tier]');if(!row)return;
  const index=Number(row.dataset.tier),tier=tiersDraft[index];if(!tier)return;
  if(event.target.closest('[data-tier-delete]')){tiersDraft.splice(index,1);dirty=true;note();renderTiers();return;}
  if(event.target.closest('[data-tier-ai-lines]')){
    const max=tier.max===null||tier.max===undefined||String(tier.max).trim()===''?null:Number(tier.max);
    const {lines}=await action({action:'gift_lines',min:Number(tier.min)||0,max,style:String(tier.ai_style||'').trim()});
    // 接在已有话术后面，去重，最多 10 行。
    tier.lines=[...new Set([...String(tier.lines).split(/\r?\n/).map(x=>x.trim()).filter(Boolean),...lines])].slice(0,10).join('\n');
    dirty=true;note();renderTiers();toast(`AI 写了 ${lines.length} 句，看看合适就保存机器人设置`);
  }
});
// 只接管按钮点击；勾选框要保留默认行为（run 会 preventDefault）。
$('#robot-tiers').addEventListener('click',event=>{if(event.target.closest('button'))tierClick(event);});
$('#robot-tier-add').onclick=()=>{
  // 新的一档接在最高一档后面：原来不封顶的最高档改成到新档的起点为止。
  const top=tiersDraft.reduce((a,t)=>!a||(Number(t.min)||0)>(Number(a.min)||0)?t:a,null),open=top&&(top.max===null||top.max===undefined||String(top.max).trim()==='');
  const start=top?(open?((Number(top.min)||0)?(Number(top.min)||0)*10:10):Number(top.max)):0;
  if(open)top.max=start;
  tiersDraft.push({min:start,max:null,lines:'感谢{user}送的{gift}×{count}！',use_ai:false});dirty=true;note();renderTiers();
};
// 换服务商：先把服务商存下来（模型先用这家的推荐），再读这家的模型列表。
$('#robot-provider').addEventListener('change',run(async()=>{
  const p=providerInfo($('#robot-provider').value);renderProvider();
  if(p.id==='custom'&&!form.elements['ai.base_url'].value.trim()){$('#robot-models-note').textContent='填好服务地址后点「保存机器人设置」，再刷新模型列表。';return;}
  const model=p.models[0]||form.elements['ai.model'].value;
  await action({action:'configure',config:{ai:{provider:p.id,model,base_url:p.editableBase?form.elements['ai.base_url'].value.trim():''}}});
  modelProvider=p.id;modelList=p.models;freeModels=new Set(p.free_models);setModelOptions(modelList,model);
  if(robot.aiReady){modelsTried=true;await loadModels(false);}
  else $('#robot-models-note').textContent=`填好 ${p.name} 的 API Key 后点「保存机器人设置」，会自动读取模型列表。`;
}));
$('#robot-scenes').addEventListener('input',event=>{
  const field=event.target.closest('[data-scene-field]');if(!field)return;
  const scene=scenesDraft.find(s=>s.id===field.closest('[data-scene]').dataset.scene);if(!scene)return;
  scene[field.dataset.sceneField]=field.type==='checkbox'?field.checked:field.type==='number'?Number(field.value):field.value;
  scenesDirty=true;
  if(field.type==='checkbox'){scenesStamp='';renderScenes();}$('#robot-scenes-save').disabled=false;$('#robot-scenes-note').textContent='场景还没保存';
});
const sceneClick=run(async event=>{
  const row=event.target.closest('[data-scene]');if(!row)return;
  const id=row.dataset.scene;
  if(event.target.closest('[data-scene-delete]')){scenesDraft=scenesDraft.filter(s=>s.id!==id);scenesDirty=true;scenesStamp='';renderScenes();return;}
  if(event.target.closest('[data-scene-ai-lines]')){
    const scene=scenesDraft.find(s=>s.id===id);if(!scene)return;
    const {lines}=await action({action:'scene_lines',name:scene.name});
    // 接在已有话术后面，去重，最多 10 行。
    const merged=[...new Set([...scene.lines.split(/\r?\n/).map(x=>x.trim()).filter(Boolean),...lines])].slice(0,10);
    scene.lines=merged.join('\n');scenesDirty=true;scenesStamp='';renderScenes();
    toast(`AI 写了 ${lines.length} 句，看看合适就保存场景`);return;
  }
  if(event.target.closest('[data-scene-emo]')){$('#robot-emo-target').value='live:'+id;slotStamp='';renderSlots();$('#robot-emo-target').scrollIntoView({block:'center',behavior:'smooth'});return;}
  if(event.target.closest('[data-scene-toggle]')){
    if(robot.active_scene?.id===id){await action({action:'scene_stop'});toast('场景已停止');return;}
    if(scenesDirty)throw new Error('请先保存场景');
    await action({action:'scene_start',id});toast(`「${robot.config.live_scenes.find(s=>s.id===id)?.name}」开始了`);
  }
});
// 只接管按钮点击；勾选框等要保留默认行为（run 会 preventDefault）。
$('#robot-scenes').addEventListener('click',event=>{if(event.target.closest('button'))sceneClick(event);});
$('#robot-scene-add').onclick=()=>{scenesDraft.push({id:'s-'+Date.now().toString(36),name:'新场景',lines:'',interval_seconds:40,emoticons:[]});scenesDirty=true;scenesStamp='';renderScenes();};
$('#robot-scenes-save').onclick=run(async()=>{
  // 表情以已保存的为准，避免编辑草稿时覆盖刚配好的表情。
  const scenes=(scenesDraft||[]).map(s=>({...s,emoticons:robot.config.live_scenes.find(x=>x.id===s.id)?.emoticons||[]}));
  await action({action:'save_scenes',scenes});scenesDirty=false;scenesDraft=null;scenesStamp='';render();toast('直播场景已保存');
});
$('#robot-cue-random').onclick=run(async()=>{
  if(dirty)throw new Error('请先保存机器人设置');
  const {picked}=await action({action:'cue_random'});
  toast(`随机点到了「${picked}」，结果见发言记录`);
});
$('#robot-models-refresh').onclick=event=>{event.preventDefault();loadModels();};
$('#robot-key-clear').onclick=run(async()=>{const p=providerInfo($('#robot-provider').value);await action({action:'set_key',provider:p.id,key:''});toast(`${p.name} 的 Key 已清除`);});
$('#robot-toggle').onclick=run(async()=>{
  if(!robot.config.enabled&&!robotAllows('robot'))return openLicense();
  if(dirty)throw new Error('请先保存机器人设置');
  const enabled=!robot.config.enabled;
  await action({action:'toggle',enabled});
  toast(enabled?'机器人已启动':'机器人已停止');
});
$('#robot-clear-log').onclick=run(()=>action({action:'clear_log'}));
$('#robot-clear-blind').onclick=run(async()=>{if(!confirm('清空当前平台的全部盲盒记录？此操作不能撤销。'))return;await action({action:'clear_blindbox'});toast('盲盒记录已清空');});
$('#robot-blind-search').addEventListener('input',()=>robot&&renderBlind());
// 导入 CSV：Excel「另存为 CSV」常是 GBK 编码，不是 UTF-8 就按 GBK 读。
$('#robot-blind-import').onclick=()=>$('#robot-blind-file').click();
$('#robot-blind-file').addEventListener('change',run(async event=>{
  const file=event.target.files[0];event.target.value='';if(!file||!robot)return;
  if(file.size>5*1024*1024)throw new Error('CSV 文件最大 5MB');
  const bytes=await file.arrayBuffer();
  let csv;try{csv=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{csv=new TextDecoder('gbk').decode(bytes);}
  const lines=csv.split(/\r?\n/).filter(line=>line.trim()).length-1;
  if(!confirm(`用「${file.name}」（约 ${Math.max(0,lines)} 行）覆盖${robot.platform==='douyin'?'抖音':'B站'}的全部盲盒记录？\n现在的记录会被替换，建议先点「导出 CSV」备份一份。`))return;
  const button=$('#robot-blind-import');button.disabled=true;
  try{
    const result=await api('/api/robot/blindbox/import',{room:currentRoom,csv});
    if(result.state)render(result.state);
    toast(`已导入 ${result.users} 位观众的盲盒记录`);
  }finally{button.disabled=false;}
}));
$('#robot-import').onclick=run(async()=>{
  if(robot.import?.status==='running'){await action({action:'cancel_import'});return;}
  const days=Number($('#robot-import-days').value);
  if(!confirm(`用当前登录的 B 站账号读取近 ${days} 天的礼物流水并补录盲盒？\n需要登录主播本人的账号；每天要请求一次，${days} 天大约需要 ${Math.ceil(days*0.9/60)} 分钟。`))return;
  await action({action:'import_history',days});
});
$('#robot-emo-load').onclick=run(async()=>{
  const button=$('#robot-emo-load');button.disabled=true;button.textContent='读取中…';
  try{emoticons=(await robotApi({action:'emoticons'})).emoticons;renderGrid();}
  finally{button.disabled=false;button.textContent='重新读取';}
});
$('#robot-emo-grid').onclick=run(async event=>{
  const button=event.target.closest('[data-emo]');if(!button||button.disabled)return;
  const [p,i]=button.dataset.emo.split(':').map(Number),e=emoticons[p]?.items[i];if(!e)return;
  const emoticon={unique:e.unique,name:e.name,url:e.url},slot=target();
  if(slot==='send'){await action({action:'say',emoticon});toast(`已加入发言队列：${e.name}`);return;}
  const had=poolOf(slot).some(x=>x.unique===e.unique);
  await action({action:'toggle_emoticon',slot,emoticon});
  toast(had?`已从「${slotLabel(slot)}」移出「${e.name}」`:`「${slotLabel(slot)}」加入「${e.name}」`);
});
$('#robot-emo-slots').onclick=run(async event=>{
  const chip=event.target.closest('[data-emo-remove]');
  if(chip){const slot=chip.dataset.emoRemove,e=(robot.config.emoticons?.[slot]||[]).find(x=>x.unique===chip.dataset.unique);if(e)await action({action:'toggle_emoticon',slot,emoticon:e});return;}
  const row=event.target.closest('[data-emo-slot]');
  if(row){$('#robot-emo-target').value=row.dataset.emoSlot;slotStamp='';renderSlots();}
});
$('#robot-emo-target').addEventListener('change',()=>{slotStamp='';renderSlots();});
$('#robot-probe').onclick=run(async()=>{
  const button=$('#robot-probe');button.textContent='检查中…';
  try{showProbe((await action({action:'probe_stream'})).probe);}
  finally{button.textContent='先检查流水';}
});
$('#robot-like-form').addEventListener('submit',run(async event=>{
  const count=Number(event.target.elements.count.value);
  if(!Number.isInteger(count)||count<1||count>1000)throw new Error('点赞次数要在1～1000之间');
  const result=await action({action:'like',count});
  toast(`点了 ${result.liked} 个赞`);
}));
testForm.addEventListener('submit',run(async()=>{
  const mode=testForm.elements.mode.value,user=testForm.elements.user.value.trim()||'测试观众',text=testForm.elements.text.value.trim();
  const output=$('#robot-test-result'),button=testForm.querySelector('button');
  if(!['blindbox','today_blindbox','pk'].includes(mode)&&!text)throw new Error('请填写内容');
  button.disabled=true;output.hidden=false;output.textContent=mode==='ai'?'DeepSeek 思考中…':'处理中…';
  try{
    if(mode==='say'){await action({action:'say',text});output.textContent='已加入发言队列，结果见发言记录。';}
    else if(mode==='gift'){
      const value=Number(text);if(!Number.isFinite(value)||value<0)throw new Error('请填礼物金额（元），比如 52');
      const result=await action({action:'test_gift',user,value});output.textContent=result.reply;
    }
    else{const result=await action({action:mode==='ai'?'test':mode==='pk'?'test_pk':mode==='today_blindbox'?'test_today_blindbox':'test_blindbox',user,text});output.textContent=result.reply;}
  }catch(error){output.textContent=error.message;throw error;}
  finally{button.disabled=false;}
}));
testForm.elements.mode.addEventListener('change',()=>{const mode=testForm.elements.mode.value;testForm.elements.text.placeholder=mode==='gift'?'礼物总金额（元），比如 52；按已保存的分档':mode==='blindbox'?'填上面的观众昵称即可，这里可不填':mode==='today_blindbox'?'不用填，按今天的记账总结':mode==='pk'?'不填就查现在连麦的对象；也可以填一个房间号试试':mode==='say'?'要发到直播间的弹幕':'比如：主播今天吃什么？';});
addEventListener('robot-state',event=>render(event.detail));
addEventListener('license-state',()=>{if(robot)render();});
addEventListener('console-state',note);
async function load(){const room=currentRoom,state=await api(`/api/robot/state?room=${encodeURIComponent(room)}`);if(room===currentRoom)render({...state,room});}
// —— 多直播间：顶部的直播间标签 ——
const ROOM_STATUS={connected:'已连接',connecting:'连接中',reconnecting:'重连中',error:'连接失败',disconnected:'未连接'};
const roomShort=room=>String(room||'').match(/(\d+)\D*$/)?.[1]||'';
function roomLabel(r){return r.main?'主直播间':r.title||`房间 ${roomShort(r.room)||r.room}`;}
function renderRooms(){
  const box=$('#robot-rooms');if(!box)return;
  // 正在看的直播间被删掉了（可能是在别的窗口删的）：回到主直播间，重新读它的设置。
  if(currentRoom!=='main'&&!rooms.some(r=>r.id===currentRoom)){enterRoom('main');return;}
  box.innerHTML=rooms.map(r=>`<button type="button" role="tab" class="robot-room-chip${r.id===currentRoom?' active':''}" data-room="${escapeHtml(r.id)}" aria-selected="${r.id===currentRoom}"><i class="robot-room-dot ${escapeHtml(r.status)}"></i><b>${escapeHtml(roomLabel(r))}</b><span>${escapeHtml(ROOM_STATUS[r.status]||'')}${r.enabled?' · 值班':''}</span></button>`).join('');
  const r=rooms.find(x=>x.id===currentRoom),tools=$('#robot-room-tools');
  if(!r){tools.innerHTML='';return;}
  const where=r.main?`跟着控制台连接${r.room?`（${escapeHtml(r.room)}）`:''}，在「控制台」页连接或换直播间。`:`房间号 ${escapeHtml(r.room)}${r.title?` · ${escapeHtml(r.title)}`:''}${r.error?` · <span class="robot-error">${escapeHtml(r.error)}</span>`:''}`;
  const live=['connected','connecting','reconnecting'].includes(r.status);
  tools.innerHTML=`<span>${where}</span>${r.main?'':`<span class="robot-room-actions"><button type="button" class="text-button" data-room-act="${live?'disconnect':'connect'}">${live?'断开':'连接'}</button><button type="button" class="text-button" data-room-act="remove">删除</button></span>`}`;
  $('#robot-room-add').hidden=rooms.length>5;
}
function switchRoom(id){
  if(id===currentRoom)return;
  if((dirty||scenesDirty)&&!confirm('这个直播间的设置还没保存，切换后改动会丢掉，确定切换？'))return;
  enterRoom(id);
}
function enterRoom(id){
  currentRoom=id;robot=null;dirty=false;scenesDirty=false;scenesDraft=null;
  configStamp=logStamp=blindStamp=slotStamp=scenesStamp=providerStamp=sceneOptionStamp=recentStamp='';
  emoticons=[];renderGrid();$('#robot-emo-load').textContent='读取直播间表情';$('#robot-test-result').hidden=true;
  renderRooms();load().catch(error=>toast(error.message,true));
  // 送礼截图面板跟着换直播间
  window.dispatchEvent(new CustomEvent('robot-room-changed',{detail:id}));
}
async function roomAction(input){const result=await api('/api/robot/rooms',input);rooms=result.rooms;renderRooms();return result;}
$('#robot-rooms').addEventListener('click',event=>{const chip=event.target.closest('[data-room]');if(chip)switchRoom(chip.dataset.room);});
$('#robot-room-tools').addEventListener('click',run(async event=>{
  const button=event.target.closest('[data-room-act]');if(!button)return;
  const act=button.dataset.roomAct,r=rooms.find(x=>x.id===currentRoom);if(!r||r.main)return;
  if(act==='remove'&&!confirm(`不再连接「${roomLabel(r)}」？这个直播间的设置和盲盒记录会留着，以后加回来还在。`))return;
  button.disabled=true;
  try{await roomAction({action:act,id:r.id});}finally{button.disabled=false;}
  if(act==='remove'){switchRoom('main');toast('已删除这个直播间');}
}));
$('#robot-room-add').addEventListener('submit',run(async event=>{
  const input=event.target.elements.room,room=input.value.trim();
  if(!room)throw new Error('请填 B站直播间房间号或链接');
  const from=roomLabel(rooms.find(r=>r.id===currentRoom)||{main:true});
  const result=await roomAction({action:'add',room,copy_from:currentRoom});
  input.value='';switchRoom(result.id);
  toast(result.restored?'这个直播间以前加过，用回了它原来的设置':`已加上，照抄了「${from}」的设置（机器人先关着，改好人设和表情再启动）`);
}));
addEventListener('robot-rooms',event=>{rooms=event.detail;renderRooms();});
roomAction({action:'list'}).catch(error=>toast(error.message,true));
addEventListener('view-changed',event=>{if(event.detail==='robot')load().catch(error=>toast(error.message,true));});
load().catch(error=>toast(error.message,true));
// 标签页：功能开关 / 话术设置 / 记录和数据；记住上次看的那页（关掉控制台再开也还在）。
const TAB_KEY='xlb-robot-tab';
function showTab(name){
  if(!document.querySelector(`[data-robot-panel="${name}"]`))name='switches';
  for(const button of document.querySelectorAll('[data-robot-tab]')){const on=button.dataset.robotTab===name;button.classList.toggle('active',on);button.setAttribute('aria-selected',String(on));}
  for(const panel of document.querySelectorAll('[data-robot-panel]'))panel.hidden=panel.dataset.robotPanel!==name;
  try{localStorage.setItem(TAB_KEY,name);}catch{}
}
$('.robot-tabs').addEventListener('click',event=>{const button=event.target.closest('[data-robot-tab]');if(button)showTab(button.dataset.robotTab);});
// 保存时有没填对的格子：先切到话术设置，浏览器才能把它指出来。
form.addEventListener('invalid',()=>showTab('settings'),true);
showTab((()=>{try{return localStorage.getItem(TAB_KEY);}catch{return null;}})()||'switches');
// 话术设置的卡片：每张按自己的高度占几行网格，网格会把下一张放进最短的那列（瀑布流），左边右边都不会空一大块。
const settingsGrid=$('.robot-settings-grid'),GRID_ROW=4,GRID_GAP=17;
const sizer=new ResizeObserver(entries=>{for(const {target} of entries){const height=target.getBoundingClientRect().height;target.style.gridRowEnd=height?`span ${Math.ceil((height+GRID_GAP)/GRID_ROW)}`:'';}});
for(const card of settingsGrid.querySelectorAll(':scope>.lottery-card,:scope>form>.lottery-card'))sizer.observe(card);
