import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';

// 像素大富翁的控制台：设置、奖惩和大冒险列表、玩家名单。游戏本身在服务器上按时间自己走（lib/fuweng.cjs）。
const form=$('#fuweng-settings');
const lists={rewards:$('#fuweng-rewards'),penalties:$('#fuweng-penalties'),dares:$('#fuweng-dares')};
const FIELDS=['mode','join_mode','join_keyword','roll_keyword','fork_seconds','card_seconds','reward_percent','start_coins','start_bonus','jam_seconds'];
const NUMBERS=new Set(FIELDS.slice(4));
let links=null,qrLink='',externalDirty=false,linksStamp='';
let game,pending=false,dirty=false,listsDirty=false,stamp='',listStamp='',playersStamp='',logStamp='',kickArmed=null,kickTimer=0;
const modeName=mode=>mode==='reward'?'奖励玩法':'大富翁';
const avatar=x=>`<span class="bomb-order-avatar">${x.face?`<img src="/api/avatar?url=${encodeURIComponent(x.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(x.name||'？')[0]||'？')}</span>`;
const listOf=el=>el.value.split('\n').map(x=>x.trim()).filter(Boolean);

function render(next){
  if(next)game=next;if(!game)return;
  const s=game,c=s.config,turn=s.turn,reward=s.mode==='reward';
  const scan=c.join_mode==='scan',enrolling=s.phase==='enrolling';
  $('#fuweng-status').textContent=s.pending_restart?`等 ${turn?.name||'这一位'} 走完就重开`:s.pending_mode?`等 ${turn?.name||'这一位'} 走完就换成${modeName(s.pending_mode)}`
    :enrolling?`${modeName(s.mode)} · 报名中 ${s.players.length} 人${scan?`（${s.players.filter(p=>p.claimed&&p.via!=='host').length} 人已扫码入座）`:''} · 观众发「${c.join_keyword}」报名`
    :turn?`${modeName(s.mode)} · 正在走：${turn.name}${s.queue.length?` · 还有 ${s.queue.length} 人排队`:''}`:`${modeName(s.mode)} · 等玩家${scan?'在手机上点摇骰子或':''}发「${c.roll_keyword}」`;
  $('#fuweng-start').hidden=!enrolling;$('#fuweng-start').disabled=pending||!s.players.length;
  $('#fuweng-restart').hidden=enrolling&&!s.players.some(p=>p.tile!==0||p.laps);$('#fuweng-restart').disabled=pending||s.pending_restart;
  $('#fuweng-host').textContent=s.players.some(p=>p.via==='host')?'👑 打开主播端':'👑 主播一起玩';$('#fuweng-host').disabled=pending;
  $('#fuweng-demo').textContent=enrolling?'试玩：模拟 3 位观众参加':'试玩：模拟 3 位观众摇';
  $('.fuweng-link-card').hidden=!scan;if(scan&&!links)loadLinks().catch(()=>{});
  const hint=s.card_open?'卡片展示中，做完了可以点「下一位」':s.prompt?`等 ${turn?.name||''} ${s.prompt.id==='host'?'在主播端':(s.players.find(p=>p.id===s.prompt.id)?.claimed?'在手机上':'发 1 或 2 ')}${s.prompt.kind==='fork'?'选路':'选买不买'}`:'';
  $('#fuweng-hint').textContent=hint;$('#fuweng-hint').hidden=!hint;
  $('#fuweng-finish').hidden=!s.card_open;$('#fuweng-finish').disabled=pending;
  $('#fuweng-clear-queue').disabled=pending||!s.queue.length;
  $('#fuweng-demo').disabled=pending;
  $('#fuweng-clear').disabled=pending||!s.players.length;
  $('#fuweng-reshuffle').hidden=!reward;$('#fuweng-reshuffle').disabled=pending;
  $('#fuweng-lists-save').disabled=pending;
  for(const el of form.elements)el.disabled=pending;
  const configStamp=JSON.stringify(FIELDS.map(k=>c[k]));
  if(!dirty&&stamp!==configStamp){stamp=configStamp;for(const k of FIELDS)form.elements[k].value=c[k];}
  const nextLists=JSON.stringify([c.rewards,c.penalties,c.dares]);
  if(!listsDirty&&listStamp!==nextLists){listStamp=nextLists;for(const k of Object.keys(lists))lists[k].value=c[k].join('\n');}
  $('#fuweng-lists-note').textContent=listsDirty?'列表未保存':'';
  renderFields();renderPlayers();renderLog();connectionNote();
}
// 大富翁、奖励玩法各自要填的项；说明跟着表单里选的玩法换
function renderFields(){
  const f=form.elements,reward=f.mode.value==='reward',kw=f.roll_keyword.value||'摇';
  form.querySelector('.fuweng-property-fields').hidden=reward;form.querySelector('.fuweng-reward-fields').hidden=!reward;
  const scan=f.join_mode.value==='scan';
  for(const el of form.querySelectorAll('.fuweng-property-fields input'))el.required=!reward;
  f.reward_percent.required=reward;
  const jk=f.join_keyword.value||'参与';
  const join=scan?`观众先发「${jk}」报名（直播画面上名字前面有号码），再扫码点自己的号码入座、选棋子；你点「开始游戏」后，大家在手机上点「摇骰子」，岔路口和买地都在手机上选（没选就不买）。没扫码的人照样发「${kw}」玩，买地自动买。`:`观众发「${jk}」报名（自动分一只小动物棋子，头上是他的头像）；你点「开始游戏」后，发「${kw}」排队掷骰子，岔路口发 1 或 2 选路，买地自动买。`;
  const hostLine='想自己也玩：点「👑 主播一起玩」，在弹出的主播端里选棋子加入。';
  $('#fuweng-rules-help').textContent=join+hostLine+(reward
    ?`奖励玩法：每一格都是奖励 🎁 或惩罚 💣，走到哪格就弹出哪张卡片，停 ${f.card_seconds.value||8} 秒；做完了也可以点「下一位」。画面右上角是幸运榜。`
    :`大富翁：走到空地有钱就买下（地上挂他的头像），再踩到自己的地就升级（最高 3 级地标），踩到别人的地交过路费；交不起就破产，带着起始金币从起点重来。还有大冒险、机会、银行、传送门、堵车、山顶宝箱这些格子。画面右上角是富豪榜。`);
}
function connectionNote(){
  $('#fuweng-form-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'还没连接直播间：可以先点「试玩」看效果';
}
function renderPlayers(){
  const s=game,reward=s.mode==='reward';
  const sorted=[...s.players].sort(reward?(a,b)=>b.rewards-a.rewards||a.penalties-b.penalties:(a,b)=>b.assets-a.assets);
  const next=JSON.stringify([s.mode,sorted.map(p=>[p.id,p.seat,p.name,p.face,p.piece,p.claimed,p.assets,p.lands,p.rewards,p.penalties]),s.config.join_mode,s.turn?.id,s.queue,pending,kickArmed]);
  if(next===playersStamp)return;playersStamp=next;
  $('#fuweng-count').textContent=s.players.length;
  $('#fuweng-order-hint').textContent=reward?`按踩到的奖励排 · 最多 ${s.config.max_players} 人`:`按总资产（金币 + 地）排 · 踢出后他的地收回 · 最多 ${s.config.max_players} 人`;
  $('#fuweng-players').innerHTML=sorted.length?sorted.map((p,i)=>{
    const name=escapeHtml(p.name),armed=kickArmed===p.id,walking=s.turn?.id===p.id;
    const tag=(p.via!=='host'&&p.claimed?' <span title="已扫码入座，手机在玩">📱</span>':'')+(walking?' <em>正在走</em>':s.queue.includes(p.name)?' <em class="waiting">排队中</em>':'');
    const score=reward?`🎁${p.rewards} 💣${p.penalties}`:`${p.assets.toLocaleString()}${p.lands?` · ${p.lands}块地`:''}`;
    return `<li data-player-id="${escapeHtml(p.id)}" class="${walking?'current-turn':''}"><span class="bomb-order-number">${i+1}</span>${avatar(p)}<span class="bomb-order-name" title="${name}">${p.via==='host'?'👑 ':`<b class="fuweng-seat">${p.seat}</b> `}${name}${tag}</span><b class="fuweng-score">${score}</b>${p.via!=='host'&&p.claimed?`<button class="text-button fuweng-unseat" data-unseat title="清掉这个号码绑定的手机：换手机、坐错号码时用" ${pending?'disabled':''}>让座</button>`:''}<button class="bomb-kick${armed?' armed':''}" data-kick aria-label="${armed?'确认踢出':'踢出'}${name}" ${pending?'disabled':''}>${armed?'确认':'踢出'}</button></li>`;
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
function formConfig(){const f=form.elements,config={};for(const k of FIELDS)config[k]=NUMBERS.has(k)?Number(f[k].value):f[k].value;return config;}
form.addEventListener('input',()=>{dirty=true;renderFields();connectionNote();});
form.addEventListener('change',()=>{dirty=true;renderFields();connectionNote();});
form.addEventListener('submit',run(async()=>{
  const config=formConfig(),before=game.mode;
  if(config.mode!==before&&game.players.length&&!confirm(`换成${modeName(config.mode)}会把所有人的金币、地产、奖惩次数清零（玩家和位置留着），确定吗？`))return;
  await action({action:'configure',config});
  dirty=false;stamp='';render();
  toast(game.pending_mode?`等正在走的玩家走完，就换成${modeName(game.pending_mode)}`:game.mode!==before?`已换成${modeName(game.mode)}`:'大富翁设置已保存');
}));
for(const el of Object.values(lists))el.addEventListener('input',()=>{listsDirty=true;$('#fuweng-lists-note').textContent='列表未保存';});
$('#fuweng-lists-save').onclick=run(async()=>{
  await action({action:'configure',config:{rewards:listOf(lists.rewards),penalties:listOf(lists.penalties),dares:listOf(lists.dares)}});
  listsDirty=false;listStamp='';render();
  toast(game.mode==='reward'?'列表已保存，奖惩格重新撒好了':'列表已保存');
});
$('#fuweng-reshuffle').onclick=run(async()=>{await action({action:'reshuffle'});toast('奖惩格重新洗好了');});
$('#fuweng-finish').onclick=run(()=>action({action:'finish_card'}));
$('#fuweng-clear-queue').onclick=run(async()=>{await action({action:'clear_queue'});toast('排队已清空（正在走的这一位会走完）');});
$('#fuweng-demo').onclick=run(()=>action({action:'demo',count:3}));
// 主播端：本机打开带主播凭证的玩家页（凭证只在本机端口认）
$('#fuweng-host').onclick=run(async()=>{await loadLinks();window.open(links.host,'_blank');});
$('#fuweng-start').onclick=run(async()=>{if(dirty){await action({action:'configure',config:formConfig()});dirty=false;stamp='';}await action({action:'start'});toast('游戏开始！');});
$('#fuweng-restart').onclick=run(async()=>{if(!confirm('重开：所有人回到起点，金币、地产、奖惩次数清零（玩家留着），回到报名。确定吗？'))return;await action({action:'restart'});toast(game.pending_restart?'等正在走的玩家走完就重开':'已重开，点「开始游戏」开新一局');});
// ---- 扫码链接（和你画我猜共用公网访问端口、内网穿透地址）----
async function loadLinks(){links=await api('/api/fuweng/links');renderLinks();}
function renderLinks(){
  if(!links)return;
  const link=links.links[0]||links.local,note=$('#fuweng-link-note');
  $('#fuweng-link').value=link;
  let html,warn=true;
  if(!links.public_enabled)html='现在只是<b>本机地址</b>，观众打不开，也没有二维码。点下面「一键打开局域网扫码」（和你画我猜、「配置 → 公网只读访问」是同一个开关），同一个 Wi-Fi 的手机就能扫码；外地观众再填内网穿透地址。';
  else if(!links.public_running)html='公网访问端口没能打开（可能被占用），请到「配置 → 公网只读访问」查看。';
  else if(!links.external)html='现在是<b>局域网地址</b>：只有和这台电脑连同一个 Wi-Fi 的手机能打开。外地观众要用内网穿透：在下面填上内网穿透的地址。';
  else{html='这是<b>外网地址</b>：观众扫直播画面上的二维码就能加入。';warn=false;}
  note.innerHTML=html;note.classList.toggle('warn',warn);$('#fuweng-open-lan').hidden=links.public_enabled;$('#fuweng-open-settings').hidden=!warn||links.public_running&&links.external;
  if(document.activeElement!==$('#fuweng-external')&&!externalDirty)$('#fuweng-external').value=links.external_address||'';
  $('#fuweng-port-note').innerHTML=`内网穿透要转发到本机端口 <b>${links.port}</b>。保存后会自动打开公网访问。`;
  const qr=$('#fuweng-qr');
  if(links.links[0]&&qrLink!==links.links[0]){qrLink=links.links[0];api('/api/fuweng/qr').then(result=>{qr.src=result.image;qr.hidden=!result.image;}).catch(()=>{qr.hidden=true;});}
  if(!links.links[0]){qrLink='';qr.hidden=true;}
}
$('#fuweng-external').addEventListener('input',()=>{externalDirty=true;});
$('#fuweng-external').addEventListener('keydown',event=>{if(event.key==='Enter')$('#fuweng-external-save').click();});
$('#fuweng-external-save').onclick=run(async()=>{
  if(!links)return;
  const external=$('#fuweng-external').value.trim();
  const result=await api('/api/public-view',{enabled:true,port:links.port,external});if(result.error)throw new Error(result.error);
  externalDirty=false;qrLink='';await loadLinks();
  toast(external?'已换成外网地址，二维码也更新了':'已清空内网穿透地址，现在是局域网地址');
});
$('#fuweng-new-key').onclick=run(async()=>{if(!confirm('换新链接后旧链接马上失效，手机上已加入的玩家要重新扫码（他们的进度会保留到重新加入前）。确定吗？'))return;await action({action:'new_key'});qrLink='';await loadLinks();toast('已换成新链接');});
$('#fuweng-link-copy').onclick=run(async()=>{if(!links)return;await navigator.clipboard.writeText($('#fuweng-link').value);toast(links.links[0]?'扫码链接已复制':'复制的是本机地址，观众打不开；先打开公网访问',!links.links[0]);});
$('#fuweng-open-lan').onclick=run(async()=>{
  if(!links)return;
  const result=await api('/api/public-view',{enabled:true,port:links.port,external:links.external_address||''});if(result.error)throw new Error(result.error);
  qrLink='';await loadLinks();
  toast(links.public_running?'局域网扫码已打开，直播画面上也有二维码了':'端口没能打开，可能被占用了，去「配置」换个端口',!links.public_running);
});
$('#fuweng-open-settings').onclick=()=>$('#settings-button').click();
$('#fuweng-try').onclick=()=>{if(links)window.open(links.local,'_blank');};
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
addEventListener('view-changed',event=>{if(event.detail==='fuweng'){load().catch(error=>toast(error.message,true));if(game?.config.join_mode==='scan')loadLinks().catch(()=>{});}});
load().catch(error=>toast(error.message,true));
