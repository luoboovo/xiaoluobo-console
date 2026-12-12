import {$,api,toast,escapeHtml,giftById,image} from './console-shared.js';
import {switchView,state as consoleState} from './app.js';

// 抽奖工具里「骰子大冒险」的设置和排队；玩法切换、预览、打开画面、导出在 lottery-console.js。
const form=$('#grid-form'),rules=$('#grid-rules'),cells=$('#grid-cells'),MUTE_KEY='lottery-grid-preview-muted';
const NUMBERS=['roll_seconds','show_seconds','volume'],CHECKS=['auto_next','auto_again'],TEXTS=['title','note','background'];
const time=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
let game=null,working=false,dirty=false,configStamp='',queueStamp='',historyStamp='',platform='',picking=null;
const giftNote=document.createElement('div');giftNote.className='feeding-pick-note';giftNote.hidden=true;giftNote.innerHTML='正在为骰子大冒险选择触发礼物。<button class="text-button" data-view="lottery">返回抽奖工具</button>';$('#gifts-view').prepend(giftNote);

cells.append(Object.assign(document.createElement('span'),{className:'grid-corner',textContent:'行 \\ 列'}));
for(let col=1;col<=6;col++)cells.append(Object.assign(document.createElement('span'),{className:'grid-number',textContent:col}));
for(let row=1;row<=6;row++){
  cells.append(Object.assign(document.createElement('span'),{className:'grid-number',textContent:row}));
  for(let col=1;col<=6;col++){const input=document.createElement('textarea');input.rows=3;input.maxLength=40;input.setAttribute('aria-label',`第${row}行第${col}列`);cells.append(input);}
}
const inputs=[...cells.querySelectorAll('textarea')];

function binding(row){const gift=giftById.get(Number(row.dataset.giftId));row.querySelector('.grid-gift').innerHTML=(gift?.icon?`<img loading="lazy" src="${image(gift)}" alt="">`:'')+`<span class="gift-binding-name">${escapeHtml(row.dataset.giftName||'选择礼物')}</span>`;}
function addRule(rule={gift_id:0,gift_name:'',need:1,rolls:1}){
  const row=document.createElement('div');row.className='grid-rule';row.dataset.giftId=rule.gift_id||0;row.dataset.giftName=rule.gift_name||'';
  row.innerHTML=`<button type="button" class="gift-binding grid-gift"></button><button type="button" class="text-button grid-remove" aria-label="删除这个触发礼物">删除</button><span>每收到 <input name="need" type="number" min="1" max="9999" step="1" value="${Number(rule.need)||1}" required aria-label="几个礼物"> 个，掷 <input name="rolls" type="number" min="1" max="20" step="1" value="${Number(rule.rolls)||1}" required aria-label="掷几次"> 次</span>`;
  rules.append(row);binding(row);
}
const readRule=row=>({gift_id:Number(row.dataset.giftId),gift_name:row.dataset.giftName,need:Number(row.querySelector('[name=need]').value),rolls:Number(row.querySelector('[name=rolls]').value)});
function fillCells(list){inputs.forEach((input,i)=>{input.value=list[i]||'';});}
// 「预览也出声」只管这台电脑，点了就生效，不算没保存的改动
function markDirty(event){if(event?.target?.id==='grid-preview-sound')return;dirty=true;render();}

