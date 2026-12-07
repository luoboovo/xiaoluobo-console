import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';

// 点歌台控制台：正在唱、排队（唱这首 / 置顶 / 删除）、手动加歌、风格和透明（改了马上存）、口令和限制（点保存）。
const form=$('#song-settings');
let game=null,pending=false,dirty=false,queueStamp='',logStamp='';
const clock=time=>new Date(time).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});

async function act(body,done){
  if(pending)return;
  pending=true;render();
  try{const result=await api('/api/song/action',body);game=result.state;if(done)toast(done);}
  catch(error){toast(error.message,true);}
  finally{pending=false;render();}
}
function note(){$('#song-live-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'请先连接直播间，观众的点歌弹幕才进得来';}
// 每种风格自带的歌名 / 小字颜色（颜色框没自己设时显示这个）
const defaultColors={carrot:{text:'#4a1b0c',sub:'#d85a30'},bunny:{text:'#4b1528',sub:'#d4537e'},vinyl:{text:'#04342c',sub:'#0f6e56'},cloud:{text:'#042c53',sub:'#378add'}};
// CD 唱片机的状态：电脑在放什么、读不到的原因
function playerText(c,p){
  if(!c.cd)return '没开：画面上不显示唱片机，也不读电脑在放的歌。';
  if(!p.available)return p.error||'这台电脑读不到播放器的歌名（只有 Windows 能读），CD 还是会跟着声音转。';
  if(p.error)return p.error;
  if(!p.running)return '正在连接 Windows 的播放器信息…';
  const t=p.track;if(!t)return c.source?`「${c.source_name||'选的播放器'}」现在没在放歌（没打开或没报歌名）。`:'电脑现在没在放歌。';
  return `电脑${t.playing?'在放':'暂停了'}：${t.title}${t.artist?' - '+t.artist:''}（${t.app}）`;
}
// 声音来源下拉：电脑扬声器 + 这台电脑的录音设备（机架的虚拟声卡在这里）；选过的设备拔掉了也留着一项
let audioKey='';
function renderAudio(c,a){
  const select=$('#song-audio-device'),note=$('#song-audio-note'),devices=[...(a.devices||[])];
  if(c.audio_device&&!devices.includes(c.audio_device))devices.push(c.audio_device);
  const options=[{id:'',text:'电脑扬声器（电脑在放的声音）'},...devices.map(name=>({id:name,text:name===c.audio_device&&!(a.devices||[]).includes(name)?`${name}（现在找不到）`:name}))];
  select.disabled=pending||!c.cd||!a.available;
  const text=!a.available?(c.cd?'只有桌面版能选声音来源（网页版跟着播放器状态跳）。':''):a.error?a.error:c.audio_device&&a.device===c.audio_device?`正在听「${c.audio_device}」的声音`:'';
  note.textContent=text;note.hidden=!text;note.classList.toggle('bad',!!a.error);
  const key=JSON.stringify([c.audio_device,options]);
  if(key===audioKey||document.activeElement===select)return;
  audioKey=key;
  select.replaceChildren(...options.map(x=>{const o=document.createElement('option');o.value=x.id;o.textContent=x.text;return o;}));
  select.value=c.audio_device;
}
// 音源下拉：自动 + 此刻报了歌名的播放器；选过的播放器没打开也留着一项。下拉打开时不重画，免得一直跳
let sourceKey='';
function renderSources(c,p){
  const select=$('#song-source'),list=(p.sources||[]).map(x=>({id:x.id,text:`${x.app}${x.playing?' ▶ 在放':' · 暂停'}：${x.title}`}));
  if(c.source&&!list.some(x=>x.id===c.source))list.push({id:c.source,text:`${c.source_name||'选过的播放器'}（现在没打开）`});
  const options=[{id:'',text:'自动（谁在放跟谁）'},...list],key=JSON.stringify([c.source,options]);
  select.disabled=pending||!c.cd;
  if(key===sourceKey||document.activeElement===select)return;
  sourceKey=key;
  select.replaceChildren(...options.map(x=>{const o=document.createElement('option');o.value=x.id;o.textContent=x.text;return o;}));
  select.value=c.source;
}
// 连唱挑战卡片：大数字 + ±1、改成第几首、清零；标题、目标、口令、自动 +1 点保存
const goalForm=$('#song-goal-form');let goalDirty=false;
function renderGoal(c){
  const count=game.goal_count||0;
  $('#song-goal-count').textContent=String(count);
  $('#song-goal-of').textContent=`/ ${c.goal_target} 首${count>=c.goal_target?' 🎉':''}`;
  $('#song-goal-on').checked=c.goal;
  for(const id of ['song-goal-on','song-goal-minus','song-goal-plus','song-goal-apply','song-goal-reset'])$('#'+id).disabled=pending;
  $('#song-goal-minus').disabled=pending||!count;$('#song-goal-reset').disabled=pending||!count;
  if(!goalDirty){
    for(const key of ['goal_title','goal_target','goal_command'])if(document.activeElement!==goalForm.elements[key])goalForm.elements[key].value=c[key];
    goalForm.elements.goal_auto.checked=c.goal_auto;
  }
  for(const el of goalForm.elements)el.disabled=pending;
  const w=c.goal_command;
  $('#song-goal-help').textContent=`主播、房管发弹幕也能改：「${w}+1」「${w}-1」「${w}+3」加减几首，「${w} 23」改成第 23 首，「${w}目标 100」改目标，「${w}清零」从头算，「${w}开」「${w}关」显示或隐藏，「${w}标题 生日连唱」改标题。${c.goal_auto?'开着「换下一首自动 +1」时，每换上一首新歌（下一首、唱这首、弹幕切歌、自动换歌）就 +1。':'没开自动 +1：只按上面的按钮或弹幕计数。'}`;
}
function render(next){
  if(next)game=next;if(!game)return;
  const c=game.config;
  $('#song-status').textContent=`${c.transparent?'背景透明':'带底板'} · 排队 ${game.songs.length} 首`;
  $('#song-now').innerHTML=game.current?`<b>《${escapeHtml(game.current.song)}》</b><span>${escapeHtml(game.current.user)} 点的</span>`:'还没开始唱';
  $('#song-next').textContent=game.songs.length?`下一首：${game.songs[0].song}`:'下一首';
  $('#song-next').disabled=pending||(!game.songs.length&&!game.current);
  $('#song-finish').hidden=!game.current;$('#song-finish').disabled=pending;
  $('#song-clear').disabled=pending||!game.songs.length;
  $('#song-count').textContent=game.songs.length;
  const qs=JSON.stringify(game.songs.map(s=>[s.id,s.song,s.user]))+pending;
  if(qs!==queueStamp){
    queueStamp=qs;
    $('#song-queue').innerHTML=game.songs.length?game.songs.map((s,i)=>`<li data-id="${escapeHtml(s.id)}"><span class="song-n">${i+1}</span><span class="song-name">${escapeHtml(s.song)}</span><span class="song-user">${escapeHtml(s.user)}</span><span class="song-ops"><button class="text-button" data-op="play" ${pending?'disabled':''}>唱这首</button>${i?`<button class="text-button" data-op="top" ${pending?'disabled':''}>置顶</button>`:''}<button class="text-button danger" data-op="remove" ${pending?'disabled':''}>删除</button></span></li>`).join(''):'<li class="lottery-empty">还没有人点歌</li>';
  }
  const ls=JSON.stringify(game.log.map(x=>[x.time,x.text]));
  if(ls!==logStamp){
    logStamp=ls;
    $('#song-log').innerHTML=game.log.length?game.log.slice(0,20).map(x=>`<li class="${x.kind==='reject'?'reject':''}"><time>${clock(x.time)}</time>${x.kind==='reject'?'没点上 · ':''}${escapeHtml(x.text)}</li>`).join(''):'<li class="lottery-empty">暂无记录</li>';
  }
  for(const radio of document.querySelectorAll('[name="song-style"]')){radio.checked=radio.value===c.style;radio.disabled=pending;}
  $('#song-transparent').checked=c.transparent;$('#song-transparent').disabled=pending;
  if(document.activeElement!==$('#song-scale')){$('#song-scale').value=c.font_scale;$('#song-scale-value').textContent=c.font_scale+'%';}
  $('#song-scale').disabled=pending;
  for(const input of document.querySelectorAll('[data-song-font]'))if(document.activeElement!==input){input.value=c.fonts?.[input.dataset.songFont]||'';window.LuoboFonts?.preview(input);}
  for(const [key,id] of [['text_color','text'],['sub_color','sub']]){
    const input=$(`#song-${id}-color`);if(document.activeElement!==input)input.value=c[key]||defaultColors[c.style][id];
    input.classList.toggle('song-color-auto',!c[key]);input.disabled=pending;
    $(`#song-${id}-reset`).hidden=!c[key];$(`#song-${id}-reset`).disabled=pending;
  }
  $('#song-layout-reset').disabled=pending||!Object.keys(c.layout||{}).length;
  $('#song-cd').checked=c.cd;$('#song-cd').disabled=pending;
  $('#song-auto').checked=c.auto_match;$('#song-auto').disabled=pending||!c.cd;
  $('#song-player').textContent=playerText(c,game.player||{});
  renderSources(c,game.player||{});
  renderAudio(c,game.audio||{});
  renderGoal(c);
  if(!dirty)for(const key of ['title','keyword','cooldown_seconds','per_user','max_queue','control_next'])if(document.activeElement!==form.elements[key])form.elements[key].value=c[key];
  for(const el of form.elements)el.disabled=pending;
  note();
}
$('#song-queue').addEventListener('click',event=>{
  const button=event.target.closest('button[data-op]');if(!button)return;
  const id=button.closest('li').dataset.id,op=button.dataset.op;
  act({action:op,id},op==='remove'?'已删除':op==='top'?'已置顶':'开始唱这首');
});
$('#song-next').onclick=()=>act({action:'next'});
$('#song-finish').onclick=()=>act({action:'finish'},'这首唱完了');
$('#song-clear').onclick=()=>{if(confirm('清空排队的所有歌？正在唱的那首不会清。'))act({action:'clear'},'排队已清空');};
$('#song-add').addEventListener('submit',event=>{
  event.preventDefault();const f=event.target,song=f.elements.song.value.trim(),user=f.elements.user.value.trim();
  if(!song)return toast('请填歌名',true);
  act({action:'add',song,user},`已加入《${song}》`).then(()=>{if(game?.songs.some(s=>s.song===song))f.elements.song.value='';});
});
$('#song-styles').addEventListener('change',event=>{if(event.target.name==='song-style')act({action:'configure',config:{style:event.target.value}},'画面风格已切换');});
$('#song-scale').addEventListener('input',event=>{$('#song-scale-value').textContent=event.target.value+'%';});
// 字体：每块单独选，选好（或填完离开输入框）马上保存
$('#song-fonts').addEventListener('change',event=>{const input=event.target.closest('[data-song-font]');if(!input)return;const label=input.closest('label').firstChild.textContent;act({action:'configure',config:{fonts:{[input.dataset.songFont]:input.value.trim()}}},input.value.trim()?`${label}的字体改成「${input.value.trim()}」`:`${label}恢复成风格自带的字体`);});
$('#song-scale').addEventListener('change',event=>act({action:'configure',config:{font_scale:Number(event.target.value)}},`字号改成 ${event.target.value}%`));
for(const [key,id,label] of [['text_color','text','歌名颜色'],['sub_color','sub','小字颜色']]){
  $(`#song-${id}-color`).addEventListener('change',event=>act({action:'configure',config:{[key]:event.target.value}},`${label}已修改`));
  $(`#song-${id}-reset`).onclick=()=>act({action:'configure',config:{[key]:''}},`${label}恢复成风格自带的`);
}
$('#song-layout-reset').onclick=()=>act({action:'layout',layout:{}},'布局已恢复默认');
$('#song-cd').addEventListener('change',event=>act({action:'configure',config:{cd:event.target.checked}},event.target.checked?'CD 唱片机已打开':'CD 唱片机已关闭'));
$('#song-source').addEventListener('change',event=>{
  const id=event.target.value,source=(game?.player?.sources||[]).find(x=>x.id===id);
  sourceKey='';
  act({action:'configure',config:{source:id,source_name:source?source.app:id?game?.config.source_name||'':''}},id?`歌名来源换成「${source?.app||game?.config.source_name||'选的播放器'}」`:'歌名来源改成自动');
});
$('#song-audio-device').addEventListener('change',event=>{const name=event.target.value;audioKey='';act({action:'configure',config:{audio_device:name}},name?`CD 改成听「${name}」`:'CD 改成听电脑扬声器');});
$('#song-audio-device').addEventListener('blur',()=>{audioKey='';render();});
$('#song-source').addEventListener('blur',()=>{sourceKey='';render();});
$('#song-auto').addEventListener('change',event=>act({action:'configure',config:{auto_match:event.target.checked}},event.target.checked?'对上队里的歌会自动开始唱':'不自动换歌了'));
$('#song-transparent').addEventListener('change',event=>act({action:'configure',config:{transparent:event.target.checked}},event.target.checked?'背景已改成透明':'背景已改成带底板'));
form.addEventListener('input',()=>{dirty=true;note();});
form.addEventListener('submit',event=>{
  event.preventDefault();
  const config={title:form.elements.title.value.trim(),keyword:form.elements.keyword.value.trim(),cooldown_seconds:Number(form.elements.cooldown_seconds.value),per_user:Number(form.elements.per_user.value),max_queue:Number(form.elements.max_queue.value),control_next:form.elements.control_next.value.trim()};
  act({action:'configure',config},'点歌设置已保存').then(()=>{if(game&&game.config.keyword===config.keyword&&game.config.title===config.title){dirty=false;render();}});
});
$('#song-goal-on').addEventListener('change',event=>act({action:'configure',config:{goal:event.target.checked}},event.target.checked?'画面上显示连唱进度了':'连唱进度已隐藏'));
$('#song-goal-plus').onclick=()=>act({action:'goal',op:'add',n:1});
$('#song-goal-minus').onclick=()=>act({action:'goal',op:'add',n:-1});
$('#song-goal-reset').onclick=()=>{if(confirm('连唱从 0 重新算？'))act({action:'goal',op:'reset'},'连唱清零了');};
$('#song-goal-apply').onclick=()=>{const n=Number($('#song-goal-set').value);if(!Number.isInteger(n)||n<0||n>9999)return toast('填 0～9999 的整数',true);act({action:'goal',op:'set',n},`连唱改成第 ${n} 首`).then(()=>{$('#song-goal-set').value='';});};
$('#song-goal-set').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();$('#song-goal-apply').click();}});
goalForm.addEventListener('input',()=>{goalDirty=true;});
goalForm.addEventListener('submit',event=>{
  event.preventDefault();const f=goalForm.elements;
  act({action:'configure',config:{goal_title:f.goal_title.value.trim(),goal_target:Number(f.goal_target.value),goal_command:f.goal_command.value.trim(),goal_auto:f.goal_auto.checked}},'连唱设置已保存').then(()=>{if(game&&game.config.goal_command===f.goal_command.value.trim()){goalDirty=false;render();}});
});
$('#song-open').onclick=()=>window.open('/song/','_blank');
$('#song-copy').onclick=async()=>{try{await navigator.clipboard.writeText(location.origin+'/song/');toast('点歌台画面地址已复制，直播软件用浏览器源，宽 420、高 600');}catch{toast('复制失败，请手动复制：'+location.origin+'/song/',true);}};
addEventListener('song-state',event=>render(event.detail));
addEventListener('console-state',note);
api('/api/song/state').then(state=>render(state)).catch(error=>toast(error.message,true));
