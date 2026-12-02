import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';

// 你画我猜控制台：开始/暂停/跳过/结束、观众链接和二维码、玩家名单（让座、踢出）、设置。
const form=$('#draw-settings'),list=$('#draw-players');
let externalDirty=false,game,secret=null,pending=false,dirty=false,configStamp='',secretStamp='',listStamp='',showAnswer=false,kickArmed=null,kickTimer=0,secretTimer=0,qrLink='';
const TIMED=['choosing','drawing','reveal'];
const phaseOf=()=>game.phase==='paused'?game.turn?.paused_phase:game.phase;
function connectionNote(){$('#draw-live-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'请先连接直播间，观众才能发弹幕报名和猜词';}
function pointsText(points){return points.map(String).join(',');}
function rulesText(points){const [a,b,...rest]=points;let text=`${a} 分`;if(b!==undefined)text+=`，第二个 ${b} 分`;if(rest.length===1)text+=`，之后每人 ${rest[0]} 分`;else if(rest.length>1)text+=`，第三个起 ${rest.join('/')} 分（最后一项给之后所有人）`;return text;}
function render(next){
  if(next)game=next;if(!game)return;
  const s=game,t=s.turn,phase=phaseOf(),inGame=TIMED.includes(s.phase)||s.phase==='paused';
  $('#draw-status').textContent=s.phase==='enrolling'?`报名中 · ${s.players.length} 人`:s.phase==='finished'?'本局结束':s.phase==='paused'?'已暂停':t?`第${s.round}轮 · ${t.seat}号 ${t.drawer} ${{choosing:'选词中',drawing:'画画中',reveal:'公布答案'}[phase]||''}`:'';
  const start=$('#draw-start');
  start.textContent=s.phase==='paused'?'继续':s.phase==='finished'?'再开一局':'开始游戏';
  // 按钮一直能点，点了不能开始时直接说为什么（以前灰着不说原因）
  start.disabled=pending;
  const need=2-s.players.length;
  $('#draw-start-hint').textContent=['enrolling','finished'].includes(s.phase)?(dirty?'设置改了还没保存':need>0?`还差 ${need} 人报名才能开始`:''):'';
  start.hidden=TIMED.includes(s.phase);
  $('#draw-pause').hidden=!TIMED.includes(s.phase);$('#draw-pause').disabled=pending;
  $('#draw-skip').hidden=!inGame;$('#draw-skip').disabled=pending;$('#draw-skip').textContent=phase==='choosing'?'跳过这位':phase==='drawing'?'提前公布答案':'下一位';
  $('#draw-finish').hidden=!inGame;$('#draw-finish').disabled=pending;
  $('#draw-again').disabled=pending||inGame;$('#draw-add-test').disabled=pending;$('#draw-reset').disabled=pending;
  for(const el of form.elements)el.disabled=pending||inGame;
  $('#draw-count').textContent=s.players.length;
  $('#draw-host-joins').checked=s.config.host_joins;$('#draw-host-joins').disabled=pending||inGame;$('#draw-host-board').hidden=!s.config.host_joins||!s.players.some(p=>p.host);
  $('#draw-show-qr').checked=s.config.show_qr;$('#draw-show-qr').disabled=pending;
  $('#draw-rule-keyword').textContent=s.config.keyword;$('#draw-rule-points').textContent=rulesText(s.config.points);$('#draw-rule-drawer').textContent=s.config.drawer_points;
  // 答案：只在主播控制台，默认遮住（控制台可能也在直播画面里）
  const word=secret?.word||'';
  $('#draw-answer').hidden=!(word&&['drawing','choosing','paused'].includes(s.phase)&&phase!=='choosing');
  $('#draw-answer-word').textContent=showAnswer?word:'●'.repeat([...word].length||2);$('#draw-answer-toggle').textContent=showAnswer?'遮住':'显示';
  renderForm();renderPlayers();connectionNote();
  // 回合或阶段变了：重新取一次答案（答案不在公开状态里）
  const stamp=JSON.stringify([s.phase,t?.seat,t?.topic,s.round]);
  if(stamp!==secretStamp){secretStamp=stamp;clearTimeout(secretTimer);secretTimer=setTimeout(()=>loadSecret().catch(()=>{}),100);}
}
function renderForm(){
  const c=game.config,stamp=JSON.stringify([c,secret?.custom_words]);
  if(dirty||stamp===configStamp)return;configStamp=stamp;
  for(const key of ['keyword','choose_seconds','draw_seconds','rounds','reveal_seconds','drawer_points'])form.elements[key].value=c[key];
  form.elements.points.value=pointsText(c.points);
  if(secret)form.elements.custom_words.value=secret.custom_words.join('\n');
  $('#draw-topics').innerHTML=game.topic_list.map(t=>`<label><input type="checkbox" name="topic" value="${escapeHtml(t.id)}" ${c.topics.includes(t.id)?'checked':''}>${escapeHtml(t.name)}</label>`).join('');
}
function renderPlayers(){
  const stamp=JSON.stringify([game.players,pending,kickArmed]);
  if(stamp===listStamp)return;listStamp=stamp;
  list.innerHTML=game.players.length?game.players.map(p=>{
    const name=escapeHtml(p.name),armed=kickArmed===p.id;
    return `<li data-player-id="${escapeHtml(p.id)}" class="${p.drawing?'drawing':''}"><span class="draw-seat">${p.seat}</span><span class="bomb-order-avatar">${p.face?`<img src="/api/avatar?url=${encodeURIComponent(p.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(p.name)[0])}</span><span class="draw-player-name" title="${name}">${p.host?'👑 ':''}${name}${p.drawing?' ✏️':''}${p.guessed?' ✅':''}</span><span class="draw-player-seat" title="${p.online?'手机已连上':p.claimed?'已入座，手机暂时没连上':'还没打开链接入座'}">${p.online?'📱':p.claimed?'🪑':'·'}</span><span class="draw-player-score">${p.score}</span>${p.host?'<button class="draw-unseat" data-host-board title="在这台电脑上打开主播画板，轮到主播时在这里画">画板</button>':`<button class="draw-unseat" data-unseat ${pending||!p.claimed?'disabled':''} title="清掉这个号码绑定的手机，换手机或坐错了用">让座</button><button class="bomb-kick${armed?' armed':''}" data-kick aria-label="${armed?'确认踢出':'踢出'}${name}" ${pending?'disabled':''}>${armed?'确认':'踢出'}</button>`}</li>`;
  }).join(''):'<li class="lottery-empty">暂无玩家，等观众发弹幕报名</li>';
}
function renderLink(){
  if(!secret)return;
  const link=secret.links[0]||secret.local,note=$('#draw-link-note');
  $('#draw-link').value=link;
  let html,warn=true;
  if(!secret.public_enabled)html='现在只是<b>本机地址</b>，观众打不开。先到「配置 → 公网只读访问」打开公网访问（观众链接和它共用端口），这里就会换成能发出去的地址。';
  else if(!secret.public_running)html='公网访问端口没能打开（可能被占用），请到「配置 → 公网只读访问」查看。';
  else if(!secret.external)html='现在是<b>局域网地址</b>：只有和这台电脑连同一个 Wi-Fi 的手机能打开。外地观众要用内网穿透：在下面填上内网穿透的地址，链接和二维码就会换成外网的。';
  else{html='这是<b>外网地址</b>：发到直播间公告、粉丝群，或让观众扫画面上的二维码。';warn=false;}
  note.innerHTML=html;note.classList.toggle('warn',warn);$('#draw-open-settings').hidden=!warn||secret.public_running&&secret.external;
  if(document.activeElement!==$('#draw-external')&&!externalDirty)$('#draw-external').value=secret.external_address||'';
  $('#draw-port-note').innerHTML=`内网穿透要转发到本机端口 <b>${secret.port}</b>（不是 3181）。保存后会自动打开公网访问。`;
  const qr=$('#draw-qr');
  if(secret.links[0]&&qrLink!==secret.links[0]){qrLink=secret.links[0];api('/api/draw-guess/qr').then(result=>{qr.src=result.image;qr.hidden=!result.image;}).catch(()=>{qr.hidden=true;});}
  if(!secret.links[0]){qrLink='';qr.hidden=true;}
}
async function loadSecret(){secret=await api('/api/draw-guess/secret');renderLink();configStamp='';render();}
async function action(input){
  if(pending)return;
  pending=true;render();
  try{const result=await api('/api/draw-guess/action',input);render(result.state);return result.state;}
  finally{pending=false;render();}
}
const run=work=>async event=>{event?.preventDefault?.();try{await work(event);}catch(error){toast(error.message,true);}};
form.addEventListener('input',()=>{dirty=true;render();});
form.addEventListener('submit',run(async()=>{
  const e=form.elements,points=e.points.value.split(/[,，\s]+/).filter(Boolean).map(Number);
  await action({action:'configure',config:{keyword:e.keyword.value,choose_seconds:Number(e.choose_seconds.value),draw_seconds:Number(e.draw_seconds.value),rounds:Number(e.rounds.value),reveal_seconds:Number(e.reveal_seconds.value),drawer_points:Number(e.drawer_points.value),points,topics:[...form.querySelectorAll('input[name=topic]:checked')].map(i=>i.value),custom_words:e.custom_words.value}});
  dirty=false;configStamp='';await loadSecret();toast('你画我猜设置已保存');
}));
function armKick(id){clearTimeout(kickTimer);kickArmed=id;kickTimer=setTimeout(()=>{kickArmed=null;render();},3000);render();}
list.onclick=run(async event=>{
  const row=event.target.closest('[data-player-id]');if(!row)return;
  const id=row.dataset.playerId,p=game.players.find(x=>x.id===id);if(!p)return;
  if(event.target.closest('[data-host-board]'))return openHostBoard();
  if(event.target.closest('[data-unseat]')){await action({action:'unseat',id});toast(`${p.seat}号的座位已清空，可以重新坐下`);return;}
  if(event.target.closest('[data-kick]')){if(kickArmed!==id)return armKick(id);clearTimeout(kickTimer);kickArmed=null;await action({action:'kick',id});toast(`已踢出 ${p.seat}号 ${p.name}`);}
});
$('#draw-start').onclick=run(async()=>{
  if(game.phase==='paused')return action({action:'resume'});
  if(dirty)throw new Error('右边的设置改了还没保存，先点「保存设置」');
  if(game.players.length<2)throw new Error(`至少要 2 人报名才能开始（现在 ${game.players.length} 人）。观众发弹幕「${game.config.keyword}」报名；没开右上角开关或没连直播间时收不到弹幕。一个人测试可以点「加测试玩家」`);
  await action({action:'start'});
});
function openHostBoard(){if(!secret)return toast('还在读取，稍等再点',true);window.open(secret.local+'#host='+encodeURIComponent(secret.host_token),'_blank');}
$('#draw-host-board').onclick=openHostBoard;
$('#draw-host-joins').onchange=run(async event=>{await action({action:'host_join',on:event.target.checked});toast(event.target.checked?'主播加入了，轮到主播时点「打开主播画板」画':'主播不参加了');});
$('#draw-add-test').onclick=run(async()=>{await action({action:'add_test'});toast('已加一个测试玩家');});
$('#draw-pause').onclick=run(()=>action({action:'pause'}));
$('#draw-skip').onclick=run(()=>action({action:'skip'}));
$('#draw-finish').onclick=run(async()=>{if(!confirm('现在结束游戏并公布排名？'))return;await action({action:'finish'});});
$('#draw-again').onclick=run(async()=>{await action({action:'again'});toast('名单保留，分数清零，可以重新开始');});
$('#draw-reset').onclick=()=>$('#draw-reset-dialog').showModal();
$('#draw-confirm-reset').onclick=run(async()=>{await action({action:'reset'});$('#draw-reset-dialog').close();toast('名单已清空，重新开放报名');});
$('#draw-external').addEventListener('input',()=>{externalDirty=true;});
$('#draw-external').addEventListener('keydown',event=>{if(event.key==='Enter')$('#draw-external-save').click();});
// 内网穿透地址和「配置 → 公网只读访问」的外网地址是同一个；保存时顺便打开公网访问（观众链接走这个端口）
$('#draw-external-save').onclick=run(async()=>{
  if(!secret)return;
  const external=$('#draw-external').value.trim(),button=$('#draw-external-save');button.disabled=true;
  try{const result=await api('/api/public-view',{enabled:true,port:secret.port,external});if(result.error)throw new Error(result.error);}
  finally{button.disabled=false;}
  externalDirty=false;qrLink='';await loadSecret();
  toast(external?'已换成外网地址，二维码也更新了':'已清空内网穿透地址，现在是局域网地址');
});
$('#draw-show-qr').onchange=run(async event=>{await action({action:'toggle_qr',show_qr:event.target.checked});});
$('#draw-new-key').onclick=run(async()=>{if(!confirm('换新链接后旧链接立即失效，已经坐下的观众要用新链接重新打开。确定吗？'))return;await action({action:'new_key'});qrLink='';await loadSecret();$('#draw-frame').contentWindow?.postMessage({type:'draw-guess-qr'},location.origin);toast('已换成新链接');});
$('#draw-link-copy').onclick=run(async()=>{if(!secret)return;await navigator.clipboard.writeText($('#draw-link').value);toast(secret.links[0]?'观众链接已复制，发给观众就能入座':'复制的是本机地址，观众打不开；先打开公网访问',!secret.links[0]);});
$('#draw-open-settings').onclick=()=>$('#settings-button').click();
$('#draw-try').onclick=()=>{if(secret)window.open(secret.local,'_blank');};
$('#draw-answer-toggle').onclick=()=>{showAnswer=!showAnswer;render();};
$('#draw-open').onclick=()=>window.open('/draw-guess/','_blank');
$('#draw-copy').onclick=run(async()=>{await navigator.clipboard.writeText(location.origin+'/draw-guess/');toast('你画我猜画面地址已复制，直播软件使用 1280 × 720');});
addEventListener('draw-guess-state',event=>render(event.detail));
addEventListener('console-state',connectionNote);
async function load(){render(await api('/api/draw-guess/state'));await loadSecret();}
addEventListener('view-changed',event=>{if(event.detail==='draw-guess')load().catch(error=>toast(error.message,true));});
load().catch(error=>toast(error.message,true));
