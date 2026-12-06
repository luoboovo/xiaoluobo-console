// 小萝卜机器人多开：在 Windows（服务器）桌面上管理多个 B站机器人账号。
// 每个账号是一个单独的后台进程（bot-server.cjs，用本程序自带的 Node 跑），只开在本机 127.0.0.1 的一个端口上；
// 点「打开设置」在窗口里打开那个账号的精简设置页（/?bot=1：登录、直播间、直播机器人）。
// 关掉主窗口不会停机器人（收到右下角托盘）；托盘里点「退出」才会把所有账号停掉。
const { app, BrowserWindow, ipcMain, Tray, Menu, shell, dialog, nativeImage } = require('electron');
const { fork } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const NAME = '小萝卜机器人多开';
app.setName(NAME);
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

// 打包后程序在 resources/app/bot-manager/，开发时在 tools/bot-manager/。
const appRoot = fs.existsSync(path.join(__dirname, '..', 'bot-server.cjs')) ? path.join(__dirname, '..') : path.join(__dirname, '..', '..');
const botServer = path.join(appRoot, 'bot-server.cjs');
const icon = path.join(appRoot, 'public', 'app-icon.ico');
if (process.env.XLB_MANAGER_DATA) app.setPath('userData', path.resolve(process.env.XLB_MANAGER_DATA));
const dataRoot = () => path.join(app.getPath('userData'), 'bots');
const listFile = () => path.join(app.getPath('userData'), 'accounts.json');
const FIRST_PORT = 3201, ID = /^bot\d{1,4}$/;

// —— 账号列表：[{ id:'bot1', name:'备注名', port:3201, enabled:true }] ——
let accounts = [], settings = { autostart: false, trayTipShown: false };
function load() {
  try { const data = JSON.parse(fs.readFileSync(listFile(), 'utf8')); accounts = (data.accounts || []).filter(a => ID.test(a.id) && Number.isInteger(a.port)); settings = { ...settings, ...data.settings }; }
  catch { accounts = []; }
}
function save() {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const temp = listFile() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify({ version: 1, accounts, settings }, null, 2));
  fs.renameSync(temp, listFile());
}
const find = id => { const a = accounts.find(x => x.id === id); if (!a) throw new Error('没有这个账号'); return a; };

// —— 进程 ——
const procs = new Map(); // id → { child, status, error, since, restarts, timer, stopping, info }
let quitting = false;
const proc = id => { if (!procs.has(id)) procs.set(id, { child: null, status: 'stopped', error: '', since: 0, restarts: 0, timer: null, stopping: false, info: null }); return procs.get(id); };
const portFree = port => new Promise(resolve => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen(port, '127.0.0.1', () => s.close(() => resolve(true))); });
function logLine(account, text) {
  const file = path.join(dataRoot(), account.id, 'robot-manager.log');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, file + '.old');
    fs.appendFileSync(file, `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${text}\n`);
  } catch {}
}
async function start(id) {
  const account = find(id), p = proc(id);
  if (p.child) return;
  clearTimeout(p.timer); p.timer = null;
  account.enabled = true; save();
  if (!await portFree(account.port)) { p.status = 'error'; p.error = `端口 ${account.port} 被别的程序占用了`; push(); return; }
  p.status = 'starting'; p.error = ''; p.stopping = false; p.info = null; push();
  const child = fork(botServer, ['--profile', account.id, '--port', String(account.port), '--data-root', dataRoot()], {
    execPath: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true, cwd: appRoot,
  });
  p.child = child;
  let lastError = '';
  const onText = (chunk, isError) => { for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) { logLine(account, line); if (isError) lastError = line.replace(/^\[[^\]]+\]\s*/, ''); } };
  child.stdout.on('data', chunk => onText(chunk, false));
  child.stderr.on('data', chunk => onText(chunk, true));
  child.on('message', message => { if (message === 'ready') { p.status = 'running'; p.since = Date.now(); p.restarts = 0; push(); poll(id); } });
  child.on('exit', code => {
    p.child = null; p.info = null;
    if (p.stopping || quitting) { p.status = 'stopped'; push(); return; }
    // 自己挂了：记下原因，过一会儿自动重启（连续失败就等久一点，最多 5 分钟）。
    p.status = 'error'; p.error = lastError || `机器人意外退出（代码 ${code}）`; p.restarts++;
    logLine(account, `进程退出（${code}），${p.error}`);
    const wait = Math.min(300, 5 * 2 ** Math.min(p.restarts - 1, 6));
    p.error += `，${wait} 秒后自动重启`; push();
    p.timer = setTimeout(() => { p.timer = null; if (find(id).enabled && !quitting) start(id).catch(() => {}); }, wait * 1000);
  });
}
function stop(id, { keepEnabled = false } = {}) {
  const p = proc(id);
  clearTimeout(p.timer); p.timer = null;
  if (!keepEnabled) { const account = accounts.find(a => a.id === id); if (account) { account.enabled = false; save(); } }
  if (!p.child) { p.status = 'stopped'; p.error = ''; push(); return Promise.resolve(); }
  p.stopping = true; p.status = 'stopping'; push();
  const child = p.child;
  return new Promise(resolve => {
    const force = setTimeout(() => child.kill(), 10000);
    child.once('exit', () => { clearTimeout(force); resolve(); });
    try { child.send('stop'); } catch { child.kill(); }
  });
}

