import { $, giftById, escapeHtml, image, toast, api, setPlatform } from './console-shared.js';
import './idle-kick-card.js';
import './sidebar-tabs.js';
import { openLicense } from './license-console.js';
// 「小萝卜机器人多开」打开的设置页（/?bot=1）：只留扫码登录、直播间、直播机器人和实时消息，游戏和礼物那些都不显示。
const BOT_MODE = new URLSearchParams(location.search).has('bot') || sessionStorage.getItem('xlb-bot-mode') === '1';
if (BOT_MODE) { sessionStorage.setItem('xlb-bot-mode', '1'); document.documentElement.classList.add('bot-mode'); }
export let state, gifts = [], currentGift;
let events = [], filter = 'all', coin = 'all', visible = 72, loginTimer, loginRun = 0;
const eventRows = new Map();
let eventTimer, stateUiStamp = '';
const eventTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function scheduleEvents() {
  if (eventTimer) return;
  eventTimer = setTimeout(() => { eventTimer = null; renderEvents(); }, 150);
}
const emptyMarkup = '<div class="empty-state"><div class="empty-icon"><svg><use href="#i-chat"/></svg></div><strong>等待第一条消息</strong><span>连接直播间后，弹幕和礼物会出现在这里</span></div>';
const price = gift => gift.coinType==='douyin'?`${gift.price.toLocaleString()} 抖币`:gift.coinType === 'silver' ? `${gift.price.toLocaleString()} 银瓜子` : `¥${(gift.price / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 3 })}`;
function status(el, value) {
  el.className = `status ${value}`;
  el.textContent = { disconnected: '未连接', connecting: '连接中', connected: '已连接', authorizing: '等待授权', reconnecting: '重连中', error: '连接失败' }[value] || '未连接';
}
function renderState(next) {
  if(state&&(state.config.platform||'bilibili')!==(next.config.platform||'bilibili')){location.reload();return;}
  const first = !state; state = next;
  const douyin=state.config.platform==='douyin';setPlatform(douyin?'douyin':'bilibili');
  $('#chat-count').textContent = state.stats.chat; $('#received-gift-count').textContent = state.stats.gift;
  renderLiveStrip();
  const stamp = JSON.stringify([state.version, state.config, state.live, state.account, state.gifts]);
  if (stamp === stateUiStamp) return;
  stateUiStamp = stamp;
  $('#live-platform').value=douyin?'douyin':'bilibili';
  $('#live-heading').textContent=douyin?'抖音直播':'B 站直播';
  renderLiveChrome();
  $('.live-card .bili-tile').textContent=douyin?'抖':'B';
  $('#platform-note').textContent=douyin?'先登录抖音，关闭登录窗口后连接网页版直播间。礼物需要有效登录态。':'切换平台会暂停当前玩法；两平台的礼物、店铺配置和统计分别保存。';
  $('[data-coin="gold"]').hidden=douyin;
  $('#app-version').textContent = state.version ? `小萝卜 · v${state.version}` : '小萝卜';
  $('#settings-version').textContent = $('#settings-about-version').textContent = $('#app-version').textContent;
  if (first) $('#room-input').value = state.config.room;
  status($('#live-status'), state.live.status);
  const liveBusy = ['connecting', 'reconnecting'].includes(state.live.status);
  $('#live-button').innerHTML = `${state.live.status === 'connected' ? '断开直播间' : state.live.status === 'reconnecting' ? '停止重连' : liveBusy ? '取消连接' : '连接直播间'}<svg><use href="#i-arrow"/></svg>`;
  $('#live-note').textContent = state.live.error || (state.live.status === 'connected' ? `房间 ${state.live.roomId} · ${state.live.liveStatus === 1 ? '直播中' : '未开播，等待消息'}` : '等待连接');
  $('#live-note').classList.toggle('error', state.live.status === 'error');
  $('#account-status').textContent = state.account.loggedIn ? state.account.name || '已登录' : '游客模式';
  $('#login-button').innerHTML = `${douyin?'登录抖音':state.account.loggedIn ? '切换账号' : '扫码登录'} <span>↗</span>`;
  $('#room-title').textContent = state.live.status === 'connected' ? state.live.title || `房间 ${state.live.roomId}` : '等待直播间连接';
  $('.live-indicator').classList.toggle('on', state.live.status === 'connected');
  $('#gift-total').textContent = state.gifts.count.toLocaleString(); $('#library-total').textContent = state.gifts.count.toLocaleString();
  const date = state.gifts.updatedAt ? new Date(state.gifts.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const added = state.gifts.added?.count ? ` · 新增 ${state.gifts.added.count} 种` : '';
  $('#gift-note').textContent = state.gifts.syncing ? '正在同步礼物与图片…' : state.gifts.error || (date ? `已同步 ${date} · ${state.gifts.cached} 张图片${added}` : '点击刷新，同步礼物');
  $('#gift-note').classList.toggle('warning', Boolean(state.gifts.error));
  $('#library-date').textContent = douyin?`抖音礼物 · 价格单位为抖币${date?' · 最近同步 '+date:''}`:date ? `最近同步 ${date} · 仅付费礼物，同名同价已合并` : '仅保留付费礼物，同名同价已合并。';
  $('#sync-button').disabled = $('#library-sync').disabled = state.gifts.syncing;
  window.dispatchEvent(new CustomEvent('console-state', { detail: state }));
}
// —— 首页「直播驾驶舱」：连上直播间后，大标语和连接卡片收起来，换成一条直播信息（时长、弹幕、礼物、人气） ——
let stripTimer;
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':'); };
function renderLiveStrip() {
  const live = state.live, on = !BOT_MODE && live.status === 'connected', douyin = state.config.platform === 'douyin';
  $('#console-view').classList.toggle('is-live', on);
  $('#live-strip').hidden = !on;
  if (!on) { clearInterval(stripTimer); stripTimer = null; return; }
  $('#strip-tile').textContent = douyin ? '抖' : 'B';
  $('#strip-badge').textContent = live.liveStatus === 1 ? '直播中' : '未开播';
  $('#strip-badge').classList.toggle('off', live.liveStatus !== 1);
  $('#strip-title').textContent = live.title || `房间 ${live.roomId}`;
  $('#strip-chat').textContent = (state.stats.chat || 0).toLocaleString();
  $('#strip-gift').textContent = (state.stats.gift || 0).toLocaleString();
  $('#strip-people-label').textContent = douyin ? '在线' : '人气';
  $('#strip-people').textContent = (state.stats.people || 0).toLocaleString();
  const tick = () => { $('#strip-duration').textContent = `已连接 ${clock(Date.now() - (state.live.connectedAt || Date.now()))}`; };
  tick(); if (!stripTimer) stripTimer = setInterval(() => { if (!$('#console-view').hidden && !document.hidden) tick(); }, 1000);
}
$('#strip-disconnect').addEventListener('click', async () => {
  try { await api('/api/live/disconnect', { room: state.config.room }); toast('已断开，下次打开控制台不会自动连接'); }
  catch (error) { toast(error.message, true); }
});
// 「正在运行」：玩法总开关打开的玩法，点一下进那个页面。
const featureView = id => id === 'song_request' ? 'song' : id.replace(/_/g, '-');
function renderHomeRunning(list) {
  const running = list.filter(feature => feature.enabled && !feature.locked && navButton(featureView(feature.id)));
  $('#home-running').hidden = BOT_MODE || !running.length;
  $('#home-running-list').replaceChildren(...running.map(feature => {
    const source = navButton(featureView(feature.id)), button = document.createElement('button'), name = document.createElement('span'), badge = document.createElement('span');
    button.type = 'button'; button.className = 'home-running-item ' + (Array.from(source.classList).find(c => c.startsWith('tone-')) || ''); button.dataset.view = featureView(feature.id);
    name.className = 'home-running-name'; name.textContent = source.textContent.trim();
    badge.className = 'home-running-badge'; badge.textContent = '运行中';
    button.append(source.querySelector('.tool-icon').cloneNode(true), name, badge); return button;
  }));
}
// —— 每个页面都看得到的直播状态：右上角药丸 + 断线时顶部横幅（带重连倒计时） ——
let bannerTimer, recoveredTimer, lastLiveStatus = '';
const livePlatform = () => state.config.platform === 'douyin' ? '抖音' : 'B站';
const liveRetrying = live => live.status === 'reconnecting' || (live.status === 'connecting' && live.retries > 0);
function renderLiveChrome() {
  const live = state.live, pill = $('#live-pill'), banner = $('#live-banner');
  const tone = live.status === 'connected' ? 'ok' : live.status === 'error' ? 'bad' : ['connecting', 'reconnecting', 'authorizing'].includes(live.status) ? 'wait' : '';
  pill.className = `platform-pill live-pill ${tone}`;
  $('#platform-pill-label').textContent = `${livePlatform()} · ${live.status === 'connected' ? `已连接 ${live.roomId || ''}`.trim() : liveRetrying(live) ? '重连中' : { connecting: '连接中', authorizing: '等待授权', error: '连接失败' }[live.status] || '未连接'}`;
  clearInterval(bannerTimer); bannerTimer = null;
  const recovering = live.status === 'connected' && ['reconnecting', 'error'].includes(lastLiveStatus);
  lastLiveStatus = liveRetrying(live) ? 'reconnecting' : live.status;
  if (recovering) {
    showBanner('ok', '已经重新连上直播间，弹幕和礼物恢复接收。', false);
    clearTimeout(recoveredTimer); recoveredTimer = setTimeout(() => { if (state.live.status === 'connected') banner.hidden = true; }, 3000);
    return;
  }
  if (live.status === 'connected' && !banner.hidden && banner.classList.contains('ok')) return;
  clearTimeout(recoveredTimer);
  if (liveRetrying(live)) {
    const reason = live.error && !/正在重/.test(live.error) ? live.error.replace(/[。，,]$/, '') : '和直播间的连接断了一下';
    const tick = () => {
      const seconds = Math.ceil(((state.live.retryAt || 0) - Date.now()) / 1000);
      showBanner('wait', `${reason}，${seconds > 0 ? `${seconds} 秒后` : '正在'}自动重连${live.retries ? `（第 ${live.retries} 次）` : ''}。玩法保持原样，数据不会丢。`, true);
    };
    tick(); bannerTimer = setInterval(tick, 1000);
  } else if (live.status === 'error') showBanner('bad', `${livePlatform()}直播间没连上：${(live.error || '原因未知').replace(/^(B站|抖音)[：:]\s*/, '')}`, false, '重新连接');
  else banner.hidden = true;
}
function showBanner(tone, text, retrying, retryLabel = '立即重连') {
  const banner = $('#live-banner');
  banner.className = `live-banner ${tone}`; banner.hidden = false;
  $('#live-banner-text').textContent = text;
  $('#live-banner-stop').hidden = !retrying;
  $('#live-banner-retry').hidden = tone === 'ok'; $('#live-banner-retry').textContent = retryLabel;
}
async function liveAction(path) {
  try { await api(path, { room: state.config.room || $('#room-input').value.trim() }); }
  catch (error) { toast(error.message, true); }
}
$('#live-banner-retry').addEventListener('click', () => liveAction('/api/live/connect'));
$('#live-banner-stop').addEventListener('click', () => liveAction('/api/live/disconnect'));
async function loadGifts() {
  gifts = await api('/api/gifts');
  giftById.clear();
  for (const gift of gifts) for (const id of [gift.id, ...(gift.alias_ids || [])]) giftById.set(id, gift);
  window.dispatchEvent(new Event('gifts-loaded'));
  const favorites = ['小花花', '牛哇牛哇', '打call', '干杯', '辣条', '爱心', '小心心'];
  const preview = favorites.map(name => gifts.find(g => g.name === name && g.icon)).filter(Boolean);
  for (const gift of gifts) { if (preview.length >= 4) break; if (gift.icon && !preview.includes(gift)) preview.push(gift); }
  $('#gift-preview').innerHTML = preview.slice(0, 4).map(g => `<button class="preview-gift" data-gift="${g.id}" title="${escapeHtml(g.name)}" aria-label="查看${escapeHtml(g.name)}"><img loading="lazy" src="${image(g)}" alt="${escapeHtml(g.name)}"></button>`).join('');
  renderGifts();
}
const navigation=$('.nav'),navGroups=Array.from(navigation.querySelectorAll('.nav-group')),navRecent=$('#nav-recent');
let recentViews=[];try{recentViews=JSON.parse(localStorage.getItem('nav-recent')||'[]').filter(view=>typeof view==='string');}catch{}
function closeNavGroups(except){for(const group of navGroups)if(group!==except)group.open=false;}
function navButton(view){return navigation.querySelector(`.nav-menu [data-view="${CSS.escape(view)}"]`);}
function renderNavigation(view){
  for(const group of navGroups){
    const active=group.querySelector(`.nav-menu [data-view="${CSS.escape(view)}"]`);
    group.classList.toggle('active',!!active);
    group.querySelector('.nav-group-current').textContent=active?active.textContent.trim():'';
  }
  if(navButton(view)){recentViews=[view,...recentViews.filter(item=>item!==view)].slice(0,6);try{localStorage.setItem('nav-recent',JSON.stringify(recentViews));}catch{}}
  navRecent.replaceChildren(...recentViews.filter(item=>item!==view&&navButton(item)).slice(0,3).map(item=>{
    const source=navButton(item),chip=document.createElement('button');
    chip.type='button';chip.className='nav-recent-item';chip.dataset.view=item;chip.title='最近用过：'+source.textContent.trim();
    chip.append((source.querySelector('.tool-icon')||source.querySelector('svg')).cloneNode(true),source.textContent.trim());return chip;
  }));
  renderHomeRecent();
  renderHomeTools();
}
// 首页「最近用过」：最近打开过的 4 个工具，放大一点，常用的不用在全部工具里找。
function renderHomeRecent(){
  const list=$('#home-recent-list');if(!list)return;
  const items=recentViews.filter(item=>navButton(item)&&!navButton(item).hidden).slice(0,4);
  $('#home-recent').hidden=BOT_MODE||!items.length;
  list.replaceChildren(...items.map(item=>{
    const source=navButton(item),button=document.createElement('button'),label=document.createElement('span');
    button.type='button';button.className='home-recent-item '+(Array.from(source.classList).find(name=>name.startsWith('tone-'))||'');button.dataset.view=item;
    label.textContent=source.textContent.trim();button.append(source.querySelector('.tool-icon').cloneNode(true),label);return button;
  }));
}
// 主页「全部工具」：按顶部导航的分组生成方形图标，名字跟着导航变（比如面馆换成汉堡店）
const homeTools=$('#home-tools');let homeToolsStamp='';
function renderHomeTools(){
  if(!homeTools)return;
  const groups=navGroups.map(group=>({label:group.querySelector('.nav-group-label').textContent.trim(),items:Array.from(group.querySelectorAll('.nav-menu .nav-tile')).filter(item=>!item.hidden)}));
  const stamp=JSON.stringify(groups.map(g=>[g.label,g.items.map(item=>[item.dataset.view,item.textContent.trim(),item.querySelector('use')?.getAttribute('href')])]));
  if(stamp===homeToolsStamp)return;homeToolsStamp=stamp;
  homeTools.replaceChildren(...groups.filter(g=>g.items.length).map(g=>{
    const box=document.createElement('div'),title=document.createElement('h2'),grid=document.createElement('div');
    box.className='home-tools-group';title.textContent=g.label;grid.className='home-tools-grid';
    grid.append(...g.items.map(item=>{
      const button=document.createElement('button');button.type='button';button.className='home-tool '+(Array.from(item.classList).find(name=>name.startsWith('tone-'))||'');button.dataset.view=item.dataset.view;
      const label=document.createElement('span');label.className='home-tool-label';label.textContent=item.textContent.trim();
      button.append(item.querySelector('.tool-icon').cloneNode(true),label);return button;
    }));
    box.append(title,grid);return box;
  }));
}
for(const group of navGroups)group.addEventListener('toggle',()=>{if(group.open)closeNavGroups(group);});
new MutationObserver(()=>renderNavigation(navigation.querySelector('.nav-item.active')?.dataset.view||'console')).observe(navigation.querySelector('[data-group="games"] .nav-menu'),{characterData:true,childList:true,subtree:true,attributes:true,attributeFilter:['href','hidden']});
document.addEventListener('click',event=>{if(!event.target.closest('.nav-group'))closeNavGroups();});
document.addEventListener('keydown',event=>{const open=navGroups.find(group=>group.open);if(event.key==='Escape'&&open){open.open=false;open.querySelector('summary').focus();event.preventDefault();}});
renderNavigation('console');
// 游戏页面的控制脚本第一次打开那个页面才加载：没打开过的游戏不解析脚本、不往隐藏的页面里渲染、不跑定时器。
// 弹幕面馆和加班机的脚本还管着首页（礼物弹窗、导航名、加班统计），一直加载；样式表互相共用，也一直加载。
// 这些模块加载时都会自己向服务器要一次最新状态，所以晚加载不会漏掉状态。
const LAZY_VIEWS = {
  feeding: { scripts: ['/feeding/shared.js'], modules: ['/feeding-console.js'] },
  lottery: { modules: ['/lottery-console.js'] },
  'number-bomb': { modules: ['/number-bomb-console.js'] },
  'draw-guess': { modules: ['/draw-guess-console.js'] },
  roulette: { modules: ['/roulette-console.js'] },
  dice: { modules: ['/dice-console.js'] },
  fuweng: { modules: ['/fuweng-console.js'] },
  song: { modules: ['/song-console.js'] },
  blackjack: { modules: ['/blackjack-console.js'] },
  mower: { modules: ['/mower-console.js'] },
  battle: { modules: ['/battle-console.js'] },
  danmaku: { scripts: ['/danmaku/skins.js'], modules: ['/danmaku-console.js'] },
  'gift-wall': { modules: ['/gift-wall-console.js', '/gift-video-console.js'] },
  robot: { modules: ['/robot-console.js', '/gift-snapshot-console.js'] }
};
const viewLoads = new Map();
let currentView = 'console';
const classicScript = src => new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = src; script.onload = resolve; script.onerror = () => { script.remove(); reject(new Error(`页面脚本加载失败：${src}`)); };
  document.head.append(script);
});
function loadView(view) {
  const spec = LAZY_VIEWS[view];
  if (!spec) return null;
  if (!viewLoads.has(view)) viewLoads.set(view, (async () => {
    for (const src of spec.scripts || []) await classicScript(src);
    for (const src of spec.modules) await import(src);
    // 直播间连接状态的提示（「未连接直播间」之类）跟着首页状态走，补发一次给刚加载的模块。
    if (state) window.dispatchEvent(new CustomEvent('console-state', { detail: state }));
  })().catch(error => { viewLoads.delete(view); throw error; }));
  return viewLoads.get(view);
}
// 礼物墙预览只看「现在」：控制台最小化 / 被挡住时先卸掉（不然浏览器把动画攒着，回来时一下子全放出来会卡），
// 回来再重新加载，直接拿服务器上的最新状态，和直播软件里的画面同步；也可以在礼物墙页面把控制台预览关掉，只推给直播软件省电脑。
const LIVE_FRAMES = new Set(['gift-record-frame', 'gift-effects-frame']);
const livePaused = id => LIVE_FRAMES.has(id) && (document.hidden || localStorage.getItem('giftWallPreview') === 'off');
function syncLiveFrames() { if (currentView === 'gift-wall') syncPreviewFrames('gift-wall'); }
document.addEventListener('visibilitychange', syncLiveFrames);
window.addEventListener('gift-wall-preview', syncLiveFrames);
// 离开的页面马上卸载预览；要打开的页面等它的脚本加载好再开预览（抽奖的预览地址由它的脚本决定）。
function syncPreviewFrames(view, open = true) {
  for(const [id,target] of [['noodle-frame','noodle'],['feeding-frame','feeding'],['overtime-frame','overtime'],['overtime-media-frame','overtime'],['bomb-frame','number-bomb'],['draw-frame','draw-guess'],['roulette-frame','roulette'],['dice-frame','dice'],['fuweng-frame','fuweng'],['song-frame','song'],['blackjack-frame','blackjack'],['mower-frame','mower'],['battle-frame','battle'],['lottery-frame','lottery'],['danmaku-frame','danmaku'],['gift-record-frame','gift-wall'],['gift-effects-frame','gift-wall']]) {
    const frame=$('#'+id);
    if(view===target&&!livePaused(id)){if(open&&frame.getAttribute('src')!==frame.dataset.src)frame.src=frame.dataset.src;}
    else if(frame.hasAttribute('src'))frame.removeAttribute('src');
  }
}
export function switchView(view) {
  if (BOT_MODE) view = 'console';
  currentView = view;
  history.replaceState(null, '', view === 'console' ? '/' : `/#${view}`);
  $('#console-view').hidden = view !== 'console'; $('#gifts-view').hidden = view !== 'gifts';
  $('#noodle-view').hidden = view !== 'noodle';
  $('#presets-view').hidden = view !== 'presets';
  $('#overtime-view').hidden = view !== 'overtime';
  $('#gift-rules-view').hidden = view !== 'gift-rules';
  $('#feeding-view').hidden = view !== 'feeding';
  $('#lottery-view').hidden = view !== 'lottery';
  $('#bomb-view').hidden = view !== 'number-bomb';
  $('#draw-view').hidden = view !== 'draw-guess';
  $('#roulette-view').hidden = view !== 'roulette';
  $('#dice-view').hidden = view !== 'dice';
  $('#fuweng-view').hidden = view !== 'fuweng';
  $('#song-view').hidden = view !== 'song';
  $('#blackjack-view').hidden = view !== 'blackjack';
  $('#mower-view').hidden = view !== 'mower';
  $('#battle-view').hidden = view !== 'battle';
  $('#robot-view').hidden = view !== 'robot';
  $('#danmaku-view').hidden = view !== 'danmaku';
  $('#gift-wall-view').hidden = view !== 'gift-wall';
  if (BOT_MODE) $('#robot-view').hidden = false;
  const loading = loadView(BOT_MODE ? 'robot' : view);
  syncPreviewFrames(view, !loading);
  loading?.then(() => { if (currentView === view) syncPreviewFrames(view); }, error => { if (currentView === view) toast(`${error.message}，请刷新页面重试`, true); });
  $('#lottery-frame').contentWindow.postMessage({type:'lottery-preview-visibility',visible:view==='lottery'},location.origin);
  $('#feeding-frame').contentWindow.postMessage({type:'feeding-preview-visibility',visible:view==='feeding'},location.origin);
  $('#noodle-frame').contentWindow.postMessage({ type: 'noodle-preview-visibility', visible: view === 'noodle' }, location.origin);
  for(const id of ['#overtime-frame','#overtime-media-frame']) $(id).contentWindow.postMessage({type:'overtime-preview-visibility',visible:view==='overtime'},location.origin);
  document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === view));
  closeNavGroups();renderNavigation(view);
  if (view === 'gifts') { renderGifts(); document.body.scrollTo(0, 0); }
  else $('#gift-grid').replaceChildren();
  if (view === 'console') renderEvents();
  else { eventRows.clear(); $('#events-list').replaceChildren(); }
  window.dispatchEvent(new CustomEvent('view-changed', { detail:view }));
}
function renderGifts() {
  if ($('#gifts-view').hidden) return;
  const query = $('#gift-search').value.trim().toLowerCase();
  const list = gifts.filter(g => (coin === 'all' || g.coinType === coin) && (!query || g.name.toLowerCase().includes(query) || String(g.id).includes(query) || g.alias_ids?.some(id => String(id).includes(query))));
  const sort = $('#gift-sort').value;
  list.sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name, 'zh-CN') : sort === 'price-desc' ? (a, b) => b.price - a.price : (a, b) => a.price - b.price);
  $('#gift-grid').innerHTML = list.slice(0, visible).map(g => `<button class="gift-item" data-gift="${g.id}" title="${escapeHtml(g.name)}"><img src="${g.icon ? image(g) : '/logo.svg'}" alt="${escapeHtml(g.name)}" loading="lazy"><strong>${escapeHtml(g.name)}</strong><span>${price(g)}</span><span class="gift-id">ID ${g.id}</span></button>`).join('');
  $('#load-more').hidden = visible >= list.length;
  $('#gift-results').textContent = list.length ? `显示 ${Math.min(visible, list.length)} / ${list.length} 种礼物` : '没有找到这个礼物';
}
function openGift(id) {
  currentGift = giftById.get(Number(id)); if (!currentGift) return;
  if (!window.dispatchEvent(new CustomEvent('gift-picked', { detail:currentGift, cancelable:true }))) return;
  $('#gift-detail').innerHTML = `<img loading="lazy" class="detail-image" src="${currentGift.icon ? image(currentGift) : '/logo.svg'}" alt="${escapeHtml(currentGift.name)}"><h2>${escapeHtml(currentGift.name)}</h2><p class="detail-price">${price(currentGift)}</p><p class="detail-id">B 站 · ID ${currentGift.id}</p><div class="detail-filename">礼物 ID 与图片可直接用于后续配置</div>`;
  $('#gift-detail .detail-id').textContent=`${state.config.platform==='douyin'?'抖音':'B站'} · ID ${currentGift.id}`;
  $('#download-gift').href = `${image(currentGift)}&download=1`; $('#download-gift').hidden = !currentGift.icon;
  $('#gift-dialog').showModal();
}
function renderEvents() {
  const list = events.filter(event => filter === 'all' || event.type === filter);
  const container=$('#events-list'), shown=new Set(list);
  for (const [event,row] of eventRows) if (!shown.has(event)) { row.remove(); eventRows.delete(event); }
  if ($('#console-view').hidden || document.hidden) return;
  if (!list.length) { container.innerHTML=emptyMarkup; return; }
  container.querySelector('.empty-state')?.remove();
  list.forEach((event,index) => {
    let row=eventRows.get(event);
    if (!row) {
      const holder=document.createElement('div');
      const giftImage = event.type === 'gift' ? giftById.get(event.giftId) : null;
      const mention = event.mention?.name && !/^\s*[@＠]/.test(event.text) ? `<span class="event-mention">@${escapeHtml(event.mention.name)}</span> ` : '';
      holder.innerHTML=`<div class="event-row ${escapeHtml(event.type)}"><div class="event-avatar">${giftImage?.icon ? `<img loading="lazy" src="${image(giftImage)}" alt="">` : escapeHtml(event.user ? Array.from(event.user)[0] : '·')}</div><span class="event-name">${escapeHtml(event.user || '系统')}</span><span class="event-text">${mention}${escapeHtml(event.text)}</span><time class="event-time">${eventTime.format(event.time)}</time></div>`;
      row=holder.firstElementChild;eventRows.set(event,row);
    }
    if (container.children[index]!==row) container.insertBefore(row,container.children[index] || null);
  });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleEvents(); });
