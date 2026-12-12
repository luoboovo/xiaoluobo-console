import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';
import {scanPanel} from './relay-console.js';

// 像素大富翁的控制台：设置、奖惩和大冒险列表、玩家名单。游戏本身在服务器上按时间自己走（lib/fuweng.cjs）。
const form=$('#fuweng-settings');
const lists={rewards:$('#fuweng-rewards'),penalties:$('#fuweng-penalties'),dares:$('#fuweng-dares')};
const FIELDS=['join_keyword','roll_keyword','fork_seconds','card_seconds','reward_percent','start_coins','start_bonus','skip_seconds'];
const NUMBERS=new Set(FIELDS.slice(2));
// 扫码链接、二维码在页面最上面，和你画我猜用同一套（relay-console.js）
const scanBox=scanPanel('fuweng',{read:()=>api('/api/fuweng/links'),qrUrl:'/api/fuweng/qr',newKey:()=>action({action:'new_key'})});
let game,pending=false,dirty=false,listsDirty=false,stamp='',listStamp='',playersStamp='',logStamp='',kickArmed=null,kickTimer=0;
const modeName=mode=>mode==='reward'?'奖励玩法':'大富翁';
const avatar=x=>`<span class="bomb-order-avatar">${x.face?`<img src="/api/avatar?url=${encodeURIComponent(x.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(x.name||'？')[0]||'？')}</span>`;
const listOf=el=>el.value.split('\n').map(x=>x.trim()).filter(Boolean);