// —— 状态：每 3 秒问一下各账号的登录、直播间、机器人开没开 ——
async function poll(id) {
  const account = accounts.find(a => a.id === id), p = procs.get(id);
  if (!account || !p || p.status !== 'running') return;
  try {
    const get = async (url, body) => {
      const r = await fetch(`http://127.0.0.1:${account.port}${url}`, { signal: AbortSignal.timeout(4000), ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      if (!r.ok) throw new Error(r.status); return r.json();
    };
    const [{ state }, robot, rooms] = await Promise.all([get('/api/state'), get('/api/robot/state'), get('/api/robot/rooms', { action: 'list' }).catch(() => null)]);
    p.info = { account: state.account?.loggedIn ? state.account.name : '', live: state.live?.status || 'disconnected', room: state.live?.roomId || state.config?.room || '', title: state.live?.title || '',
      robot: !!robot.config?.enabled, extra: Array.isArray(rooms?.rooms) ? Math.max(0, rooms.rooms.length - 1) : 0 };
  } catch { /* 刚启动或忙，下次再问 */ }
}
setInterval(() => { Promise.all(accounts.map(a => poll(a.id))).then(push, push); }, 3000).unref();

function snapshot() {
  return {
    accounts: accounts.map(a => { const p = proc(a.id); return { ...a, status: p.status, error: p.error, since: p.since, info: p.info, open: !!settingWindows.get(a.id) }; }),
    settings, memory: { free: os.freemem(), total: os.totalmem() }, version: app.getVersion(),
  };
}
let win = null;
function push() { if (win && !win.isDestroyed()) win.webContents.send('state', snapshot()); }

// —— 每个账号的设置窗口 ——
const settingWindows = new Map();
function openSettings(id) {
  const account = find(id), p = proc(id);
  if (p.status !== 'running') throw new Error('先启动这个账号，再打开设置');
  const existing = settingWindows.get(id);
  if (existing && !existing.isDestroyed()) { if (existing.isMinimized()) existing.restore(); existing.focus(); return; }
  const base = `http://127.0.0.1:${account.port}`;
  const child = new BrowserWindow({ width: 1100, height: 860, minWidth: 760, minHeight: 600, title: `${account.name || account.id} · 机器人设置`, icon, autoHideMenuBar: true, backgroundColor: '#dfebf7', show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  settingWindows.set(id, child);
  child.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url).catch(() => {}); return { action: 'deny' }; });
  child.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(base + '/')) event.preventDefault(); });
  child.on('page-title-updated', event => event.preventDefault());
  child.once('ready-to-show', () => child.show());
  child.on('closed', () => { settingWindows.delete(id); push(); });
  child.loadURL(`${base}/?bot=1`);
  push();
}