$('#noodle-frame').addEventListener('load', () => $('#noodle-frame').contentWindow.postMessage({ type: 'noodle-preview-visibility', visible: !$('#noodle-view').hidden }, location.origin));
for(const id of ['#overtime-frame','#overtime-media-frame']) $(id).addEventListener('load', () => $(id).contentWindow.postMessage({type:'overtime-preview-visibility',visible:!$('#overtime-view').hidden},location.origin));
async function syncGifts() {
  try { const result = await api('/api/gifts/sync', { room: $('#room-input').value.trim() }); await loadGifts(); toast(`已同步 ${result.count} 种礼物${state.config.platform==='douyin'?'，图片按需缓存':result.failed ? `，${result.failed} 张图片待重试` : '与图片'}`); }
  catch (error) { toast(error.message, true); }
}
async function refreshQr() {
  const run = ++loginRun; clearTimeout(loginTimer); $('#qr-container').textContent = ''; $('#qr-status').textContent = '正在获取二维码…';
  try {
    const qr = await api('/api/login/qr', {}); if (run !== loginRun || !$('#login-dialog').open) return;
    const img = document.createElement('img'); img.src = qr.image; img.alt = 'B站登录二维码'; $('#qr-container').replaceChildren(img); $('#qr-status').textContent = '等待扫码';
    async function poll() {
      if (run !== loginRun || !$('#login-dialog').open) return;
      try {
        const result = await api('/api/login/poll', {});
        if (run !== loginRun || !$('#login-dialog').open) return;
        if (result.code === 0) { $('#login-dialog').close(); toast('B 站登录成功'); return; }
        $('#qr-status').textContent = result.code === 86090 ? '已扫码，请在手机上确认' : result.code === 86038 ? '二维码已过期，请刷新' : '等待扫码';
        if (result.code !== 86038) loginTimer = setTimeout(poll, 2000);
      } catch (error) { $('#qr-status').textContent = error.message; }
    }
    loginTimer = setTimeout(poll, 2000);
  } catch (error) { if (run === loginRun) $('#qr-status').textContent = error.message; }
}
document.addEventListener('click', event => {
  const view = event.target.closest('[data-view]'); if (view) switchView(view.dataset.view);
  const gift = event.target.closest('[data-gift]'); if (gift) openGift(gift.dataset.gift);
  const close = event.target.closest('[data-close]'); if (close) $(`#${close.dataset.close}`).close();
  const messageFilter = event.target.closest('[data-filter]');
  if (messageFilter) { filter = messageFilter.dataset.filter; document.querySelectorAll('[data-filter]').forEach(el => el.classList.toggle('active', el === messageFilter)); renderEvents(); }
  const coinFilter = event.target.closest('[data-coin]');
  if (coinFilter) { coin = coinFilter.dataset.coin; visible = 72; document.querySelectorAll('[data-coin]').forEach(el => el.classList.toggle('active', el === coinFilter)); renderGifts(); }
});
$('#live-form').addEventListener('submit', async event => {
  event.preventDefault();
  const leaving = ['connected', 'connecting', 'reconnecting'].includes(state.live.status);
  try {
    await api(`/api/live/${leaving ? 'disconnect' : 'connect'}`, { room: $('#room-input').value.trim() });
    toast(leaving ? '已断开，下次打开控制台不会自动连接' : '已连接，下次打开控制台会自动连上，点「断开」才会断开');
  }
  catch (error) { toast(error.message, true); }
});
$('#sync-button').addEventListener('click', syncGifts); $('#library-sync').addEventListener('click', syncGifts);
$('#gift-search').addEventListener('input', () => { visible = 72; renderGifts(); });
$('#gift-sort').addEventListener('change', () => { visible = 72; renderGifts(); });
$('#load-more').addEventListener('click', () => { visible += 72; renderGifts(); });
// 配置弹窗：左边分类，右边一次只显示一类。
function selectSettingsPane(name) {
  const tabs = Array.from(document.querySelectorAll('[data-settings-pane]'));
  if (!tabs.some(tab => tab.dataset.settingsPane === name && !tab.hidden)) name = 'license';
  for (const tab of tabs) { const on = tab.dataset.settingsPane === name; tab.classList.toggle('active', on); tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; }
  for (const pane of document.querySelectorAll('.settings-pane')) pane.hidden = pane.dataset.pane !== name;
  $('.settings-body').scrollTop = 0;
}
document.addEventListener('click', event => { const tab = event.target.closest('[data-settings-pane]'); if (tab) selectSettingsPane(tab.dataset.settingsPane); });
$('.settings-nav').addEventListener('keydown', event => {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0; if (!step) return;
  const tabs = Array.from(document.querySelectorAll('[data-settings-pane]')).filter(tab => !tab.hidden);
  const next = tabs[(tabs.findIndex(tab => tab.classList.contains('active')) + step + tabs.length) % tabs.length];
  event.preventDefault(); selectSettingsPane(next.dataset.settingsPane); next.focus();
});
selectSettingsPane('license');
$('#settings-update-check').addEventListener('click', () => $('#update-check').click());
$('#settings-button').addEventListener('click', async () => {
  $('#settings-dialog').showModal();
  try{
    const info=await api('/api/diagnostics/info');
    $('#diagnostics-status').textContent=info.enabled?(info.lastError?`日志写入异常：${info.lastError}；目录：${info.logDir}`:`日志已开启：${info.logDir}`):'当前运行未开启诊断日志';
    $('#diagnostics-open').disabled=!info.enabled||!info.canOpen;
    $('#diagnostics-export').hidden=!info.enabled;
  }catch(error){$('#diagnostics-status').textContent='无法读取日志状态：'+error.message;}
});
const renderPublicView=info=>{
  $('#public-nav-badge').hidden=false;$('#public-nav-badge').textContent=info.enabled&&info.running?'开':'关';
  $('#public-view-enabled').checked=info.enabled;$('#public-view-port').value=info.port;$('#public-view-external').value=info.external||'';
  $('#public-view-status').textContent=!info.enabled?'未开启：外面无法访问':info.running?`已开启，监听端口 ${info.port}`:`开启失败：${info.error||'未知错误'}`;
  $('#public-view-links').replaceChildren(...(info.enabled&&info.running?info.links:[]).map(link=>{const row=document.createElement('p'),code=document.createElement('code'),copy=document.createElement('button');code.textContent=link;copy.type='button';copy.className='text-button';copy.textContent='复制';copy.onclick=async()=>{try{await navigator.clipboard.writeText(link);toast('只读地址已复制');}catch(error){toast(error.message,true);}};row.append(code,' ',copy);return row;}));
};
const savePublicView=async body=>{try{renderPublicView(await api('/api/public-view',body));}catch(error){toast(error.message,true);}};
$('#settings-button').addEventListener('click',async()=>{try{renderPublicView(await api('/api/public-view'));}catch(error){$('#public-view-status').textContent='无法读取：'+error.message;}});
$('#public-view-save').addEventListener('click',()=>savePublicView({enabled:$('#public-view-enabled').checked,port:Number($('#public-view-port').value),external:$('#public-view-external').value}));
$('#public-view-reset').addEventListener('click',()=>{if(confirm('更换后旧地址立即失效，确定吗？'))savePublicView({resetToken:true});});
$('#diagnostics-open').addEventListener('click', async () => {try{await api('/api/diagnostics/open',{});}catch(error){toast(error.message,true);}});
// 开机启动：开机自动启动 + 挂在后台（托盘）。只有桌面版能设置，开机自启动要装好的正式版。
const renderStartup=info=>{
  $('#startup-autostart').checked=info.autostart&&!info.blocked;$('#startup-autostart').disabled=!info.autostart_available;
  $('#startup-background').checked=info.background;$('#startup-background').disabled=!info.desktop;
  $('#startup-status').textContent=!info.desktop?'用网页方式运行时不能设置，打开桌面版的小萝卜游戏控制台再设置'
    :info.blocked?'开机自启动被 Windows 关掉了（任务管理器「启动应用」里是已禁用），勾上就能恢复'
    :!info.autostart_available?'开发版只能设置挂在后台；开机自启动要装好的正式版'
    :info.autostart?(info.background?'已开启：开机后自动在后台运行，不弹窗口，点右下角托盘图标打开':'已开启：开机后自动打开控制台')
    :info.background?'挂在后台已开启：点 × 会收到右下角托盘，右键托盘图标选「退出」才会关掉':'开机不自动启动，点 × 直接退出';
};
const saveStartup=async body=>{
  try{const info=await api('/api/startup',body);renderStartup(info);toast(body.autostart===true&&!info.background?'已开启开机自启动；想开机不弹窗口，再勾「挂在后台运行」':'开机启动设置已保存');}
  catch(error){toast(error.message,true);try{renderStartup(await api('/api/startup'));}catch{}}
};
$('#settings-button').addEventListener('click',async()=>{try{renderStartup(await api('/api/startup'));}catch(error){$('#startup-status').textContent='无法读取：'+error.message;}});
$('#startup-autostart').addEventListener('change',event=>saveStartup({autostart:event.target.checked}));
$('#startup-background').addEventListener('change',event=>saveStartup({background:event.target.checked}));
$('#import-config').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  try { if (file.size > 100000) throw new Error('配置文件过大'); await api('/api/config/import', JSON.parse(await file.text())); const next = (await api('/api/state')).state; $('#room-input').value = next.config.room; $('#settings-dialog').close(); toast('配置已导入'); }
  catch (error) { toast(error.message || '配置文件无效', true); } finally { event.target.value = ''; }
});
$('#copy-gift').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(JSON.stringify({ platform: state.config.platform||'bilibili', id: currentGift.id, name: currentGift.name, price: currentGift.price, coinType: currentGift.coinType, image: image(currentGift), sourceImage: currentGift.icon }, null, 2)); toast('礼物信息已复制'); }
  catch { toast('复制失败，请使用导出礼物', true); }
});
$('#clear-events').addEventListener('click', async () => { try { await api('/api/events/clear', {}); events = []; renderEvents(); } catch (error) { toast(error.message, true); } });
$('#login-button').addEventListener('click', async () => {
  if(state.config.platform==='douyin'){
    const button=$('#login-button');button.disabled=true;
    try{toast('请在抖音窗口完成登录，关闭该窗口后返回连接直播间');await api('/api/login/douyin',{});renderState((await api('/api/state')).state);}catch(error){toast(error.message,true);}finally{button.disabled=false;}
  }else{$('#login-dialog').showModal();refreshQr();}
});
$('#live-platform').addEventListener('change',async event=>{
  event.target.disabled=true;
  try{await api('/api/platform',{platform:event.target.value});location.reload();}catch(error){event.target.value=state.config.platform||'bilibili';event.target.disabled=false;toast(error.message,true);}
});
$('#qr-refresh').addEventListener('click', refreshQr);
$('#login-dialog').addEventListener('close', () => { loginRun++; clearTimeout(loginTimer); });
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', event => { if (event.target === dialog) { const box = dialog.getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close(); } });
document.addEventListener('error', event => {
  if (!(event.target instanceof HTMLImageElement)) return;
  if (event.target.classList.contains('overtime-avatar')) { if (!event.target.src.endsWith('/overtime/radish.svg')) event.target.src = '/overtime/radish.svg'; return; }
  if (!event.target.src.endsWith('/logo.svg') && !event.target.src.startsWith('data:')) { event.target.src = '/logo.svg'; event.target.title = '图片暂未下载'; }
}, true);
try { document.body.classList.toggle('dark', localStorage.getItem('theme') === 'dark'); } catch {}
$('#theme-button').addEventListener('click', () => { const dark = document.body.classList.toggle('dark'); try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch {} });
if (['noodle', 'presets', 'gifts', 'overtime', 'gift-rules','feeding','lottery','number-bomb','draw-guess','roulette','dice','fuweng','song','blackjack','mower','battle','robot','danmaku','gift-wall'].includes(location.hash.slice(1))) switchView(location.hash.slice(1));
else if (BOT_MODE) {
  switchView('console');
  document.title = '小萝卜机器人 · 设置'; $('.brand-sub').textContent = '机器人';
  // 配置里和机器人无关的两段（开机启动由多开程序管、公网只读访问）不显示。
  for (const name of ['startup', 'public']) { $(`[data-settings-pane="${name}"]`).hidden = true; $(`#settings-pane-${name}`).remove(); }
}
else syncPreviewFrames('console');
(async () => {
  try {
    const initial = await api('/api/state'); renderState(initial.state); events = initial.events; renderEvents(); await loadGifts();
    const source = new LuoboEvents('/api/events?console=1');
    source.addEventListener('state', event => renderState(JSON.parse(event.data)));
    source.addEventListener('noodle', event => window.dispatchEvent(new CustomEvent('noodle-state', { detail: JSON.parse(event.data) })));
    source.addEventListener('overtime', event => window.dispatchEvent(new CustomEvent('overtime-state', { detail: JSON.parse(event.data) })));
    source.addEventListener('feeding', event => window.dispatchEvent(new CustomEvent('feeding-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('lottery', event => window.dispatchEvent(new CustomEvent('lottery-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('number-bomb', event => window.dispatchEvent(new CustomEvent('number-bomb-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('draw-guess', event => window.dispatchEvent(new CustomEvent('draw-guess-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('roulette', event => window.dispatchEvent(new CustomEvent('roulette-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('idle-kick', event => window.dispatchEvent(new CustomEvent('idle-kick-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('song-request', event => window.dispatchEvent(new CustomEvent('song-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('dice', event => window.dispatchEvent(new CustomEvent('dice-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('fuweng', event => window.dispatchEvent(new CustomEvent('fuweng-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('blackjack', event => window.dispatchEvent(new CustomEvent('blackjack-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('update', event => window.dispatchEvent(new CustomEvent('update-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('mower', event => window.dispatchEvent(new CustomEvent('mower-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('battle', event => window.dispatchEvent(new CustomEvent('battle-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('danmaku', event => window.dispatchEvent(new CustomEvent('danmaku-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('gift-wall', event => window.dispatchEvent(new CustomEvent('gift-wall-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('gift-wall-gift', event => window.dispatchEvent(new CustomEvent('gift-wall-gift', {detail:JSON.parse(event.data)})));
    source.addEventListener('gift-snapshot', event => window.dispatchEvent(new CustomEvent('gift-snapshot-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('robot', event => window.dispatchEvent(new CustomEvent('robot-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('features', event => renderFeatureBars(JSON.parse(event.data)));
    source.addEventListener('relay', event => window.dispatchEvent(new CustomEvent('relay-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('license', event => window.dispatchEvent(new CustomEvent('license-state', {detail:JSON.parse(event.data)})));
    source.addEventListener('robot-rooms', event => window.dispatchEvent(new CustomEvent('robot-rooms', {detail:JSON.parse(event.data)})));
    source.addEventListener('overtime-clock', event => window.dispatchEvent(new CustomEvent('overtime-clock', { detail: JSON.parse(event.data) })));
    source.addEventListener('message', event => { events.unshift(JSON.parse(event.data)); events.length = Math.min(events.length, 200); scheduleEvents(); });
    source.onopen = async () => { $('#service-dot').classList.remove('off'); $('#service-label').textContent = '本地运行'; try { const next = await api('/api/state'); renderState(next.state); events = next.events; renderEvents(); } catch {} };
    source.onerror = () => { $('#service-dot').classList.add('off'); $('#service-label').textContent = '本地服务重连中'; };
  } catch (error) { toast(`加载失败：${error.message}`, true); }
})();

// —— 玩法总开关：每个玩法页面最上面一个，默认关着；关着时这个玩法不接直播间的礼物和弹幕 ——
const FEATURE_VIEWS = { noodle: 'noodle-view', feeding: 'feeding-view', lottery: 'lottery-view', number_bomb: 'bomb-view', draw_guess: 'draw-view', roulette: 'roulette-view', dice: 'dice-view', fuweng: 'fuweng-view', song_request: 'song-view', blackjack: 'blackjack-view', mower: 'mower-view', battle: 'battle-view', overtime: 'overtime-view', danmaku: 'danmaku-view', gift_wall: 'gift-wall-view' };
const featureBusy = new Set();
function featureBar(id) {
  let bar = document.querySelector(`[data-feature-bar="${id}"]`);
  if (bar) return bar;
  const view = document.getElementById(FEATURE_VIEWS[id]);
  if (!view) return null;
  bar = document.createElement('div');
  bar.className = 'feature-bar'; bar.dataset.featureBar = id;
  bar.innerHTML = '<label class="feature-toggle"><input type="checkbox"><i class="feature-switch" aria-hidden="true"></i><b></b></label><span class="feature-text"></span>';
  // 锁着（需要授权）时点这一条去「配置 → 授权」。
  bar.addEventListener('click', event => { if (bar.classList.contains('locked')) { event.preventDefault(); openLicense(); } });
  bar.querySelector('input').addEventListener('change', async event => {
    const input = event.target, enabled = input.checked, name = bar.dataset.name || '';
    featureBusy.add(id); input.disabled = true;
    try { const result = await api('/api/features', { id, enabled }); renderFeatureBars(result.features); toast(`${name}已${enabled ? '打开' : '关闭'}`); }
    catch (error) { input.checked = !enabled; toast(error.message, true); }
    finally { featureBusy.delete(id); input.disabled = bar.classList.contains('locked'); }
  });
  view.prepend(bar);
  return bar;
}
function renderFeatureBars(list) {
  if (!Array.isArray(list)) return;
  renderHomeRunning(list);
  for (const feature of list) {
    const bar = featureBar(feature.id); if (!bar) continue;
    const input = bar.querySelector('input');
    bar.dataset.name = feature.name;
    if (!featureBusy.has(feature.id)) input.checked = feature.enabled;
    input.setAttribute('aria-label', `${feature.name}总开关`);
    bar.classList.toggle('on', input.checked);
    bar.classList.toggle('locked', !!feature.locked);
    if (!featureBusy.has(feature.id)) input.disabled = !!feature.locked;
    bar.querySelector('b').textContent = `${feature.name} · ${feature.locked ? '🔒 需要授权' : input.checked ? '已打开' : '已关闭'}`;
    bar.querySelector('.feature-text').textContent = feature.locked ? '这个玩法需要授权才能接直播间的礼物和弹幕。点这里去激活。' : input.checked ? `直播间的${feature.hint}会送到这里。` : `不接直播间的礼物和弹幕，页面上的按钮照常能用。要用就打开。`;
  }
}