function render(next){
  if(next)game=next;if(!game)return;
  const s=game,c=s.config,turn=s.turn,reward=s.mode==='reward';
  const scan=c.join_mode==='scan',enrolling=s.phase==='enrolling',won=s.phase==='finished'?s.finished?.top[0]:null;
  const nextUp=now=>s.next&&s.next.id!==now.id?` · 下一位 ${s.next.seat} 号 ${s.next.name}`:'';
  $('#fuweng-status').textContent=s.pending_restart?`等 ${turn?.name||'这一位'} 走完就重开`:s.pending_mode?`等 ${turn?.name||'这一位'} 走完就换成${modeName(s.pending_mode)}`
    :won?`🏆 ${won.seat} 号 ${won.name} 赢了（总资产 ${won.assets.toLocaleString()}），这一局结束`
    :enrolling?`${modeName(s.mode)} · 报名中 ${s.players.length} 人${scan?`（${s.players.filter(p=>p.claimed&&p.via!=='host').length} 人已扫码入座）`:''} · 观众发「${c.join_keyword}」报名`
    :turn?`${modeName(s.mode)} · ${turn.seat} 号 ${turn.name} 正在走${nextUp(turn)}`:s.waiting?`${modeName(s.mode)} · 轮到 ${s.waiting.seat} 号 ${s.waiting.name}，等他摇${nextUp(s.waiting)}`:`${modeName(s.mode)} · 等玩家${scan?'在手机上点摇骰子或':''}发「${c.roll_keyword}」`;
  $('#fuweng-start').hidden=!enrolling;$('#fuweng-start').disabled=pending||!s.players.length;
  $('#fuweng-restart').hidden=enrolling&&!s.players.some(p=>p.tile!==0||p.laps);$('#fuweng-restart').disabled=pending||s.pending_restart;
  $('#fuweng-restart').textContent=won?'再来一局':'重开';$('#fuweng-restart').className=won?'lottery-spin':'text-button';
  $('#fuweng-host').textContent=s.players.some(p=>p.via==='host')?'👑 打开主播端':'👑 主播一起玩';$('#fuweng-host').disabled=pending;
  $('#fuweng-demo').textContent='试玩：加 3 位模拟观众';
  renderSetup();$('#fuweng-scan-row').hidden=!scan;if(scan&&!scanBox.links&&!scanAsked){scanAsked=true;scanBox.load().catch(()=>{scanAsked=false;});}
  const hint=s.card_open?'卡片展示中，做完了点「下一位」':s.prompt?`等 ${turn?.name||''} ${s.prompt.id==='host'?'在主播端':(s.players.find(p=>p.id===s.prompt.id)?.claimed?'在手机上':'发 1 或 2 ')}${s.prompt.kind==='fork'?'选路':'选买不买'}`:'';
  $('#fuweng-hint').textContent=hint;$('#fuweng-hint').hidden=!hint;
  $('#fuweng-finish').hidden=!s.card_open;$('#fuweng-finish').disabled=pending;
  $('#fuweng-skip').hidden=!s.waiting;$('#fuweng-skip').disabled=pending;
  $('#fuweng-demo').disabled=pending;
  $('#fuweng-clear').disabled=pending||!s.players.length;
  $('#fuweng-reshuffle').hidden=!reward;$('#fuweng-reshuffle').disabled=pending;
  $('#fuweng-lists-save').disabled=pending;
  for(const el of form.elements)el.disabled=pending;
  const configStamp=JSON.stringify([...FIELDS.map(k=>c[k]),c.card_countdown]);
  if(!dirty&&stamp!==configStamp){stamp=configStamp;for(const k of FIELDS)form.elements[k].value=c[k];form.elements.card_countdown.checked=c.card_countdown;}
  const nextLists=JSON.stringify([c.rewards,c.penalties,c.dares]);
  if(!listsDirty&&listStamp!==nextLists){listStamp=nextLists;for(const k of Object.keys(lists))lists[k].value=c[k].join('\n');}
  $('#fuweng-lists-note').textContent=listsDirty?'列表未保存':'';
  renderFields();renderPlayers();renderLog();connectionNote();
}
// 最上面的设置条：怎么参加、玩法、目标金额，点一下马上生效
let scanAsked=false;
function renderSetup(){
  const s=game,c=s.config,mode=s.pending_mode||s.mode,goal=c.target_coins||0,first=s.leaderboard?.[0],box=$('#fuweng-goal');
  for(const [key,now] of [['join',c.join_mode],['mode',mode],['goal',String(goal)]])for(const b of $('#fuweng-setup').querySelectorAll(`[data-${key}]`)){const on=b.dataset[key]===now;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));b.disabled=pending;}
  $('#fuweng-goal-item').hidden=mode==='reward';box.disabled=pending;
  if(document.activeElement!==box)box.value=$('#fuweng-setup').querySelector('[data-goal].active')?'':goal;
  $('#fuweng-setup-note').textContent=mode==='reward'?'奖励玩法没有金币，不会自动结束；想重来点「重开」。'
    :!goal?'现在不会自动结束，想重来点「重开」。设了目标，直播画面上会一直显示，谁的总资产（金币 + 地）先到谁赢。'
    :`谁的总资产（金币 + 地）先到 ${goal.toLocaleString()} 谁赢，直播画面上会一直显示。${s.phase==='running'&&first?`现在领先：${first.seat} 号 ${first.name} ${first.assets.toLocaleString()}。`:c.start_coins===2000?'4 个人玩大概要：3000 一刻钟，5000 三刻钟，1 万一个半小时以上。':''}`;
}
// 大富翁、奖励玩法各自要填的项
function renderFields(){
  const f=form.elements,reward=(game.pending_mode||game.mode)==='reward',kw=f.roll_keyword.value||'摇';
  form.querySelector('.fuweng-property-fields').hidden=reward;form.querySelector('.fuweng-reward-fields').hidden=!reward;
  const scan=game.config.join_mode==='scan';
  for(const el of form.querySelectorAll('.fuweng-property-fields input'))el.required=!reward;
  f.reward_percent.required=reward;
  form.querySelector('.fuweng-card-seconds').hidden=!f.card_countdown.checked;f.card_seconds.required=f.card_countdown.checked;
  const jk=f.join_keyword.value||'参与';
  const join=scan?`观众先发「${jk}」报名（按参与的先后编号，画面上名字前面就是），再扫码点自己的号码入座、选棋子；你点「开始游戏」后，轮到几号几号在手机上点「摇骰子」，岔路口和买地都在手机上选（没选就不买）。没扫码的人照样发「${kw}」玩，买地自动买。`:`观众发「${jk}」报名（自动分一只小动物棋子，头上是他的头像），按参与的先后编号；你点「开始游戏」后，轮到几号几号发「${kw}」掷骰子，岔路口发 1 或 2 选路，买地自动买。`;
  const wait=Number(f.skip_seconds.value),turnLine=`编号就是轮流的顺序：1 号走完 2 号，最后一号走完再回到 1 号，没轮到的摇了不算。${wait?`轮到了 ${wait} 秒没摇就跳过这一次，下一圈照样轮到他；`:'轮到了会一直等他摇；'}你也可以点「跳过这一位」。`;
  const card=f.card_countdown.checked?`停 ${f.card_seconds.value||8} 秒自动下一位，做完了也可以提前点「下一位」`:'不倒计时，做完了你点「下一位」';
  const hostLine='想自己也玩：点「👑 主播一起玩」，在弹出的主播端里选棋子加入。';
  $('#fuweng-rules-help').textContent=join+turnLine+hostLine+(reward
    ?`奖励玩法：每一格都是奖励 🎁 或惩罚 💣，走到哪格就弹出哪张卡片，${card}。画面右上角是幸运榜。`
    :`大富翁：走到空地有钱就买下（地上挂他的头像），再踩到自己的地就升级（最高 3 级地标），踩到别人的地交过路费；交不起就破产，带着起始金币从起点重来。还有大冒险、机会、银行、传送门、堵车（停一轮）、山顶宝箱这些格子。大冒险卡片${card}。画面右上角是富豪榜。`);
}
function connectionNote(){
  $('#fuweng-form-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'还没连接直播间：可以先点「试玩」看效果';
}
function renderPlayers(){
  // 按编号排，也就是轮流摇骰子的顺序（名次看画面右上角的榜）
  const s=game,reward=s.mode==='reward',sorted=s.players;
  const next=JSON.stringify([s.mode,sorted.map(p=>[p.id,p.seat,p.name,p.face,p.piece,p.claimed,p.assets,p.lands,p.rewards,p.penalties]),s.config.join_mode,s.turn?.id,s.waiting?.id,s.next?.id,s.players.map(p=>p.jam),s.phase,pending,kickArmed]);
  if(next===playersStamp)return;playersStamp=next;
  $('#fuweng-count').textContent=s.players.length;
  $('#fuweng-order-hint').textContent=`按编号一个一个摇${reward?'':' · 踢出后他的地收回'} · 最多 ${s.config.max_players} 人`;
  $('#fuweng-players').innerHTML=sorted.length?sorted.map(p=>{
    const name=escapeHtml(p.name),armed=kickArmed===p.id,walking=s.turn?.id===p.id,waiting=s.waiting?.id===p.id;
    const tag=(p.via!=='host'&&p.claimed?' <span title="已扫码入座，手机在玩">📱</span>':'')+(walking?' <em>正在走</em>':waiting?' <em>轮到他摇</em>':s.phase!=='running'?'':p.jam?' <em class="waiting">堵车，停一轮</em>':s.next?.id===p.id?' <em class="waiting">下一位</em>':'');
    const score=reward?`🎁${p.rewards} 💣${p.penalties}`:`${p.assets.toLocaleString()}${p.lands?` · ${p.lands}块地`:''}`;
    return `<li data-player-id="${escapeHtml(p.id)}" class="${walking||waiting?'current-turn':''}"><b class="fuweng-seat">${p.seat}</b>${avatar(p)}<span class="bomb-order-name" title="${name}">${p.via==='host'?'👑 ':''}${name}${tag}</span><b class="fuweng-score">${score}</b>${p.via!=='host'&&p.claimed?`<button class="text-button fuweng-unseat" data-unseat title="清掉这个号码绑定的手机：换手机、坐错号码时用" ${pending?'disabled':''}>让座</button>`:''}<button class="bomb-kick${armed?' armed':''}" data-kick aria-label="${armed?'确认踢出':'踢出'}${name}" ${pending?'disabled':''}>${armed?'确认':'踢出'}</button></li>`;
  }).join(''):`<li class="lottery-empty">暂无玩家：让观众发弹幕「${escapeHtml(s.config.join_keyword)}」报名</li>`;
}
function renderLog(){
  const list=game.log||[],next=JSON.stringify(list.map(x=>[x.time,x.text]));
  if(next===logStamp)return;logStamp=next;
  const time=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
  $('#fuweng-log').innerHTML=list.length?list.slice(0,30).map(x=>`<li><div><strong>${escapeHtml(x.text)}</strong><span>${time(x.time)}</span></div></li>`).join(''):'<li class="lottery-empty">暂无记录</li>';
}
function armKick(id){clearTimeout(kickTimer);kickArmed=id;kickTimer=setTimeout(()=>{kickArmed=null;render();},3000);render();}
async function action(input){
  if(pending)return;
  pending=true;render();
  try{const result=await api('/api/fuweng/action',input);render(result.state);return result.state;}
  finally{pending=false;render();}
}
const run=work=>async event=>{event?.preventDefault();try{await work(event);}catch(error){toast(error.message,true);}};
function formConfig(){const f=form.elements,config={};for(const k of FIELDS)config[k]=NUMBERS.has(k)?Number(f[k].value):f[k].value;config.card_countdown=f.card_countdown.checked;return config;}
form.addEventListener('input',()=>{dirty=true;renderFields();connectionNote();});
form.addEventListener('change',()=>{dirty=true;renderFields();connectionNote();});
form.addEventListener('submit',run(async()=>{
  await action({action:'configure',config:formConfig()});
  dirty=false;stamp='';render();toast('大富翁设置已保存');
}));
$('#fuweng-setup').addEventListener('click',run(async event=>{
  const b=event.target.closest('[data-join],[data-mode],[data-goal]');if(!b||pending||b.classList.contains('active'))return;
  if(b.dataset.goal)return setGoal(Number(b.dataset.goal));
  if(b.dataset.join){
    await action({action:'configure',config:{join_mode:b.dataset.join}});
    return toast(b.dataset.join==='scan'?'已换成扫码玩，外网扫码会自动连好':'已换成发弹幕玩');
  }
  const mode=b.dataset.mode;
  if(game.players.length&&!confirm(`换成${modeName(mode)}会把所有人的金币、地产、奖惩次数清零（玩家和位置留着），确定吗？`))return;
  await action({action:'configure',config:{mode}});
  toast(game.pending_mode?`等正在走的玩家走完，就换成${modeName(game.pending_mode)}`:`已换成${modeName(game.mode)}`);
}));
async function setGoal(goal){await action({action:'configure',config:{target_coins:goal}});toast(goal?`谁的总资产先到 ${goal.toLocaleString()} 谁赢`:'已改成不结束');}
$('#fuweng-goal').addEventListener('change',run(async event=>{const box=event.target;if(box.value===''||Number(box.value)===game.config.target_coins)return;try{await setGoal(Number(box.value));}finally{box.blur();render();}}));
$('#fuweng-goal').addEventListener('keydown',event=>{if(event.key==='Enter')event.target.blur();});
for(const el of Object.values(lists))el.addEventListener('input',()=>{listsDirty=true;$('#fuweng-lists-note').textContent='列表未保存';});
$('#fuweng-lists-save').onclick=run(async()=>{
  await action({action:'configure',config:{rewards:listOf(lists.rewards),penalties:listOf(lists.penalties),dares:listOf(lists.dares)}});
  listsDirty=false;listStamp='';render();
  toast(game.mode==='reward'?'列表已保存，奖惩格重新撒好了':'列表已保存');
});
$('#fuweng-reshuffle').onclick=run(async()=>{await action({action:'reshuffle'});toast('奖惩格重新洗好了');});
$('#fuweng-finish').onclick=run(()=>action({action:'finish_card'}));
$('#fuweng-skip').onclick=run(()=>action({action:'skip_turn'}));
$('#fuweng-demo').onclick=run(()=>action({action:'demo',count:3}));
// 主播端：本机打开带主播凭证的玩家页（凭证只在本机端口认）
$('#fuweng-host').onclick=run(async()=>{const links=await scanBox.load();window.open(links.host,'_blank');});
$('#fuweng-start').onclick=run(async()=>{if(dirty){await action({action:'configure',config:formConfig()});dirty=false;stamp='';}await action({action:'start'});toast('游戏开始！');});
$('#fuweng-restart').onclick=run(async()=>{if(game.phase!=='finished'&&!confirm('重开：所有人回到起点，金币、地产、奖惩次数清零（玩家留着），回到报名。确定吗？'))return;await action({action:'restart'});toast(game.pending_restart?'等正在走的玩家走完就重开':'已重开，点「开始游戏」开新一局');});
$('#fuweng-clear').onclick=run(async()=>{if(!confirm('清空所有玩家（连同地产、榜单）？观众再发弹幕会重新加入。'))return;await action({action:'clear_players'});toast('玩家已清空');});
$('#fuweng-players').onclick=run(async event=>{
  const row=event.target.closest('[data-player-id]'),kick=event.target.closest('[data-kick]');
  if(row&&event.target.closest('[data-unseat]')){await action({action:'unseat',id:row.dataset.playerId});toast('已让座：他可以重新扫码点号码入座');return;}
  if(!row||!kick||kick.disabled)return;
  const id=row.dataset.playerId,player=game.players.find(p=>p.id===id);
  if(kickArmed!==id)return armKick(id);
  clearTimeout(kickTimer);kickArmed=null;await action({action:'kick',id});toast(`已踢出 ${player?.name||''}`);
});
$('#fuweng-open').onclick=()=>window.open('/fuweng/','_blank');
$('#fuweng-copy').onclick=run(async()=>{await navigator.clipboard.writeText(location.origin+'/fuweng/');toast('像素大富翁画面地址已复制，直播软件使用 1920 × 1080');});
addEventListener('fuweng-state',event=>render(event.detail));
addEventListener('console-state',connectionNote);
async function load(){render(await api('/api/fuweng/state'));}
addEventListener('view-changed',event=>{if(event.detail==='fuweng'){load().catch(error=>toast(error.message,true));if(game?.config.join_mode==='scan')scanBox.load().catch(()=>{});}});
load().catch(error=>toast(error.message,true));
