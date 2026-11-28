// 送礼截图（B站）：在后台开一个看不见、静音的窗口打开直播间网页，一直放着直播画面；
// 有大礼时直接截播放器那一块——就是观众看到的画面，网页上的礼物特效、弹幕也在里面。
const PARTITION = 'persist:xiaoluobo-live-view';
// 几个直播间的后台画面共用一份登录状态：账号没变就不重设，免得互相把登录清掉。
let appliedCookie = null;
// 播放器在页面上的位置：优先整个播放器（特效层盖在上面），找不到就用最大的那个视频。
const PROBE = `(()=>{
  const seen=r=>r.width>50&&r.height>50;
  const videos=[...document.querySelectorAll('video')].filter(v=>seen(v.getBoundingClientRect())).sort((a,b)=>{const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return y.width*y.height-x.width*x.height;});
  const v=videos[0];if(!v)return {ok:false,reason:document.body&&/已下播|未开播|直播已结束|暂未开播/.test(document.body.innerText.slice(0,5000))?'offline':'novideo'};
  if(v.paused)v.play?.().catch(()=>{});
  const box=document.querySelector('#live-player');let r=box&&seen(box.getBoundingClientRect())?box.getBoundingClientRect():v.getBoundingClientRect();
  const x=Math.max(0,r.left),y=Math.max(0,r.top),w=Math.min(innerWidth,r.right)-x,h=Math.min(innerHeight,r.bottom)-y;
  return {ok:v.readyState>=2&&v.videoWidth>0&&!v.paused,reason:v.videoWidth?'paused':'loading',x:Math.round(x),y:Math.round(y),width:Math.round(w),height:Math.round(h)};
})()`;
// 没登录时 B站会弹登录框，盖住画面；藏掉。
const HIDE_POPUPS = '.bili-mini-mask,.login-panel-popover,[class*="login-tip"],[class*="LoginTip"]{display:none!important}';

function createLiveCapture({ BrowserWindow, session, now = Date.now, interval = setInterval, log = () => {} }) {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  let win = null, target = null, openedAt = 0, retries = 0, status = { status: 'off', error: '' }, listener = () => {};
  const set = (next, error = '') => { if (status.status === next && status.error === error) return; status = { status: next, error }; listener(status); };
  const trusted = url => { try { const u = new URL(url); return u.protocol === 'https:' && (u.hostname === 'bilibili.com' || u.hostname.endsWith('.bilibili.com')); } catch { return false; } };
  const run = (code, ms = 3000) => { let timer; return Promise.race([win.webContents.executeJavaScript(code), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('直播画面没有响应')), ms); })]).finally(() => clearTimeout(timer)); };

  // 用控制台扫码登录的 B站账号看（画质高、不弹登录框）；没登录也能看，只是画质低一些。
  async function useCookie(cookie) {
    if (appliedCookie === cookie) return;
    appliedCookie = cookie;
    await ses.clearStorageData({ storages: ['cookies'] }).catch(() => {});
    for (const part of String(cookie || '').split(';')) {
      const at = part.indexOf('='), name = part.slice(0, at).trim(), value = part.slice(at + 1).trim();
      if (at < 1 || !/^[\w-]{1,64}$/.test(name) || !value || value.length > 4096) continue;
      await ses.cookies.set({ url: 'https://live.bilibili.com', domain: '.bilibili.com', path: '/', name, value, secure: true, expirationDate: Math.floor(now() / 1000) + 30 * 86400 }).catch(() => {});
    }
  }
  function close() { const w = win; win = null; if (w && !w.isDestroyed()) w.destroy(); }
  function open() {
    close();
    const w = win = new BrowserWindow({ width: 1920, height: 1080, show: false, paintWhenInitiallyHidden: true, skipTaskbar: true, title: '直播画面 · 送礼截图', webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
    w.webContents.setAudioMuted(true);
    w.webContents.setUserAgent(w.webContents.getUserAgent().replace(/\s(?:Electron|xiaoluobo-console|小萝卜游戏控制台)\/[\w.-]+/g, ''));
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (event, url) => { if (!trusted(url)) event.preventDefault(); });
    w.webContents.on('did-finish-load', () => { w.webContents.insertCSS(HIDE_POPUPS).catch(() => {}); });
    w.webContents.on('render-process-gone', () => { if (win === w) { set('error', '直播画面崩溃了，正在重新打开'); open(); } });
    w.on('closed', () => { if (win === w) win = null; });
    openedAt = now(); set('loading');
    w.loadURL(`https://live.bilibili.com/${target.room}`).catch(() => {});
  }
  // 同步「要不要看、看哪个直播间」；没变就什么也不做。
  async function sync(next) {
    if (!next) { target = null; close(); set('off'); return; }
    if (target && target.room === next.room && target.cookie === next.cookie && win && !win.isDestroyed()) return;
    target = { room: String(next.room), cookie: String(next.cookie || '') };retries = 0;
    await useCookie(target.cookie);
    if (target?.room === String(next.room)) open();
  }
  async function probe() { return win && !win.isDestroyed() ? run(PROBE).catch(error => ({ ok: false, reason: 'error', error: error.message })) : { ok: false, reason: 'closed' }; }
  // 每 5 秒看一眼：画面正常就是「已就绪」；40 秒还没出来（或断流）就重开网页。
  const watchdog = interval(async () => {
    if (!target || !win) return;
    const p = await probe();
    if (p.ok) { retries = 0; openedAt = now(); return set('ready'); }
    if (p.reason === 'offline') return set('error', '这个直播间现在没在播，开播后会自动出画面');
    if (now() - openedAt > 40000) { retries++; log('warn', 'live_capture.reload', { reason: p.reason, retries }); set('error', '直播画面加载不出来，正在重试'); open(); }
    else if (status.status !== 'ready') set('loading');
  }, 5000);
  watchdog.unref?.();
  async function capture() {
    if (!target || !win) throw new Error('直播画面没打开：要先在控制台连上 B站直播间');
    const p = await probe();
    if (!p.ok) throw new Error(p.reason === 'offline' ? '直播间没在播，截不到画面' : '直播画面还没加载出来');
    const image = await win.webContents.capturePage({ x: p.x, y: p.y, width: p.width, height: p.height });
    if (image.isEmpty()) throw new Error('截到的直播画面是空的');
    return image.toPNG();
  }
  return { sync, capture, owns: w => !!w && w === win, status: () => ({ ...status }), onStatus: fn => { listener = fn; }, close: () => { clearInterval(watchdog); target = null; close(); } };
}
module.exports = { createLiveCapture, PROBE };