// —— 主窗口和托盘 ——
let tray = null;
function showMain() {
  if (!win || win.isDestroyed()) createWindow();
  else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
}
function createWindow() {
  win = new BrowserWindow({ width: 880, height: 640, minWidth: 640, minHeight: 420, title: NAME, icon, autoHideMenuBar: true, backgroundColor: '#eef3f8', show: !process.argv.includes('--hidden'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('close', event => {
    if (quitting) return;
    event.preventDefault(); win.hide();
    if (!settings.trayTipShown && tray) { tray.displayBalloon({ title: NAME, content: '机器人还在后台跑。要彻底退出，右键右下角这个图标 → 退出。', iconType: 'info' }); settings.trayTipShown = true; save(); }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}
function createTray() {
  tray = new Tray(nativeImage.createFromPath(icon));
  tray.setToolTip(NAME);
  tray.setContextMenu(Menu.buildFromTemplate([{ label: '打开管理窗口', click: showMain }, { type: 'separator' }, { label: '退出（停掉所有机器人）', click: () => quit() }]));
  tray.on('click', showMain);
}
async function quit() {
  if (quitting) return;
  if (win && !win.isDestroyed() && accounts.some(a => procs.get(a.id)?.child)) {
    const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['退出', '取消'], defaultId: 1, cancelId: 1, title: NAME, message: '退出会停掉所有机器人账号，确定吗？' });
    if (response !== 0) return;
  }
  quitting = true;
  await Promise.all(accounts.map(a => stop(a.id, { keepEnabled: true })));
  tray?.destroy();
  app.quit();
}

// —— 页面能调的操作 ——
const handle = (channel, fn) => ipcMain.handle(channel, async (_event, ...args) => fn(...args));
handle('state', () => snapshot());
handle('add', async name => {
  const used = new Set(accounts.map(a => a.id)), ports = new Set(accounts.map(a => a.port));
  let n = 1; while (used.has(`bot${n}`)) n++;
  let port = FIRST_PORT; while (ports.has(port) || !await portFree(port)) port++;
  const account = { id: `bot${n}`, name: String(name || '').trim().slice(0, 20) || `机器人${n}`, port, enabled: true };
  accounts.push(account); save();
  await start(account.id);
  return account.id;
});
handle('rename', (id, name) => { find(id).name = String(name || '').trim().slice(0, 20) || id; save(); push(); });
handle('start', id => start(id));
handle('stop', id => stop(id));
handle('restart', async id => { await stop(id, { keepEnabled: true }); await start(id); });
handle('open', id => openSettings(id));
handle('start-all', () => Promise.all(accounts.map(a => start(a.id))));
handle('stop-all', () => Promise.all(accounts.map(a => stop(a.id))));
handle('logs', id => shell.openPath(path.join(dataRoot(), find(id).id)));
handle('remove', async id => {
  const account = find(id);
  await stop(id);
  settingWindows.get(id)?.close();
  accounts = accounts.filter(a => a.id !== id); procs.delete(id); save();
  // 登录信息、设置、记录都在这个文件夹里；删到回收站，误删还能找回来。
  const dir = path.join(dataRoot(), account.id);
  if (fs.existsSync(dir)) await shell.trashItem(dir).catch(() => fs.rmSync(dir, { recursive: true, force: true }));
  push();
});
handle('autostart', on => {
  settings.autostart = !!on; save();
  if (app.isPackaged) app.setLoginItemSettings({ name: NAME, path: process.execPath, args: ['--hidden'], openAtLogin: settings.autostart, enabled: true });
  push();
});

app.on('second-instance', showMain);
// 关机、注销时系统直接让程序退出：不拦窗口；机器人进程发现管理程序没了会自己收尾退出。
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {}); // 窗口都关了也接着跑（托盘里退出）
app.whenReady().then(async () => {
  load();
  createTray();
  createWindow();
  // 上次开着的账号自动启动（服务器重启、程序重开后接着挂）。
  for (const account of accounts) if (account.enabled) start(account.id).catch(() => {});
});
