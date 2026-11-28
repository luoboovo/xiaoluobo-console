// 直播机器人页 ·「送礼截图」：设置金额、延迟、保存位置，看最近截的图。每个直播间（机器人上面的直播间标签）分开设。
import {$,api,toast,escapeHtml} from './console-shared.js';

let snap=null,pending=false,minDirty=false,room='main';
const run=work=>async event=>{event?.preventDefault?.();if(pending)return;pending=true;render();try{await work(event);}catch(error){toast(error.message,true);}finally{pending=false;render();}};
const pad=n=>String(n).padStart(2,'0');
const when=time=>{const d=new Date(time);return `${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;};

const VIEWER={off:'没打开（开启送礼截图、连上 B站直播间后自动打开）',loading:'正在打开直播间画面…',ready:'✅ 已就绪，送礼会截这个画面'};
function viewerText(){
  if(!snap.available)return '截图需要用桌面版控制台';
  if(snap.platform!=='bilibili')return '抖音直播间暂时不支持送礼截图';
  const v=snap.viewer||{status:'off'};return v.status==='error'?'⚠ '+v.error:VIEWER[v.status]||'';
}
function render(next){
  if(next)snap=next;if(!snap)return;
  const c=snap.config,off=!snap.available;
  $('#snap-enabled').checked=c.enabled;
  if(!minDirty&&document.activeElement!==$('#snap-min'))$('#snap-min').value=c.min_yuan;
  $('#snap-delay').value=String(c.delay_ms);if($('#snap-delay').value!==String(c.delay_ms))$('#snap-delay').value='1000';
  $('#snap-shots').value=String(c.shots||1);$('#snap-quality').value=c.quality||'medium';
  $('#snap-viewer').textContent=viewerText();$('#snap-viewer').dataset.status=snap.available&&snap.platform==='bilibili'?(snap.viewer?.status||'off'):'off';
  $('#snap-folder').textContent=snap.folder;$('#snap-folder').title=snap.folder;
  for(const id of ['#snap-enabled','#snap-min','#snap-delay','#snap-shots','#snap-quality'])$(id).disabled=pending;
  for(const id of ['#snap-choose','#snap-open'])$(id).disabled=pending||off;
  $('#snap-test').disabled=pending||off||snap.viewer?.status!=='ready';$('#snap-test').title=snap.viewer?.status==='ready'?'现在截一张直播间画面':'直播间画面就绪后才能截';
  $('#snap-status').textContent=off?'截图需要用桌面版控制台':snap.platform!=='bilibili'?'抖音暂不支持':snap.busy?'📸 正在截图…':c.enabled?`已开启 · 满 ${c.min_yuan} 元截 ${c.shots} 张`:'已关闭';
  $('#snap-panel').classList.toggle('on',c.enabled);
  const records=snap.records;
  $('#snap-records').innerHTML=records.length?records.slice(0,8).map((r,i)=>`<li class="${r.error?'failed':''}"><span class="snap-time">${when(r.time)}</span><span class="snap-what"><b>${escapeHtml(r.user)}</b> ${escapeHtml(r.gift)}×${r.count}${r.yuan?` · ${r.yuan} 元`:''}${r.more?`（另有 ${r.more} 份）`:''}${r.files?.length>1?` · ${r.files.length} 张`:''}${r.missed?`<small class="snap-missed">（${r.missed} 张没截到）</small>`:''}</span>${r.error?`<span class="snap-error" title="${escapeHtml(r.error)}">没截到：${escapeHtml(r.error)}</span>`:`<button class="text-button" type="button" data-snap-open="${i}" ${off?'disabled':''}>看图</button>`}</li>`).join(''):'<li class="lottery-empty">还没有截图</li>';
}
const save=config=>api('/api/gift-snapshot/config',{room,config}).then(result=>render(result.state));
// 先记下用户选的值：run() 会先按旧设置刷新一次面板（禁用按钮），再去保存。
$('#snap-enabled').onchange=event=>{const on=event.target.checked;return run(async()=>{await save({enabled:on});toast(on?'送礼截图已开启':'送礼截图已关闭');})();};
$('#snap-min').oninput=()=>{minDirty=true;};
$('#snap-min').onchange=event=>{const value=Number(event.target.value);return run(async()=>{try{await save({min_yuan:value});toast(`送礼满 ${value} 元会自动截图`);}finally{minDirty=false;}})();};
$('#snap-delay').onchange=event=>{const delay=Number(event.target.value);return run(async()=>{await save({delay_ms:delay});toast(delay?`收到礼物 ${delay/1000} 秒后截图`:'收到礼物马上截图');})();};
$('#snap-shots').onchange=event=>{const shots=Number(event.target.value);return run(async()=>{await save({shots});toast(shots>1?`每次连拍 ${shots} 张`:'每次截 1 张');})();};
$('#snap-quality').onchange=event=>{const quality=event.target.value;return run(async()=>{await save({quality});toast('截图画质已更改');})();};
$('#snap-choose').onclick=run(async()=>{render((await api('/api/gift-snapshot/folder',{room})).state);});
$('#snap-open').onclick=run(()=>api('/api/gift-snapshot/open',{room}));
$('#snap-test').onclick=run(async()=>{const result=await api('/api/gift-snapshot/test',{room});render(result.state);toast('已截一张直播间画面，点「看图」看看');});
$('#snap-records').onclick=run(async event=>{const button=event.target.closest('[data-snap-open]');if(button)await api('/api/gift-snapshot/open',{room,index:Number(button.dataset.snapOpen)});});
addEventListener('gift-snapshot-state',event=>{if((event.detail.room||'main')===room)render(event.detail);});
async function load(){const asked=room,state=await api(`/api/gift-snapshot/state?room=${encodeURIComponent(asked)}`);if(asked===room)render(state);}
addEventListener('robot-room-changed',event=>{room=event.detail||'main';snap=null;minDirty=false;load().catch(error=>toast(error.message,true));});
addEventListener('view-changed',event=>{if(event.detail==='robot')load().catch(error=>toast(error.message,true));});
load().catch(error=>toast(error.message,true));
