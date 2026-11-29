import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';

const form=$('#blackjack-settings'),order=$('#blackjack-order');
const SUIT={S:'♠',H:'♥',C:'♣',D:'♦'};
const RESULT={win:'赢',blackjack:'黑杰克',push:'平',lose:'输'};
let game,pending=false,dirty=false,stamp='',historyStamp='',orderStamp='',boardStamp='',kickArmed=null,kickTimer=0,clockOffset=0;
const serverNow=()=>Date.now()+clockOffset;
function connectionNote(){$('#blackjack-live-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'请先连接直播间';}
// 牌还在发、庄家还在亮牌：服务器记着下一次最早什么时候能操作
function busy(){const r=game?.round;return !!r&&serverNow()<(r.next_action_at||0);}
const card=code=>code?`<b class="bj-card ${'HD'.includes(code.slice(-1))?'red':''}">${code.slice(0,-1)}${SUIT[code.slice(-1)]}</b>`:'<b class="bj-card back">?</b>';
const avatar=x=>`<span class="bomb-order-avatar">${x.face?`<img src="/api/avatar?url=${encodeURIComponent(x.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(x.name||'？')[0]||'？')}</span>`;
function render(next){
  if(next){game=next;clockOffset=next.now-Date.now();}if(!game)return;
  const s=game,c=s.config,r=s.round,dealerTurn=s.phase==='running'&&r?.turn_id==='dealer',turn=r&&!dealerTurn?s.players.find(p=>p.id===r.turn_id):null;
  const h=turn&&r.hands[turn.id],flipping=dealerTurn&&serverNow()<(r.dealer.revealed_at||0);
  $('#blackjack-status').textContent=s.phase==='running'?(dealerTurn?(flipping?'翻开庄家的暗牌…':`轮到庄家（你）· ${r.dealer.total} 点 · 要还是停？`):turn?`第 ${r.number} 局 · 轮到 ${turn.name}（${h.total} 点）`:'发牌中'):s.phase==='finished'?(busy()?'亮结果中…':'本局结束 · 点「下一局」继续'):{enrolling:'弹幕入座中',paused:'游戏已暂停'}[s.phase];
  $('#blackjack-start').textContent=s.phase==='paused'?'继续游戏':'开始游戏';
  $('#blackjack-start').disabled=pending||!['enrolling','paused'].includes(s.phase);
  $('#blackjack-start').hidden=!['enrolling','paused'].includes(s.phase);
  // 要牌 / 停牌：庄家回合就是主播（庄家）自己的操作；轮到观众就是替他（挂机的人）
  for(const [id,label] of [['hit','要牌'],['stand','停牌']]){
    const b=$('#blackjack-'+id);b.hidden=s.phase!=='running'||!turn&&!dealerTurn;b.disabled=pending||busy();
    b.textContent=dealerTurn?`庄家${label}`:turn?`替 ${turn.name} ${label}`:label;
  }
  $('#blackjack-hit').classList.toggle('bj-dealer',dealerTurn);$('#blackjack-stand').classList.toggle('bj-dealer',dealerTurn);
  // 庄家回合：列出停着等比的人和点数，主播好决定要不要
  const standing=dealerTurn?r.order.filter(id=>r.hands[id]?.state==='stand').map(id=>`${s.players.find(p=>p.id===id)?.name||'？'} ${r.hands[id].total}`):[];
  $('#blackjack-hint').textContent=dealerTurn?`你是庄家：点按钮或自己发弹幕「${c.hit_keyword}」「${c.stand_keyword}」· 要比的：${standing.join('、')}`:`轮到谁谁发弹幕「${c.hit_keyword}」或「${c.stand_keyword}」；挂机的人可以替他`;
  $('#blackjack-hint').hidden=s.phase!=='running';
  $('#blackjack-pause').hidden=s.phase!=='running';$('#blackjack-pause').disabled=pending;
  $('#blackjack-restart').hidden=!['running','paused','finished'].includes(s.phase);$('#blackjack-restart').disabled=pending||busy();
  $('#blackjack-restart').textContent=s.phase==='finished'?'下一局':'重开本局';$('#blackjack-restart').classList.toggle('lottery-spin',s.phase==='finished');$('#blackjack-restart').classList.toggle('text-button',s.phase!=='finished');
  $('#blackjack-reset').disabled=pending;
  for(const el of form.elements)el.disabled=pending;
  const configStamp=JSON.stringify(c);
  if(!dirty&&stamp!==configStamp){stamp=configStamp;for(const key of ['keyword','hit_keyword','stand_keyword'])form.elements[key].value=c[key];}
  const f=form.elements;
  $('#blackjack-rules-help').textContent=`庄家就是主播。观众发「${f.keyword.value||'参与'}」入座（最多 ${s.max_players} 人），一个人也能开。每局自动打乱顺序、重新洗牌，每人两张牌，庄家一张明牌一张暗牌。轮到谁谁发「${f.hit_keyword.value||'要'}」再拿一张、发「${f.stand_keyword.value||'停'}」（或「不${f.hit_keyword.value||'要'}」）就不要了；超过 21 点爆牌直接输，两张牌正好 21 点是「黑杰克」。大家都停了，庄家的暗牌自动翻开，轮到你：点「庄家要牌 / 庄家停牌」，或者自己发弹幕「${f.hit_keyword.value||'要'}」「${f.stand_keyword.value||'停'}」（常规玩法是不到 17 点就要）；你停牌、爆牌或者到 21 点就比大小：比庄家大就赢，一样大算平，庄家爆牌时没爆的人都赢。观众都爆了、或者庄家两张就是 21 点，不用你操作直接比。A 算 1 或 11，J、Q、K 算 10。没有倒计时：挂机的人点「替 TA 要牌 / 停牌」或者踢掉；一局结束点「下一局」。`;
  $('#blackjack-count').textContent=s.players.length;
  renderHistory();renderOrder();renderBoard();renderVolume();connectionNote();
}
function renderHistory(){
  const r=game.round,list=r?.log||[],hs=JSON.stringify([r?.number,list.map(x=>x.time),r?.results]);
  if(hs===historyStamp)return;historyStamp=hs;
  const rows=list.map(x=>`<li><span class="bj-move ${x.dealer?'dealer':x.state}">${x.dealer?'庄家':''}${x.move==='hit'?'要牌':'停牌'}</span><div><strong>${escapeHtml(x.name)} · ${x.total} 点${x.state==='bust'?' · 爆牌':''}</strong><span>${x.move==='hit'?`拿到 ${card(x.card)}`:'不要了'}${x.host&&!x.dealer?' · 主播替他':''}</span></div></li>`);
  if(r?.results){
    const d=r.dealer;
    rows.unshift(`<li class="bj-dealer-row"><span class="bj-move dealer">庄家</span><div><strong>${d.total} 点${d.blackjack?' · 黑杰克':d.bust?' · 爆牌':''}</strong><span>${d.cards.map(c=>card(c.code)).join(' ')}</span></div></li>`);
  }
  $('#blackjack-history').innerHTML=rows.length?rows.join(''):'<li class="lottery-empty">暂无记录</li>';
}
function renderOrder(){
  const s=game,r=s.round,current=['running','paused'].includes(s.phase)?r?.turn_id:null;
  const nextStamp=JSON.stringify([s.players.map(p=>[p.id,p.name,p.face,p.status]),current,pending,kickArmed,r?.hands,r?.results]);
  if(nextStamp===orderStamp)return;orderStamp=nextStamp;
  const ids=r?.order||[],sorted=[...s.players].sort((a,b)=>(ids.indexOf(a.id)+1||99)-(ids.indexOf(b.id)+1||99));
  order.innerHTML=sorted.length?sorted.map((p,i)=>{
    const name=escapeHtml(p.name),armed=kickArmed===p.id,h=r?.hands[p.id],res=r?.results?.[p.id];
    const tag=p.status==='waiting'?'<em class="waiting">下局上</em>':res?`<em class="${res}">${RESULT[res]}</em>`:h?.state==='bust'?'<em class="lose">爆牌</em>':h?.state==='blackjack'?'<em class="blackjack">黑杰克</em>':h?.state==='stand'?'<em class="waiting">停牌</em>':'';
    return `<li data-player-id="${escapeHtml(p.id)}" class="${p.id===current?'current-turn':''}"><span class="bomb-order-number">${i+1}</span>${avatar(p)}<span class="bomb-order-name" title="${name}">${name}${tag}</span>${h?`<b class="dice-score">${h.total}</b>`:''}<button class="bomb-kick${armed?' armed':''}" data-kick aria-label="${armed?'确认踢出':'踢出'}${name}" ${pending?'disabled':''}>${armed?'确认':'踢出'}</button></li>`;
  }).join(''):`<li class="lottery-empty">暂无玩家：让观众发弹幕「${escapeHtml(s.config.keyword)}」</li>`;
}
function renderBoard(){
  const list=game.leaderboard||[],next=JSON.stringify(list);
  $('#blackjack-board-clear').disabled=pending||!list.length;
  if(next===boardStamp)return;boardStamp=next;
  $('#blackjack-board').innerHTML=list.length?list.map((x,i)=>`<li><span class="roulette-rank">${['🥇','🥈','🥉'][i]||i+1}</span>${avatar(x)}<span class="bomb-order-name" title="${escapeHtml(x.name)}">${escapeHtml(x.name)}</span><span class="roulette-survived">赢 <b>${x.wins}</b> / ${x.played} 局${x.blackjacks?` · 黑杰克 ${x.blackjacks}`:''}</span></li>`).join(''):'<li class="lottery-empty">打完一局就有榜单</li>';
}
let volumeStamp='';
function renderVolume(){
  const value=game.config.effects_volume??100;
  if(String(value)===volumeStamp)return;volumeStamp=String(value);
  $('#blackjack-effects-volume').value=value;$('#blackjack-effects-out').textContent=value?value+'%':'关';
}
function trySound(){try{$('#blackjack-frame').contentWindow?.blackjackTrySound?.(Number($('#blackjack-effects-volume').value)/100);}catch{}}
function armKick(id){clearTimeout(kickTimer);kickArmed=id;kickTimer=setTimeout(()=>{kickArmed=null;render();},3000);render();}
async function action(input){
  if(pending)return;
  pending=true;render();
  try{const result=await api('/api/blackjack/action',input);render(result.state);return result.state;}
  finally{pending=false;render();}
}
const run=work=>async event=>{event?.preventDefault();try{await work(event);}catch(error){toast(error.message,true);}};
form.addEventListener('input',()=>{dirty=true;render();});
async function saveSettings(){
  const f=form.elements;
  await action({action:'configure',config:{keyword:f.keyword.value,hit_keyword:f.hit_keyword.value,stand_keyword:f.stand_keyword.value}});
  dirty=false;stamp='';render();
}
form.addEventListener('submit',run(async()=>{await saveSettings();toast('21点设置已保存');}));
order.onclick=run(async event=>{
  const row=event.target.closest('[data-player-id]');if(!row)return;
  const id=row.dataset.playerId,player=game.players.find(p=>p.id===id);
  const kick=event.target.closest('[data-kick]');
  if(kick&&!kick.disabled){if(kickArmed!==id)return armKick(id);clearTimeout(kickTimer);kickArmed=null;await action({action:'kick',id});toast(`已踢出 ${player?.name}`);return;}
});
$('#blackjack-start').onclick=run(async()=>{
  if(pending)return;
  if(game.phase==='paused')return action({action:'resume'});
  if(dirty){await saveSettings();toast('设置已自动保存');}
  render(await api('/api/blackjack/state'));
  if(!game.players.length)throw new Error(`还没有人入座：让观众发弹幕「${game.config.keyword}」`);
  await action({action:'start'});
});
$('#blackjack-pause').onclick=run(()=>action({action:'pause'}));
$('#blackjack-hit').onclick=run(()=>action({action:'hit'}));
$('#blackjack-stand').onclick=run(()=>action({action:'stand'}));
const volume=$('#blackjack-effects-volume');
volume.addEventListener('input',()=>{$('#blackjack-effects-out').textContent=volume.value>0?volume.value+'%':'关';});
volume.addEventListener('change',run(async()=>{const result=await api('/api/blackjack/action',{action:'volume',effects_volume:Number(volume.value)});render(result.state);trySound();}));
$('#blackjack-sound-try').onclick=trySound;
$('#blackjack-restart').onclick=run(async()=>{if(dirty){await saveSettings();toast('设置已自动保存');}await action({action:'restart'});});
$('#blackjack-board-clear').onclick=run(async()=>{if(!confirm('清空 21 点赢家榜？'))return;await action({action:'clear_stats'});toast('榜单已清空');});
$('#blackjack-reset').onclick=()=>$('#blackjack-reset-dialog').showModal();
$('#blackjack-confirm-reset').onclick=run(async()=>{await action({action:'reset'});dirty=false;stamp='';render();$('#blackjack-reset-dialog').close();});
$('#blackjack-open').onclick=()=>window.open('/blackjack/','_blank');
$('#blackjack-copy').onclick=run(async()=>{await navigator.clipboard.writeText(location.origin+'/blackjack/');toast('21点画面地址已复制，直播软件使用 1280 × 720');});
const MUTE_KEY='blackjack-preview-muted';
function previewMuted(){try{return localStorage.getItem(MUTE_KEY)==='1';}catch{return false;}}
function renderMute(){const on=!previewMuted();$('#blackjack-mute').textContent=on?'🔊 预览有声':'🔇 预览静音';$('#blackjack-mute').title=on?'点一下让预览静音（直播画面不受影响）':'点一下让预览出声';}
$('#blackjack-mute').onclick=()=>{try{localStorage.setItem(MUTE_KEY,previewMuted()?'0':'1');}catch{}renderMute();};
renderMute();
addEventListener('blackjack-state',event=>render(event.detail));
addEventListener('console-state',connectionNote);
// 按钮在牌发完之前是灰的，到点自己亮起来
setInterval(()=>{if(game&&['running','finished'].includes(game.phase)&&!document.hidden)render();},400);
async function load(){render(await api('/api/blackjack/state'));}
addEventListener('view-changed',event=>{if(event.detail==='blackjack')load().catch(error=>toast(error.message,true));});
load().catch(error=>toast(error.message,true));
