import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';

const form=$('#roulette-settings'),order=$('#roulette-order');
const CHARACTERS=['gambler','sheriff','cowgirl','gunslinger'],CHARACTER_NAMES={gambler:'赌徒',sheriff:'警长',cowgirl:'女枪手',gunslinger:'游侠'};
let game,pending=false,dirty=false,stamp='',historyStamp='',orderStamp='',boardStamp='',kickArmed=null,kickTimer=0,clockOffset=0;
function connectionNote(){
  $('#roulette-live-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'请先连接直播间';
}
const volleyOf=shot=>shot.chambers||[shot.chamber];
// 动画还没演完（开枪的动画、跳过后的 1.5 秒）：服务器记着下一枪最早什么时候能开
function busy(){const r=game?.round;return !!r&&Date.now()+clockOffset<(r.next_shot_at||0);}
const percent=p=>p>=1?'必中':Math.round(p*100)+'%';
function volleyRisk(live,left,n){let safe=1;for(let i=0;i<n;i++)safe*=Math.max(0,left-live-i)/(left-i);return 1-safe;}
// 主播开几枪：输入框里的数，限制在 1～弹巢剩下的格数
function shotCount(){const left=game?.round?.odds?.left||1,n=Math.round(Number($('#roulette-shots').value)||1);return Math.max(1,Math.min(left,n));}
function render(next){
  if(next){game=next;clockOffset=next.now-Date.now();}if(!game)return;
  const s=game,enrolling=s.phase==='enrolling',r=s.round,turn=r&&s.players.find(p=>p.id===r.turn_id);
  const odds=r?.odds,pct=odds?Math.round(odds.live/odds.left*100):null,countdown=s.phase==='finished'&&r?.next_round_at?Math.max(0,Math.ceil((r.next_round_at-Date.now()-clockOffset)/1000)):null;
  const hostTurn=s.phase==='running'&&!!turn&&turn.id===s.host_id;
  $('#roulette-status').textContent=s.phase==='running'&&turn?`第 ${r.number||1} 局 · 轮到 ${hostTurn?'👑 ':''}${turn.name} · 中弹率 ${pct}%`:s.phase==='finished'?(countdown!==null?`本局结束 · ${countdown} 秒后自动开下一局`:'本局结束 · 等你开下一局'):{enrolling:'弹幕报名中',running:'进行中',paused:'游戏已暂停'}[s.phase];
  $('#roulette-start').textContent=s.phase==='paused'?'继续游戏':'开始游戏';
  // 按钮不再悄悄变灰：设置没保存、人数不够，都在点的时候说清楚（见下面的 start 处理）
  $('#roulette-start').disabled=pending||!['enrolling','paused'].includes(s.phase);
  $('#roulette-start').hidden=!['enrolling','paused'].includes(s.phase);
  // 轮到主播自己：能选连开几枪；轮到观众：只能替他扣一下
  $('#roulette-shots-wrap').hidden=!hostTurn;$('#roulette-shots').max=odds?.left||99;$('#roulette-shots').disabled=pending;
  renderSkip();
  $('#roulette-fire').hidden=s.phase!=='running';$('#roulette-fire').disabled=pending||busy();
  const n=hostTurn?shotCount():1;
  $('#roulette-fire').textContent=hostTurn?(n>1?`主播连开 ${n} 枪 · 中弹 ${percent(volleyRisk(odds.live,odds.left,n))}`:'主播开枪'):turn?`替 ${turn.name} 扣扳机`:'扣扳机';
  $('#roulette-fire').classList.toggle('roulette-host-fire',hostTurn);
  $('#roulette-hint').textContent=hostTurn?'轮到主播：选好枪数点按钮，或者直接发弹幕「开枪3」':'在预览里点弹巢 = 替轮到的人扣扳机';
  $('#roulette-pause').hidden=s.phase!=='running';$('#roulette-pause').disabled=pending;
  $('#roulette-restart').hidden=!['running','paused','finished'].includes(s.phase);$('#roulette-restart').disabled=pending;
  $('#roulette-restart').textContent=s.phase==='finished'?'马上开下一局':'重开本轮';$('#roulette-restart').classList.toggle('lottery-spin',s.phase==='finished');$('#roulette-restart').classList.toggle('text-button',s.phase!=='finished');
  $('#roulette-hold').hidden=countdown===null;$('#roulette-hold').disabled=pending;
  $('#roulette-hint').hidden=s.phase!=='running';
  $('#roulette-host-join').hidden=s.players.some(p=>p.id===s.host_id);$('#roulette-host-join').disabled=pending;
  $('#roulette-reset').disabled=pending;
  // 设置随时能改：口令马上生效；弹巢、子弹、玩法从下一局开始（想马上用就点「重开本轮」）
  const playing=['running','paused'].includes(s.phase);
  for(const el of form.elements)el.disabled=pending;
  $('#roulette-form-note').textContent=playing?'游戏中也能改，保存后马上生效：改了弹巢、子弹、玩法，这局会马上重新装弹（人和顺序不变）':s.phase==='finished'?'改完点保存，下一局生效':'';
  $('#roulette-count').textContent=s.players.length;
  const configStamp=JSON.stringify(s.config);
  if(!dirty&&stamp!==configStamp){stamp=configStamp;for(const key of ['keyword','fire_keyword','skip_keyword','chambers','bullets','skips','auto_next_seconds','mode'])form.elements[key].value=s.config[key];}
  form.elements.bullets.max=Math.max(1,Number(form.elements.chambers.value)-1);
  // 开枪记录：开枪和跳过按时间排在一起
  const shots=r?.shots||[],skips=r?.skip_log||[],hs=JSON.stringify([r?.number,shots.map(x=>x.number),skips.map(x=>x.time)]);
  if(hs!==historyStamp){
    historyStamp=hs;
    const rows=[...shots.map(x=>({...x,kind:'shot'})),...skips.map(x=>({...x,kind:'skip'}))].sort((a,b)=>b.time-a.time).slice(0,30);
    $('#roulette-history').innerHTML=rows.length?rows.map(x=>{
      if(x.kind==='skip')return `<li><span class="roulette-shot skip">跳过</span><div><strong>${x.anchor?'👑 ':''}${escapeHtml(x.name)}</strong><span>${x.host?'主播替他跳过':'把这一枪让给下一位'} → ${escapeHtml(x.to_name||'')}${x.left!=null?` · 这局还能跳 ${x.left} 次`:''}</span></div><span class="roulette-shot-no"></span></li>`;
      const n=x.count||1,k=volleyOf(x).length;
      const what=n>1?(x.hit?`连开 ${n} 枪，第 ${k} 枪中弹`:`连开 ${n} 枪全空，活下来了`):x.hit?'中弹':'空膛，活下来了';
      return `<li><span class="roulette-shot ${x.hit?'hit':''}">${x.hit?'砰':n>1?'×'+n:'咔嗒'}</span><div><strong>${x.anchor?'👑 ':''}${escapeHtml(x.name)}</strong><span>${what}${n>1&&x.risk!=null?` · 赌命 ${percent(x.risk)}`:''}${x.auto?' · 超时自动':x.host?' · 主播代扣':''}</span></div><span class="roulette-shot-no">#${x.number}</span></li>`;
    }).join(''):'<li class="lottery-empty">暂无记录</li>';
  }
  connectionNote();renderOrder();renderBoard();renderVolume();
}
// 「跳过」按钮：轮到主播自己 = 用主播自己这局的次数；轮到观众 = 替他跳过（挂机不开枪时用），不限次数、不占他的次数
function renderSkip(){
  const s=game,r=s.round,turn=r&&s.players.find(p=>p.id===r.turn_id),hostTurn=!!turn&&turn.id===s.host_id;
  const left=turn?Math.max(0,s.config.skips-(r.skips?.[turn.id]||0)):0,others=s.players.some(p=>p.status==='alive'&&p.id!==turn?.id);
  const button=$('#roulette-skip');
  button.hidden=s.phase!=='running'||!turn;button.disabled=pending||busy()||!others||hostTurn&&!left;
  button.textContent=hostTurn?`主播跳过（还能 ${left} 次）`:turn?`替 ${turn.name} 跳过`:'跳过';
  button.title=!others?'只剩一个人在打，没人能接':hostTurn?'把这一枪让给下一位，用主播自己这局的跳过次数':'观众挂机不开枪时用：把这一枪让给下一位，不占他的跳过次数';
}
// 直播画面声音：两个滑块，拖的时候只改数字，松手才存（游戏进行中也能调）
let volumeStamp='';
function renderVolume(){
  const next=JSON.stringify([game.config.effects_volume,game.config.music_volume]);
  if(next===volumeStamp)return;volumeStamp=next;
  for(const kind of ['effects','music']){const value=game.config[kind+'_volume']??100;$(`#roulette-${kind}-volume`).value=value;$(`#roulette-${kind}-out`).textContent=value?value+'%':'关';}
}
const volumes=()=>({effects:Number($('#roulette-effects-volume').value),music:Number($('#roulette-music-volume').value)});
// 试听：在控制台预览里按滑块上的音量放一枪（预览静音时也放）
function trySound(){const v=volumes();try{$('#roulette-frame').contentWindow?.rouletteTrySound?.({effects:v.effects/100,music:v.music/100});}catch{}}
// 最强幸存者榜（跨局累计，「重新报名」不清，单独有「清空榜单」）
function renderBoard(){
  const list=game.leaderboard||[],next=JSON.stringify(list);
  $('#roulette-board-clear').disabled=pending||!list.length;
  if(next===boardStamp)return;boardStamp=next;
  $('#roulette-board').innerHTML=list.length?list.map((x,i)=>`<li><span class="roulette-rank">${['🥇','🥈','🥉'][i]||i+1}</span><span class="bomb-order-avatar">${x.face?`<img src="/api/avatar?url=${encodeURIComponent(x.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(x.name)[0]||'？')}</span><span class="bomb-order-name" title="${escapeHtml(x.name)}">${escapeHtml(x.name)}</span><span class="roulette-survived">存活 <b>${x.survived}</b> / ${x.played} 局</span></li>`).join(''):'<li class="lottery-empty">打完一局就有榜单</li>';
}
function renderOrder(){
  const s=game,r=s.round,current=s.phase==='enrolling'?null:r?.turn_id,locked=pending;
  // 每局开始都会重新洗牌，所以只有这局打着的时候调顺序才有用
  const movable=['running','paused'].includes(s.phase);
  $('#roulette-order-hint').textContent=movable?'点箭头临时调整这局的顺序 · 下局会重新洗牌 · 👑 标记主播账号':'每局开始自动打乱顺序 · 点人物图换形象 · 👑 标记主播账号';
  const nextStamp=JSON.stringify([s.players.map(p=>[p.id,p.name,p.face,p.character,p.status]),current,locked,pending,kickArmed,r?.loser_ids,s.host_id,movable,movable?r?.skips:null]);
  if(nextStamp===orderStamp)return;orderStamp=nextStamp;
  order.innerHTML=s.players.length?s.players.map((p,i)=>{
    const name=escapeHtml(p.name),armed=kickArmed===p.id,dead=p.status==='dead'||s.phase==='finished'&&r?.loser_ids.includes(p.id),host=p.id===s.host_id;
    return `<li data-player-id="${escapeHtml(p.id)}" class="${p.id===current?'current-turn':''} ${dead?'is-dead':''}"><span class="bomb-order-number">${i+1}</span><button class="roulette-character" data-character title="${CHARACTER_NAMES[p.character]}：点一下换形象" aria-label="给${name}换形象" ${pending?'disabled':''}><img src="/roulette/assets/${p.character}.webp" alt=""></button><span class="bomb-order-avatar">${p.face?`<img src="/api/avatar?url=${encodeURIComponent(p.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(p.name)[0]||'？')}</span><span class="bomb-order-name" title="${name}">${name}${dead?' <em>中弹</em>':p.status==='waiting'?' <em class="waiting">下局上</em>':''}${movable&&r?.skips?.[p.id]?` <em class="skipped">跳过×${r.skips[p.id]}</em>`:''}</span>${movable?`<span class="bomb-order-moves"><button data-move="-1" aria-label="上移${name}" ${locked||i===0?'disabled':''}>↑</button><button data-move="1" aria-label="下移${name}" ${locked||i===s.players.length-1?'disabled':''}>↓</button></span>`:''}<button class="bomb-host-toggle${host?' active':''}" data-host aria-pressed="${host}" aria-label="${host?'取消主播标记':'把'+name+'设为主播'}" title="${host?'这是主播账号：轮到时能在控制台选连开几枪。再点取消':'设为主播：主播自己的弹幕和控制台开枪都算这个账号'}" ${pending?'disabled':''}>👑</button><button class="bomb-kick${armed?' armed':''}" data-kick aria-label="${armed?'确认踢出':'踢出'}${name}" ${pending?'disabled':''}>${armed?'确认':'踢出'}</button></li>`;
  }).join(''):'<li class="lottery-empty">暂无玩家</li>';
}
function armKick(id){clearTimeout(kickTimer);kickArmed=id;kickTimer=setTimeout(()=>{kickArmed=null;render();},3000);render();}
async function action(input){
  if(pending)return;
  pending=true;render();
  try{const result=await api('/api/roulette/action',input);render(result.state);return result.state;}
  finally{pending=false;render();}
}
const run=work=>async event=>{event?.preventDefault();try{await work(event);}catch(error){toast(error.message,true);}};
form.addEventListener('input',()=>{dirty=true;render();});
async function saveSettings(){
  const f=form.elements;
  await action({action:'configure',config:{mode:f.mode.value,keyword:f.keyword.value,fire_keyword:f.fire_keyword.value,skip_keyword:f.skip_keyword.value,chambers:Number(f.chambers.value),bullets:Number(f.bullets.value),skips:Number(f.skips.value),auto_next_seconds:Number(f.auto_next_seconds.value)}});
  dirty=false;stamp='';render();
}
form.addEventListener('submit',run(async()=>{
  const before=JSON.stringify(game?.round?.rules);
  await saveSettings();
  const r=game.round,changed=['running','paused'].includes(game.phase)&&JSON.stringify(r?.rules)!==before;
  toast(changed?`已保存：这局马上换成 ${r.rules.chambers} 格 · ${r.rules.bullets} 发子弹，重新装弹`:'西部轮盘设置已保存');
}));
order.onclick=run(async event=>{
  const row=event.target.closest('[data-player-id]');if(!row)return;
  const id=row.dataset.playerId,index=game.players.findIndex(p=>p.id===id),player=game.players[index];
  const kick=event.target.closest('[data-kick]');
  if(kick&&!kick.disabled){if(kickArmed!==id)return armKick(id);clearTimeout(kickTimer);kickArmed=null;await action({action:'kick',id});toast(`已踢出 ${player?.name}`);return;}
  const crown=event.target.closest('[data-host]');
  if(crown&&!crown.disabled){const on=game.host_id===id;await action({action:'set_host',id:on?null:id});toast(on?'已取消主播标记':`已把 ${player?.name} 设为主播`);return;}
  const look=event.target.closest('[data-character]');
  if(look&&!look.disabled){const next=CHARACTERS[(CHARACTERS.indexOf(player.character)+1)%CHARACTERS.length];await action({action:'character',id,character:next});return;}
  const move=event.target.closest('[data-move]');
  if(move&&!move.disabled){const ids=game.players.map(p=>p.id),to=index+Number(move.dataset.move);ids.splice(index,1);ids.splice(to,0,id);await action({action:'reorder',ids});}
});
$('#roulette-start').onclick=run(async()=>{
  if(pending)return;
  if(game.phase==='paused')return action({action:'resume'});
  // 改了设置没点保存：先替主播保存，再开局
  if(dirty){await saveSettings();toast('设置已自动保存');}
  // 名单以服务器为准，免得控制台还没收到最新报名
  render(await api('/api/roulette/state'));
  const need=game.config.mode==='elimination'?2:1;
  if(game.players.length<need)throw new Error(need===2?`淘汰赛至少要 2 人，现在只有 ${game.players.length} 人报名`:`还没有人报名：让观众发弹幕「${game.config.keyword}」`);
  await action({action:'start'});
});
$('#roulette-pause').onclick=run(()=>action({action:'pause'}));
$('#roulette-fire').onclick=run(()=>{const r=game.round,turn=game.players.find(p=>p.id===r?.turn_id);return action({action:'fire',...(turn&&turn.id===game.host_id?{count:shotCount()}:{})});});
$('#roulette-shots').addEventListener('input',()=>render());
$('#roulette-skip').onclick=run(async()=>{const turn=game.players.find(p=>p.id===game.round?.turn_id);await action({action:'skip'});toast(turn?`${turn.name} 跳过了这一枪`:'已跳过');});
for(const kind of ['effects','music']){
  const input=$(`#roulette-${kind}-volume`);
  input.addEventListener('input',()=>{$(`#roulette-${kind}-out`).textContent=input.value>0?input.value+'%':'关';});
  input.addEventListener('change',run(async()=>{
    const v=volumes(),result=await api('/api/roulette/action',{action:'volume',effects_volume:v.effects,music_volume:v.music});
    render(result.state);trySound();
  }));
}
$('#roulette-sound-try').onclick=trySound;
$('#roulette-restart').onclick=run(async()=>{if(dirty){await saveSettings();toast('设置已自动保存');}await action({action:'restart'});});
$('#roulette-hold').onclick=run(async()=>{await action({action:'hold'});toast('已停在这局，点「马上开下一局」继续');});
$('#roulette-board-clear').onclick=run(async()=>{if(!confirm('清空最强幸存者榜？'))return;await action({action:'clear_stats'});toast('榜单已清空');});
$('#roulette-host-join').onclick=run(async()=>{await action({action:'host_join'});toast('主播已加入：之后主播自己发的弹幕也认得出来，轮到时可以在这里选连开几枪');});
$('#roulette-reset').onclick=()=>$('#roulette-reset-dialog').showModal();
$('#roulette-confirm-reset').onclick=run(async()=>{await action({action:'reset'});dirty=false;stamp='';render();$('#roulette-reset-dialog').close();});
$('#roulette-open').onclick=()=>window.open('/roulette/','_blank');
$('#roulette-copy').onclick=run(async()=>{await navigator.clipboard.writeText(location.origin+'/roulette/');toast('西部轮盘画面地址已复制，直播软件使用 1280 × 720');});
// 预览声音开关：存在本机，预览画面（同源 iframe）每次出声前读这个值
const MUTE_KEY='roulette-preview-muted';
function previewMuted(){try{return localStorage.getItem(MUTE_KEY)==='1';}catch{return false;}}
function renderMute(){const on=!previewMuted();$('#roulette-mute').textContent=on?'🔊 预览有声':'🔇 预览静音';$('#roulette-mute').title=on?'点一下让预览静音（直播画面不受影响）':'点一下让预览出声';}
$('#roulette-mute').onclick=()=>{try{localStorage.setItem(MUTE_KEY,previewMuted()?'0':'1');}catch{}renderMute();};
renderMute();
addEventListener('roulette-state',event=>render(event.detail));
addEventListener('console-state',connectionNote);
// 「扣扳机」按钮在动画演完前是灰的，到点自己亮起来
setInterval(()=>{if(game?.phase==='running'&&!document.hidden){$('#roulette-fire').disabled=pending||busy();renderSkip();}if(game?.phase==='finished'&&game.round?.next_round_at&&!document.hidden)render();},500);
async function load(){render(await api('/api/roulette/state'));}
addEventListener('view-changed',event=>{if(event.detail==='roulette')load().catch(error=>toast(error.message,true));});
load().catch(error=>toast(error.message,true));
