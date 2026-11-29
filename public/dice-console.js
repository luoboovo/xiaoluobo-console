import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';

const form=$('#dice-settings'),order=$('#dice-order');
const PIPS=['','⚀','⚁','⚂','⚃','⚄','⚅'];
let game,pending=false,dirty=false,stamp='',historyStamp='',orderStamp='',boardStamp='',guessStamp='',kickArmed=null,kickTimer=0,clockOffset=0;
const serverNow=()=>Date.now()+clockOffset;
function connectionNote(){
  $('#dice-live-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'请先连接直播间';
}
// 骰盅还没开（摇的动画 + 开盅后停一会儿）：服务器记着下一次最早什么时候能摇
function busy(){const r=game?.round;return !!r&&serverNow()<(r.next_roll_at||0);}
const avatar=x=>`<span class="bomb-order-avatar">${x.face?`<img src="/api/avatar?url=${encodeURIComponent(x.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(x.name||'？')[0]||'？')}</span>`;
const pips=values=>values.map(v=>PIPS[v]).join('');
const sideName=(pick,c)=>pick==='big'?c.big_keyword:pick==='small'?c.small_keyword:'和';
// 表单里选的玩法（还没保存时也跟着切换要填的项）
const formMode=()=>form.elements.mode.value;
function render(next){
  if(next){game=next;clockOffset=next.now-Date.now();}if(!game)return;
  const s=game,c=s.config,r=s.round,guess=c.mode==='guess',duel=!guess;
  const turn=duel&&r?.mode==='duel'?s.players.find(p=>p.id===r.turn_id):null,hostTurn=s.phase==='running'&&!!turn&&turn.id===s.host_id;
  const stage=r?.mode==='duel'&&r.stage?`加赛${r.stage>1?r.stage:''} · `:'';
  $('#dice-status').textContent=s.phase==='running'?(guess?`第 ${r.number} 局 · 竞猜中 · 猜好了点「开摇」`:turn?`第 ${r.number} 局 · ${stage}轮到 ${hostTurn?'👑 ':''}${turn.name}`:'进行中')
    :s.phase==='finished'?'本局结束 · 点「下一局」继续':{enrolling:guess?'等你点开始':'弹幕报名中',paused:'游戏已暂停'}[s.phase];
  $('#dice-start').textContent=s.phase==='paused'?'继续游戏':'开始游戏';
  $('#dice-start').disabled=pending||!['enrolling','paused'].includes(s.phase);
  $('#dice-start').hidden=!['enrolling','paused'].includes(s.phase);
  // 「摇」：比点数 = 轮到主播自己就自己摇、轮到别人就替他摇；猜大小 = 开摇
  const roll=$('#dice-roll');
  roll.hidden=s.phase!=='running';roll.disabled=pending||busy();
  roll.textContent=guess?'开摇':hostTurn?'主播摇':turn?`替 ${turn.name} 摇`:'摇';
  roll.classList.toggle('dice-host-roll',guess||hostTurn);
  $('#dice-hint').textContent=guess?`观众发「${c.big_keyword}」或「${c.small_keyword}」竞猜，可以改主意`:hostTurn?`轮到主播：点「主播摇」或者发弹幕「${c.roll_keyword}」`:`轮到谁谁发弹幕「${c.roll_keyword}」；挂机的人可以替他摇`;
  $('#dice-hint').hidden=s.phase!=='running';
  $('#dice-pause').hidden=s.phase!=='running';$('#dice-pause').disabled=pending;
  $('#dice-restart').hidden=!['running','paused','finished'].includes(s.phase);$('#dice-restart').disabled=pending;
  $('#dice-restart').textContent=s.phase==='finished'?'下一局':'重开本局';$('#dice-restart').classList.toggle('lottery-spin',s.phase==='finished');$('#dice-restart').classList.toggle('text-button',s.phase!=='finished');
  $('#dice-host-join').hidden=guess||s.players.some(p=>p.id===s.host_id);$('#dice-host-join').disabled=pending;
  $('#dice-reset').disabled=pending;
  for(const el of form.elements)el.disabled=pending;
  const configStamp=JSON.stringify(c);
  if(!dirty&&stamp!==configStamp){stamp=configStamp;for(const key of ['mode','dice','rule','keyword','roll_keyword','big_keyword','small_keyword'])form.elements[key].value=c[key];}
  renderFields();
  const playing=['running','paused'].includes(s.phase);
  $('#dice-form-note').textContent=playing?(guess?'游戏中也能改，保存后马上生效：改骰子数这局马上换上（猜过的照样算）；换玩法这局作废':'游戏中也能改，保存后马上生效：改了骰子数、输赢，这局马上按新设置重开（人不变）；换玩法这局作废'):s.phase==='finished'?'改完点保存，下一局生效':'';
  $('#dice-players-card').hidden=guess;$('#dice-guesses-card').hidden=!guess;
  $('#dice-count').textContent=s.players.length;
  $('#dice-history-title').textContent=guess?'开盅记录':'摇骰记录';
  renderHistory();renderOrder();renderGuesses();renderBoard();renderVolume();connectionNote();
}
// 比点数、猜大小各自要填的项；说明跟着玩法换
function renderFields(){
  const mode=formMode(),c=game.config,n=Number(form.elements.dice.value)||c.dice;
  form.querySelector('.dice-duel-fields').hidden=mode!=='duel';form.querySelector('.dice-guess-fields').hidden=mode!=='guess';
  for(const el of form.querySelectorAll('.dice-duel-fields input,.dice-duel-fields select'))el.required=mode==='duel';
  for(const el of form.querySelectorAll('.dice-guess-fields input'))el.required=mode==='guess';
  const mid=n*3.5,small=`${n}～${Math.ceil(mid)-1}`,big=`${Math.floor(mid)+1}～${n*6}`;
  $('#dice-rules-help').textContent=mode==='guess'
    ?`主播点「开始游戏」后，所有观众发「${form.elements.big_keyword.value||'大'}」或「${form.elements.small_keyword.value||'小'}」竞猜（整句一样才算，「大家好」不算），猜错了再发一次就能改。没有倒计时：猜好了主播点「开摇」，或者主播自己发弹幕「${form.elements.roll_keyword.value||'摇'}」；开盅后点「下一局」。${n} 颗骰子：${small} 点是小，${big} 点是大${n%2?'':`，正好 ${mid} 点是「和」，大小都不算对`}。猜对的记一分，榜单按猜对次数排。`
    :`观众发「${form.elements.keyword.value||'参与'}」报名（最多 ${game.max_players} 人），至少两人才能开始。每局自动打乱顺序，轮到谁谁发「${form.elements.roll_keyword.value||'摇'}」摇一次，全员摇完${form.elements.rule.value==='low'?'点数最小的输（受罚）':'点数最大的赢'}；一样的人加赛，直到分出来；一局结束后点「下一局」。游戏中有人报名会排到下一局；有人挂机可以点「替 TA 摇」。骰子点数全一样是「豹子」，画面会放烟花。`;
}
function renderHistory(){
  const s=game,c=s.config,guess=c.mode==='guess',r=s.round;
  const list=guess?s.guess_history||[]:r?.mode==='duel'?r.rolls:[];
  const hs=JSON.stringify([guess,r?.number,list.map(x=>x.time),r?.result?.id,r?.ties?.length]);
  if(hs===historyStamp)return;historyStamp=hs;
  const rows=guess?list.map(x=>`<li><span class="dice-pips">${pips(x.values)}</span><div><strong>第 ${x.number} 局 · ${x.total} 点 · ${x.outcome==='tie'?'和':escapeHtml(sideName(x.outcome,c))}${x.triple?' · 豹子':''}</strong><span>猜${escapeHtml(c.big_keyword)} ${x.big} 人 · 猜${escapeHtml(c.small_keyword)} ${x.small} 人 · ${x.by==='auto'?'倒计时到了自动开摇':x.by==='anchor'?'主播发弹幕开摇':'主播点开摇'}</span></div></li>`)
    :list.map(x=>`<li><span class="dice-pips">${pips(x.values)}</span><div><strong>${x.anchor?'👑 ':''}${escapeHtml(x.name)} · ${x.total} 点${x.triple?' · 豹子':''}</strong><span>${x.stage?`加赛${x.stage>1?x.stage:''} · `:''}${x.host?'主播替他摇':'自己摇的'}</span></div><span class="roulette-shot-no">#${x.number}</span></li>`);
  if(!guess&&r?.mode==='duel'&&r.result)rows.unshift(`<li class="dice-result-row"><span class="dice-result ${r.result.kind}">${r.result.kind==='win'?'赢':'输'}</span><div><strong>${escapeHtml(r.result.name)} · ${r.result.total} 点</strong><span>${r.result.kind==='win'?'点数最大，赢了这局':'点数最小，这局受罚'}</span></div></li>`);
  $('#dice-history').innerHTML=rows.length?rows.join(''):'<li class="lottery-empty">暂无记录</li>';
}
function renderOrder(){
  const s=game,r=s.round?.mode==='duel'?s.round:null,current=['running','paused'].includes(s.phase)?r?.turn_id:null;
  // 这局每人摇出来的点数（加赛时看加赛这一轮的）
  const scores=r?r.stage_rolls:{},result=s.phase==='finished'?r?.result:null;
  const nextStamp=JSON.stringify([s.players.map(p=>[p.id,p.name,p.face,p.status]),current,pending,kickArmed,s.host_id,scores,result,r?.contenders]);
  if(nextStamp===orderStamp)return;orderStamp=nextStamp;
  const ids=r?.order||[],sorted=[...s.players].sort((a,b)=>(ids.indexOf(a.id)+1||99)-(ids.indexOf(b.id)+1||99));
  order.innerHTML=sorted.length?sorted.map((p,i)=>{
    const name=escapeHtml(p.name),armed=kickArmed===p.id,host=p.id===s.host_id,score=scores?.[p.id];
    const out=r&&s.phase!=='enrolling'&&r.stage>0&&!r.contenders.includes(p.id)&&p.status!=='waiting';
    const tag=p.status==='waiting'?' <em class="waiting">下局上</em>':result?.id===p.id?` <em class="${result.kind}">${result.kind==='win'?'赢了':'受罚'}</em>`:out?' <em class="waiting">不用加赛</em>':'';
    return `<li data-player-id="${escapeHtml(p.id)}" class="${p.id===current?'current-turn':''} ${out?'is-out':''}"><span class="bomb-order-number">${i+1}</span>${avatar(p)}<span class="bomb-order-name" title="${name}">${name}${tag}</span>${score!==undefined?`<b class="dice-score">${score}</b>`:''}<button class="bomb-host-toggle${host?' active':''}" data-host aria-pressed="${host}" aria-label="${host?'取消主播标记':'把'+name+'设为主播'}" title="${host?'这是主播账号，再点取消':'设为主播：主播自己的弹幕和控制台「主播摇」都算这个账号'}" ${pending?'disabled':''}>👑</button><button class="bomb-kick${armed?' armed':''}" data-kick aria-label="${armed?'确认踢出':'踢出'}${name}" ${pending?'disabled':''}>${armed?'确认':'踢出'}</button></li>`;
  }).join(''):`<li class="lottery-empty">暂无玩家：让观众发弹幕「${escapeHtml(s.config.keyword)}」</li>`;
}
function renderGuesses(){
  const s=game,c=s.config,g=s.round?.mode==='guess'?s.round.guesses:null;
  const next=JSON.stringify([g,c.big_keyword,c.small_keyword,s.round?.outcome]);
  if(next===guessStamp)return;guessStamp=next;
  $('#dice-big-label').textContent=c.big_keyword;$('#dice-small-label').textContent=c.small_keyword;
  $('#dice-guess-total').textContent=g?.total||0;
  for(const pick of ['big','small']){
    const side=g?.[pick]||{count:0,recent:[]},win=s.phase==='finished'&&s.round?.outcome===pick;
    $(`#dice-${pick}-count`).textContent=side.count;
    $(`#dice-${pick}-count`).parentElement.classList.toggle('won',win);
    $(`#dice-${pick}-list`).innerHTML=side.recent.slice(0,12).map(x=>`<li>${avatar(x)}<span title="${escapeHtml(x.name)}">${escapeHtml(x.name)}</span></li>`).join('')+(side.count>12?`<li class="dice-more">还有 ${side.count-12} 人</li>`:'');
  }
}
// 排行榜（跨局累计，「重新报名」不清，单独有「清空榜单」）
function renderBoard(){
  const list=game.leaderboard||[],kind=game.board_kind,next=JSON.stringify([kind,list]);
  $('#dice-board-clear').disabled=pending||!list.length;
  if(next===boardStamp)return;boardStamp=next;
  $('#dice-board-title').textContent={wins:'运气王',losses:'倒霉榜',guess:'猜得最准'}[kind];
  const value=x=>kind==='guess'?`猜对 <b>${x.value}</b> / ${x.played} 局${x.best>1?` · 最多连对 ${x.best}`:''}`:kind==='losses'?`受罚 <b>${x.value}</b> / ${x.played} 局`:`赢 <b>${x.value}</b> / ${x.played} 局`;
  $('#dice-board').innerHTML=list.length?list.map((x,i)=>`<li><span class="roulette-rank">${['🥇','🥈','🥉'][i]||i+1}</span>${avatar(x)}<span class="bomb-order-name" title="${escapeHtml(x.name)}">${escapeHtml(x.name)}</span><span class="roulette-survived">${value(x)}</span></li>`).join(''):'<li class="lottery-empty">打完一局就有榜单</li>';
}
let volumeStamp='';
function renderVolume(){
  const value=game.config.effects_volume??100;
  if(String(value)===volumeStamp)return;volumeStamp=String(value);
  $('#dice-effects-volume').value=value;$('#dice-effects-out').textContent=value?value+'%':'关';
}
// 试听：在控制台预览里按滑块上的音量摇一下（预览静音时也放）
function trySound(){try{$('#dice-frame').contentWindow?.diceTrySound?.(Number($('#dice-effects-volume').value)/100);}catch{}}
function armKick(id){clearTimeout(kickTimer);kickArmed=id;kickTimer=setTimeout(()=>{kickArmed=null;render();},3000);render();}
async function action(input){
  if(pending)return;
  pending=true;render();
  try{const result=await api('/api/dice/action',input);render(result.state);return result.state;}
  finally{pending=false;render();}
}
const run=work=>async event=>{event?.preventDefault();try{await work(event);}catch(error){toast(error.message,true);}};
form.addEventListener('input',()=>{dirty=true;render();});
form.addEventListener('change',()=>{dirty=true;render();});
async function saveSettings(){
  const f=form.elements;
  await action({action:'configure',config:{mode:f.mode.value,dice:Number(f.dice.value),rule:f.rule.value,keyword:f.keyword.value,roll_keyword:f.roll_keyword.value,big_keyword:f.big_keyword.value,small_keyword:f.small_keyword.value}});
  dirty=false;stamp='';render();
}
form.addEventListener('submit',run(async()=>{
  const before={mode:game.config.mode,round:game.round?.number,dice:game.round?.dice};
  await saveSettings();
  const r=game.round,c=game.config;
  toast(c.mode!==before.mode?`已换成${c.mode==='guess'?'猜大小':'比点数'}，点「开始游戏」开第一局`
    :r&&r.number!==before.round&&['running','paused'].includes(game.phase)?`已保存：这局马上按 ${r.dice} 颗骰子重开`
    :r&&r.dice!==before.dice&&r.mode==='guess'?`已保存：这局马上换成 ${r.dice} 颗骰子`:'摇骰子设置已保存');
}));
order.onclick=run(async event=>{
  const row=event.target.closest('[data-player-id]');if(!row)return;
  const id=row.dataset.playerId,player=game.players.find(p=>p.id===id);
  const kick=event.target.closest('[data-kick]');
  if(kick&&!kick.disabled){if(kickArmed!==id)return armKick(id);clearTimeout(kickTimer);kickArmed=null;await action({action:'kick',id});toast(`已踢出 ${player?.name}`);return;}
  const crown=event.target.closest('[data-host]');
  if(crown&&!crown.disabled){const on=game.host_id===id;await action({action:'set_host',id:on?null:id});toast(on?'已取消主播标记':`已把 ${player?.name} 设为主播`);}
});
$('#dice-start').onclick=run(async()=>{
  if(pending)return;
  if(game.phase==='paused')return action({action:'resume'});
  // 改了设置没点保存：先替主播保存，再开局
  if(dirty){await saveSettings();toast('设置已自动保存');}
  // 名单以服务器为准，免得控制台还没收到最新报名
  render(await api('/api/dice/state'));
  if(game.config.mode==='duel'&&game.players.length<2)throw new Error(`比点数至少要 2 人，现在只有 ${game.players.length} 人报名：让观众发弹幕「${game.config.keyword}」，或点「主播加入」`);
  await action({action:'start'});
});
$('#dice-pause').onclick=run(()=>action({action:'pause'}));
$('#dice-roll').onclick=run(()=>action({action:'roll'}));
const volume=$('#dice-effects-volume');
volume.addEventListener('input',()=>{$('#dice-effects-out').textContent=volume.value>0?volume.value+'%':'关';});
volume.addEventListener('change',run(async()=>{const result=await api('/api/dice/action',{action:'volume',effects_volume:Number(volume.value)});render(result.state);trySound();}));
$('#dice-sound-try').onclick=trySound;
$('#dice-restart').onclick=run(async()=>{if(dirty){await saveSettings();toast('设置已自动保存');}await action({action:'restart'});});
$('#dice-board-clear').onclick=run(async()=>{if(!confirm('清空摇骰子的排行榜（比点数和猜大小都清）？'))return;await action({action:'clear_stats'});toast('榜单已清空');});
$('#dice-host-join').onclick=run(async()=>{await action({action:'host_join'});toast('主播已加入：之后主播自己发的弹幕也认得出来');});
$('#dice-reset').onclick=()=>$('#dice-reset-dialog').showModal();
$('#dice-confirm-reset').onclick=run(async()=>{await action({action:'reset'});dirty=false;stamp='';render();$('#dice-reset-dialog').close();});
$('#dice-open').onclick=()=>window.open('/dice/','_blank');
$('#dice-copy').onclick=run(async()=>{await navigator.clipboard.writeText(location.origin+'/dice/');toast('摇骰子画面地址已复制，直播软件使用 1280 × 720');});
// 预览声音开关：存在本机，预览画面（同源 iframe）每次出声前读这个值
const MUTE_KEY='dice-preview-muted';
function previewMuted(){try{return localStorage.getItem(MUTE_KEY)==='1';}catch{return false;}}
function renderMute(){const on=!previewMuted();$('#dice-mute').textContent=on?'🔊 预览有声':'🔇 预览静音';$('#dice-mute').title=on?'点一下让预览静音（直播画面不受影响）':'点一下让预览出声';}
$('#dice-mute').onclick=()=>{try{localStorage.setItem(MUTE_KEY,previewMuted()?'0':'1');}catch{}renderMute();};
renderMute();
addEventListener('dice-state',event=>render(event.detail));
addEventListener('console-state',connectionNote);
// 「摇」按钮在开盅前是灰的，到点自己亮起来
setInterval(()=>{if(game?.phase==='running'&&!document.hidden)render();},500);
async function load(){render(await api('/api/dice/state'));}
addEventListener('view-changed',event=>{if(event.detail==='dice')load().catch(error=>toast(error.message,true));});
load().catch(error=>toast(error.message,true));