export function render(next=game,busy=working){
  if(next)game=next;if(!game)return;
  if(platform!==game.platform){platform=game.platform;dirty=false;configStamp=queueStamp=historyStamp='';}
  const c=game.config,r=game.round,rolling=r?.status==='rolling',showing=r?.status==='reveal',live=consoleState?.live?.status==='connected';
  const stamp=JSON.stringify(c);
  if(!dirty&&configStamp!==stamp){
    configStamp=stamp;for(const key of [...NUMBERS,...TEXTS])form.elements[key].value=c[key];for(const key of CHECKS)form.elements[key].checked=c[key];
    rules.replaceChildren();c.gift_rules.forEach(addRule);fillCells(c.cells);
  }
  $('#grid-volume-value').textContent=form.elements.volume.value+'%';
  $('#lottery-live-status').textContent=rolling?'骰子在转':showing?'正在开奖':game.open?'● 正在接礼物':'还没开始接礼物';
  $('#grid-open').textContent=game.open?'停止接礼物':'开始接礼物';$('#grid-open').disabled=busy||dirty&&!game.open;
  $('#grid-open-note').textContent=dirty?'改动还没保存，先保存再开始。':game.open?(live?'观众送出触发礼物就会自动掷骰子，多人送会排队。':'已经开始，但还没连接直播间。'):'点开始后才会收礼物。记得打开页面最上面的抽奖工具总开关。';
  $('#grid-play-note').textContent=rolling?`${r.user} 正在掷骰子…`:showing?`${r.user}：第 ${r.row} 行第 ${r.col} 列「${r.cell.replace(/\n/g,'')}」`:game.waiting.length?`有 ${game.waiting.length} 位在排队`:'收到触发礼物就会自动掷，也可以手动掷一次';
  $('#grid-roll').disabled=busy;$('#grid-next').disabled=busy||rolling||!showing&&!game.waiting.length;$('#grid-next').textContent=showing&&!game.waiting.length?'收起结果':'下一位 ↗';
  for(const button of [...form.elements].filter(el=>el.type==='submit')){button.disabled=busy||!dirty;button.textContent=dirty?'保存改动':'已保存';}
  $('#grid-add-rule').disabled=rules.children.length>=8;
  $('#grid-queue-count').textContent=game.waiting.length;$('#grid-clear-queue').disabled=busy||!game.waiting.length;
  const qs=JSON.stringify(game.waiting);
  if(qs!==queueStamp){queueStamp=qs;$('#grid-queue').innerHTML=game.waiting.length?game.waiting.map(w=>`<li><div><strong>${escapeHtml(w.user)}</strong><span>${w.source==='gift'?escapeHtml(w.gift):w.source==='again'?'抽到再掷':'手动'} · 还能掷 ${w.left} 次</span></div><button class="text-button" data-remove-waiting="${escapeHtml(w.id)}" aria-label="把${escapeHtml(w.user)}移出排队">移除</button></li>`).join(''):'<li class="lottery-empty">还没有人排队</li>';}
  const hs=JSON.stringify(game.history);
  if(hs!==historyStamp){historyStamp=hs;$('#lottery-history').innerHTML=game.history.length?game.history.map(h=>`<li><span class="lottery-history-icon">⚂</span><div><strong>${escapeHtml(h.cell.replace(/\n/g,''))}</strong><span>${escapeHtml(h.user)} · 第${h.row}行第${h.col}列${h.gift?' · '+escapeHtml(h.gift):''}</span></div><time>${time.format(h.time)}</time></li>`).join(''):'<li class="lottery-empty">还没有开奖记录</li>';}
}
// 从别的玩法切回来时，共用的「幸运记录」要重新画
export function reset(){historyStamp='';}
async function action(input){
  if(working)return;working=true;render();
  try{const result=await api('/api/lottery/action',{...input,game:'grid'});render(result.state,true);return result.state;}
  finally{working=false;render();}
}
const run=work=>async event=>{event?.preventDefault();try{await work(event);}catch(error){toast(error.message,true);}};
// 格子在左边、不在表单里，单独听
for(const area of [form,cells])area.addEventListener('input',markDirty);form.addEventListener('change',markDirty);
form.addEventListener('submit',run(async()=>{
  const gift_rules=[...rules.children].map(readRule);
  if(gift_rules.some(rule=>!rule.gift_name))throw new Error('有一个触发礼物还没选');
  const config={gift_rules,cells:inputs.map(input=>input.value)};
  for(const key of NUMBERS)config[key]=Number(form.elements[key].value);for(const key of TEXTS)config[key]=form.elements[key].value;for(const key of CHECKS)config[key]=form.elements[key].checked;
  await action({action:'configure',config});dirty=false;configStamp='';render();toast('骰子大冒险设置已保存');
}));
$('#grid-add-rule').onclick=()=>{addRule();markDirty();};
$('#grid-default-cells').onclick=()=>{fillCells(game.default_cells);markDirty();toast('已填回默认内容，点保存生效');};
rules.addEventListener('click',event=>{
  const row=event.target.closest('.grid-rule');if(!row)return;
  if(event.target.closest('.grid-gift')){picking=row;giftNote.hidden=false;switchView('gifts');}
  else if(event.target.closest('.grid-remove')){row.remove();markDirty();}
});
addEventListener('gift-picked',event=>{if(!picking||giftNote.hidden)return;event.preventDefault();picking.dataset.giftId=event.detail.id;picking.dataset.giftName=event.detail.name;binding(picking);picking=null;giftNote.hidden=true;markDirty();switchView('lottery');});
addEventListener('view-changed',event=>{if(event.detail!=='gifts'){giftNote.hidden=true;picking=null;}});
$('#grid-open').onclick=run(()=>action({action:'open',open:!game.open}));
$('#grid-roll').onclick=run(()=>action({action:'roll',user:$('#grid-roll-user').value}));
$('#grid-next').onclick=run(()=>action({action:'next'}));
$('#grid-clear-queue').onclick=run(()=>action({action:'clear_queue'}));
$('#grid-clear-history').onclick=run(()=>action({action:'clear_history'}));
$('#grid-queue').onclick=run(event=>{const button=event.target.closest('[data-remove-waiting]');if(button)return action({action:'remove',id:button.dataset.removeWaiting});});
const previewSound=$('#grid-preview-sound');
try{previewSound.checked=localStorage.getItem(MUTE_KEY)!=='1';}catch{}
previewSound.onchange=()=>{try{localStorage.setItem(MUTE_KEY,previewSound.checked?'0':'1');}catch{}};
