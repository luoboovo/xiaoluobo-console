import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';

const form=$('#bomb-settings'),order=$('#bomb-order'),restartForm=$('#bomb-restart-rule'),waitingList=$('#bomb-waiting');
let game,pending=false,dirty=false,restartDirty=false,restartStamp='',waitingStamp='',roundStamp='',stamp='',historyStamp='',orderStamp='',draggedId=null,kickArmed=null,kickTimer=0;
function connectionNote(){
  $('#bomb-live-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'请先连接直播间';
}
function render(next){
  if(next)game=next;if(!game)return;
  const s=game,enrolling=s.phase==='enrolling';
  $('#bomb-status').textContent={enrolling:'弹幕报名中',running:'正在接收数字',paused:'游戏已暂停',exploded:'本轮已结束'}[s.phase];
  const current=s.config.guess_mode==='queue'&&s.phase==='running'?s.players.find(p=>p.id===s.round.turn_id):null;
  if(current)$('#bomb-status').textContent='轮到 '+current.name;
  $('#bomb-start').textContent=s.phase==='paused'?'继续游戏':'开始游戏';
  $('#bomb-start').disabled=pending||dirty||!['enrolling','paused'].includes(s.phase)||!s.players.length;
  $('#bomb-pause').hidden=s.phase!=='running';$('#bomb-pause').disabled=pending;
  $('#bomb-restart').hidden=!['running','paused','exploded'].includes(s.phase);$('#bomb-restart').disabled=pending;
  const me=s.players.find(p=>p.id===s.host_id);
  $('#bomb-host-hint').hidden=s.phase!=='running';
  const who=me&&me.name!=='主播'?`主播（${me.name}）`:'主播';
  $('#bomb-host-hint').textContent=me?(s.config.guess_mode==='queue'?`点数字 = ${who}猜，轮到主播才能点`:`点数字 = ${who}猜，和观众一样算 CD`):'点数字 = 主播亲自猜，随时介入（主播报名后按正常顺序猜）';
  $('#bomb-host-join').hidden=!enrolling||!!me;$('#bomb-host-join').disabled=pending;
  $('#bomb-reset').disabled=pending;
  for(const el of form.elements)el.disabled=pending||!enrolling;
  $('#bomb-count').textContent=s.players.length;
  const configStamp=JSON.stringify(s.config);
  if(!dirty&&stamp!==configStamp){stamp=configStamp;for(const key of ['keyword','min','max','user_cooldown_seconds','guess_mode'])form.elements[key].value=s.config[key]??(key==='guess_mode'?'free':'');}
  const hs=JSON.stringify(s.round?.guesses||[]);
  if(hs!==historyStamp){
    historyStamp=hs;$('#bomb-history').innerHTML=s.round?.guesses.length?s.round.guesses.map(g=>`<li><span class="bomb-guess-value ${g.kind}">${g.value}</span><div><strong>${escapeHtml(g.name)}</strong><span>${{low:'小了 ↑',high:'大了 ↓',hit:'💥 踩中炸弹'}[g.kind]}</span></div><span class="bomb-guess-range">${g.kind==='hit'?'本轮结束':`${g.min} — ${g.max}`}</span></li>`).join(''):'<li class="lottery-empty">暂无记录</li>';
  }
  for(const button of document.querySelectorAll('[data-bomb-scene]')){const on=button.dataset.bombScene===(s.config.scene||'classic');button.setAttribute('aria-checked',on);button.classList.toggle('active',on);button.disabled=pending;}
  $('#bomb-layout-reset').disabled=pending||!Object.keys(s.config.layout||{}).length;
  const ruleStamp=JSON.stringify([s.config.restart_command,s.config.restart_users]);
  if(!restartDirty&&restartStamp!==ruleStamp){restartStamp=ruleStamp;restartForm.elements.restart_command.value=s.config.restart_command||'重开';restartForm.elements.restart_users.value=(s.config.restart_users||[]).join('\n');}
  for(const el of restartForm.elements)el.disabled=pending;
  // 观众发弹幕重开时提醒一下主播
  const nextRound=s.round?JSON.stringify([s.round.started_at,s.round.started_by]):'';
  if(roundStamp&&nextRound!==roundStamp&&s.round?.started_by)toast(`${s.round.started_by} 发弹幕重开了一局`);
  roundStamp=nextRound;
  connectionNote();
  renderOrder();renderWaiting();
}
function renderWaiting(){
  const waiting=game.waiting||[],next=JSON.stringify([waiting.map(p=>[p.id,p.name,p.face]),pending,kickArmed]);
  $('#bomb-waiting-wrap').hidden=!waiting.length;$('#bomb-waiting-count').textContent=waiting.length;
  if(next===waitingStamp)return;waitingStamp=next;
  waitingList.innerHTML=waiting.map(p=>{const name=escapeHtml(p.name),armed=kickArmed===p.id;return `<li data-player-id="${escapeHtml(p.id)}"><span class="bomb-order-avatar">${p.face?`<img src="/api/avatar?url=${encodeURIComponent(p.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(p.name)[0]||'？')}</span><span class="bomb-order-name" title="${name}">${name}</span><button class="bomb-kick${armed?' armed':''}" data-kick-bomb aria-label="${armed?'确认踢出':'踢出'}${name}" ${pending?'disabled':''}>${armed?'确认':'踢出'}</button></li>`;}).join('');
}
function renderOrder(){
  const queued=game.config.guess_mode==='queue';
  $('#bomb-order-hint').textContent=queued?'拖动或点箭头调整顺序 · 点「踢出」移出名单':'点「踢出」移出名单，重新报名前不能再加入';
  if(draggedId)return;
  const current=!queued?null:game.phase==='enrolling'?game.players[0]?.id:['running','paused'].includes(game.phase)?game.round.turn_id:null;
  const loser=game.phase==='exploded'?game.round.loser_id:null;
  const locked=pending||game.phase==='exploded',nextStamp=JSON.stringify([queued,game.players.map(p=>[p.id,p.name,p.face]),current,locked,loser,pending,kickArmed,game.host_id]);
  if(nextStamp===orderStamp)return;orderStamp=nextStamp;
  order.innerHTML=game.players.length?game.players.map((p,i)=>{
    const name=escapeHtml(p.name),armed=kickArmed===p.id,isLoser=p.id===loser;
    return `<li data-player-id="${escapeHtml(p.id)}" draggable="${queued&&!locked}" class="${p.id===current?'current-turn':''}" ${p.id===current?'aria-current="step"':''}>${queued?'<span class="bomb-drag-handle" aria-hidden="true">⠿</span>':''}<span class="bomb-order-number">${i+1}</span><span class="bomb-order-avatar">${p.face?`<img src="/api/avatar?url=${encodeURIComponent(p.face)}" alt="" draggable="false" loading="lazy">`:escapeHtml(Array.from(p.name)[0])}</span><span class="bomb-order-name" title="${name}">${name}</span>${queued?`<span class="bomb-order-moves"><button data-move-bomb="-1" aria-label="上移${name}" ${locked||i===0?'disabled':''}>↑</button><button data-move-bomb="1" aria-label="下移${name}" ${locked||i===game.players.length-1?'disabled':''}>↓</button></span>`:''}<button class="bomb-host-toggle${p.id===game.host_id?' active':''}" data-host-bomb aria-pressed="${p.id===game.host_id}" aria-label="${p.id===game.host_id?'取消主播标记':'把'+name+'设为主播'}" title="${p.id===game.host_id?'这是主播账号：点画面数字算它猜。再点取消':'设为主播：点画面数字算这个账号猜'}" ${pending?'disabled':''}>👑</button><button class="bomb-kick${armed?' armed':''}" data-kick-bomb aria-label="${armed?'确认踢出':'踢出'}${name}" title="${isLoser?'踩中炸弹的观众要先重开或重新报名':'踢出名单'}" ${pending||isLoser?'disabled':''}>${armed?'确认':'踢出'}</button></li>`;
  }).join(''):'<li class="lottery-empty">暂无玩家</li>';
}
function armKick(id){clearTimeout(kickTimer);kickArmed=id;kickTimer=setTimeout(()=>{kickArmed=null;render();},3000);render();}
async function action(input){
  if(pending)return;
  pending=true;render();
  try{const result=await api('/api/number-bomb/action',input);render(result.state);return result.state;}
  finally{pending=false;render();}
}
const run=work=>async event=>{event?.preventDefault();try{await work(event);}catch(error){toast(error.message,true);}};
form.addEventListener('input',()=>{dirty=true;render();});
restartForm.addEventListener('input',()=>{restartDirty=true;});
restartForm.addEventListener('submit',run(async()=>{
  const users=restartForm.elements.restart_users.value.split(/[\n,，]/).map(name=>name.trim()).filter(Boolean);
  await action({action:'restart_rule',restart_command:restartForm.elements.restart_command.value,restart_users:users});
  restartDirty=false;restartStamp='';render();toast(users.length?`已保存：${users.length} 位观众和主播可以发「${game.config.restart_command}」重开`:`已保存：主播本人发「${game.config.restart_command}」可以重开`);
}));
form.addEventListener('submit',run(async()=>{
  await action({action:'configure',config:{keyword:form.elements.keyword.value,min:Number(form.elements.min.value),max:Number(form.elements.max.value),user_cooldown_seconds:Number(form.elements.user_cooldown_seconds.value),guess_mode:form.elements.guess_mode.value}});
  dirty=false;stamp='';render();toast('数字炸弹设置已保存');
}));
async function movePlayer(id,to){
  const ids=game.players.map(p=>p.id),from=ids.indexOf(id);
  if(pending||from<0||to<0||to>=ids.length||from===to)return;
  ids.splice(from,1);ids.splice(to,0,id);await action({action:'reorder',ids});
}
waitingList.onclick=run(async event=>{
  const kick=event.target.closest('[data-kick-bomb]');if(!kick||kick.disabled)return;
  const id=kick.closest('[data-player-id]').dataset.playerId;if(kickArmed!==id)return armKick(id);
  clearTimeout(kickTimer);kickArmed=null;const name=game.waiting.find(p=>p.id===id)?.name;await action({action:'kick',id});toast(`已把 ${name} 移出候补`);
});
order.onclick=run(async event=>{
  const kick=event.target.closest('[data-kick-bomb]');
  if(kick&&!kick.disabled){const id=kick.closest('[data-player-id]').dataset.playerId;if(kickArmed!==id)return armKick(id);clearTimeout(kickTimer);kickArmed=null;const name=game.players.find(p=>p.id===id)?.name;await action({action:'kick',id});toast(`已踢出 ${name}`);return;}
  const crown=event.target.closest('[data-host-bomb]');
  if(crown&&!crown.disabled){const id=crown.closest('[data-player-id]').dataset.playerId,on=game.host_id===id;await action({action:'set_host',id:on?null:id});toast(on?'已取消主播标记':`已把 ${game.players.find(p=>p.id===id)?.name} 设为主播，点画面数字就算它猜`);return;}
  const button=event.target.closest('[data-move-bomb]');if(button&&!button.disabled){const id=button.closest('[data-player-id]').dataset.playerId;return movePlayer(id,game.players.findIndex(p=>p.id===id)+Number(button.dataset.moveBomb));}});
order.ondragstart=event=>{
  const row=event.target.closest('[data-player-id]');
  if(!row||pending||game.phase==='exploded'||game.config.guess_mode!=='queue'){event.preventDefault();return;}
  draggedId=row.dataset.playerId;event.dataTransfer.setData('text/plain',draggedId);event.dataTransfer.effectAllowed='move';row.classList.add('dragging');
};
order.ondragover=event=>{const row=event.target.closest('[data-player-id]');if(!draggedId||!row)return;event.preventDefault();event.dataTransfer.dropEffect='move';order.querySelector('.drop-target')?.classList.remove('drop-target');row.classList.add('drop-target');};
order.ondrop=run(async event=>{const id=draggedId,row=event.target.closest('[data-player-id]');draggedId=null;if(id&&row)await movePlayer(id,game.players.findIndex(p=>p.id===row.dataset.playerId));orderStamp='';render();});
order.ondragend=()=>{draggedId=null;orderStamp='';render();};
$('#bomb-start').onclick=run(()=>action({action:game.phase==='paused'?'resume':'start'}));
$('#bomb-pause').onclick=run(()=>action({action:'pause'}));
$('#bomb-restart').onclick=run(()=>game.phase==='exploded'?action({action:'restart'}):$('#bomb-restart-dialog').showModal());
$('#bomb-confirm-restart').onclick=run(async()=>{await action({action:'restart'});$('#bomb-restart-dialog').close();});
$('#bomb-host-join').onclick=run(async()=>{await action({action:'host_join'});toast('主播已加入，点画面数字就是主播猜');});
$('#bomb-reset').onclick=()=>$('#bomb-reset-dialog').showModal();
$('#bomb-confirm-reset').onclick=run(async()=>{await action({action:'reset'});dirty=false;stamp='';render();$('#bomb-reset-dialog').close();});
$('#bomb-scenes').onclick=run(async event=>{const button=event.target.closest('[data-bomb-scene]');if(!button||button.disabled||button.classList.contains('active'))return;await action({action:'scene',scene:button.dataset.bombScene});toast('已切换到「'+button.lastChild.textContent.trim()+'」场景');});
$('#bomb-layout-reset').onclick=run(async()=>{await action({action:'layout',layout:{}});toast('画面布局已恢复默认');});
$('#bomb-open').onclick=()=>window.open('/number-bomb/','_blank');
$('#bomb-copy').onclick=run(async()=>{await navigator.clipboard.writeText(location.origin+'/number-bomb/');toast('数字炸弹画面地址已复制，直播软件使用 1280 × 720');});
addEventListener('number-bomb-state',event=>render(event.detail));
addEventListener('console-state',connectionNote);
async function load(){render(await api('/api/number-bomb/state'));}
addEventListener('view-changed',event=>{if(event.detail==='number-bomb')load().catch(error=>toast(error.message,true));});
load().catch(error=>toast(error.message,true));
