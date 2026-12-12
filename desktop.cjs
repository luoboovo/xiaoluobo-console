const { app, BrowserWindow, safeStorage, dialog, screen, ipcMain, session, shell, Tray, Menu, desktopCapturer, crashReporter } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startServer } = require('./server.cjs');

app.setName('小萝卜游戏控制台');
// 主进程、画面、显卡等任何进程崩溃都在本机留一份转储（不上传），下次启动记进日志，导出日志就能看出是崩溃还是被结束。
try { crashReporter.start({ uploadToServer: false, compress: true }); } catch {}
let runtime, window, overtimeWindow, mediaWindow, overtimeSize, mediaSize, drag, diagnostics, stopDiagnostics, closing = false;
// 挂在后台：开机自启动时不弹窗口、点 × 只收到右下角托盘，托盘右键「退出」才真正关掉。
let tray = null, background = false, trayHinted = false;
function showConsole() { if (!window || window.isDestroyed()) return; if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
function syncTray() {
  if (background && !tray) {
    tray = new Tray(path.join(__dirname, 'public', 'app-icon.ico'));
    tray.setToolTip('小萝卜游戏控制台（后台运行中）');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: '打开控制台', click: showConsole }, { type: 'separator' }, { label: '退出小萝卜游戏控制台', click: () => app.quit() }]));
    tray.on('click', showConsole); tray.on('double-click', showConsole);
  } else if (!background && tray) { tray.destroy(); tray = null; }
}
// 开机自启动写在当前用户的「启动」项里（和任务管理器的「启动应用」是同一处），带 --autostart 好认出是开机启动的。
const loginItem = () => ({ name: '小萝卜游戏控制台', path: process.execPath, args: ['--autostart'] });
function createStartup(settingsPath) {
  const get = () => {
    const { name, path: exe, args } = loginItem();
    const info = app.isPackaged ? app.getLoginItemSettings({ path: exe, args }) : {};
    const item = info.launchItems?.find(entry => entry.name === name);
    // blocked：启动项还在，但在任务管理器 / Windows 设置里被关掉了
    return { desktop: true, autostart_available: app.isPackaged, autostart: !!(item || info.openAtLogin), blocked: item?.enabled === false, background };
  };
  return {
    get,
    async set({ autostart, background: next }) {
      if (typeof autostart === 'boolean') {
        if (!app.isPackaged) throw new Error('开发版不能设置开机自启动，装好的正式版才可以');
        app.setLoginItemSettings({ ...loginItem(), openAtLogin: autostart, enabled: true });
      }
      if (typeof next === 'boolean' && next !== background) {
        const temp = settingsPath + '.tmp'; await fs.writeFile(temp, JSON.stringify({ background: next })); await fs.rename(temp, settingsPath);
        background = next; syncTray();
      }
      return get();
    }
  };
}
// showErrorBox blocks the main process (server, live connections, overlays), so it is only used when quitting anyway.
function showError(title,error,{blocking=false}={}){diagnostics?.log('error','desktop.error',{title,error});const message=error.message||String(error);if(blocking)dialog.showErrorBox(title,message);else dialog.showMessageBox({type:'error',title,message:title,detail:message}).catch(()=>{});}
// 离开游戏页面（预览已卸载）、控制台窗口藏到托盘或最小化后，网页进程还攥着解码过的图片、字体等缓存，Chromium 只在系统内存紧张时才还。
// 这里替它发一次「内存紧张」通知把缓存还给系统（页面照常运行，之后用到再解码）。这个通知会发给所有网页，
// 所以开着加班机浮窗、游戏画面等直播要用的窗口时不发，免得直播画面因为重新解码图片顿一下。
function createMemoryTrim(contents, { quiet, delayMs = 4000 }) {
  let timer = null;
  const trim = async () => {
    timer = null;
    if (closing || contents.isDestroyed() || !quiet()) return;
    const debug = contents.debugger;
    let attached = false;
    try {
      if (!debug.isAttached()) { debug.attach('1.3'); attached = true; }
      await debug.sendCommand('Memory.simulatePressureNotification', { level: 'critical' });
    } catch (error) { diagnostics?.log('warn', 'desktop.memory_trim_failed', { error }); }
    finally { if (attached && !contents.isDestroyed()) try { debug.detach(); } catch {} }
  };
  return { schedule() { clearTimeout(timer); timer = setTimeout(trim, delayMs); }, cancel() { clearTimeout(timer); timer = null; } };
}
const panelWindows = new Map();
// 送礼截图：每个直播间一个后台静音窗口看B站直播（lib/live-capture.cjs），加上选文件夹、打开文件。
function createSnapshotTools() {
  const captures = new Set();
  return {
    newLiveCapture() { const capture = require('./lib/live-capture.cjs').createLiveCapture({ BrowserWindow, session, log: (...args) => diagnostics?.log(...args) }); captures.add(capture); const close = capture.close; capture.close = () => { captures.delete(capture); close(); }; return capture; },
    owns: win => [...captures].some(capture => capture.owns(win)),
    defaultFolder: path.join(app.getPath('pictures'), '小萝卜送礼截图'),
    async chooseFolder(current) {
      const owner = window && !window.isDestroyed() ? window : undefined;
      const result = await dialog.showOpenDialog(owner, { title: '选择送礼截图保存位置', defaultPath: current, properties: ['openDirectory', 'createDirectory'] });
      return result.canceled ? '' : result.filePaths[0] || '';
    },
    async openPath(target) { const error = await shell.openPath(target); if (error) throw new Error(error); }
  };
}
function createUpdater() {
  const { Updater } = require('./lib/updater.cjs'), { UPDATE_PUBLIC_KEY } = require('./lib/update-key.cjs'), { launchInstaller } = require('./lib/update-install.cjs');
  return new Updater({
    currentVersion: app.getVersion(), publicKey: UPDATE_PUBLIC_KEY, downloadDir: path.join(app.getPath('temp'), 'xiaoluobo-update'),
    log: (...args) => diagnostics?.log(...args),
    // 装更新：交给后台脚本等控制台退出后静默安装、重新打开，这边正常退出（会先保存加班记录等）。
    launch: async installer => { launchInstaller({ installer }); setTimeout(() => app.quit(), 800); }
  });
}
ipcMain.on('overtime-drag', (event, phase) => {
  const panel = Array.from(panelWindows.values()).find(record => record.window && event.sender === record.window.webContents);
  const target = panel?.window || [overtimeWindow,mediaWindow].find(win => win && !win.isDestroyed() && event.sender === win.webContents);
  if (!target || target.isDestroyed() || event.sender.getURL() !== (panel?.url || runtime.url + (target === mediaWindow ? '/overtime/?media=1' : '/overtime/'))) return;
  const cursor = screen.getCursorScreenPoint();
  if (phase === 'start' || phase === 'resize-start') drag = { target, cursor, bounds:{...target.getContentBounds(),...(panel?.size || (target === mediaWindow ? mediaSize : overtimeSize))}, resize:phase === 'resize-start' };
  else if (phase === 'move' && drag?.target === target && !drag.resize) {
    // 复用设定尺寸，避免Windows屏幕缩放的取整误差在多次拖动间累积。
    target.setContentBounds({ ...drag.bounds, x:drag.bounds.x + cursor.x - drag.cursor.x, y:drag.bounds.y + cursor.y - drag.cursor.y });
  }
  else if (phase === 'resize-move' && drag?.target === target && drag.resize) {
    const media = target === mediaWindow, size = {width:Math.max(media ? 160 : panel ? 240 : 320,drag.bounds.width + cursor.x - drag.cursor.x),height:Math.max(media ? 90 : panel ? 160 : 180,drag.bounds.height + cursor.y - drag.cursor.y)};
    if (panel) panel.size = size; else if (media) mediaSize = size; else overtimeSize = size;
    target.setContentBounds({ ...drag.bounds, ...size });
  }
  else if (phase === 'end' && drag?.target === target) drag = null;
});
const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  require('./lib/desktop-diagnostics.cjs').guardMainProcess(process,{log:(...args)=>diagnostics?.log(...args)},message=>runtime?.services.addEvent('system','',`后台出错已记录，程序继续运行：${message}`));
  // 再双击图标：挂在后台时把藏起来的窗口叫出来
  app.on('second-instance', showConsole);
  app.whenReady().then(async () => {
    const dataDir = app.getPath('userData'), secretPath = path.join(dataDir, 'credentials.bin');
    diagnostics=require('./lib/diagnostics.cjs').createDiagnostics(dataDir);
    await diagnostics.ready;
    stopDiagnostics=require('./lib/desktop-diagnostics.cjs').monitorDesktop(app,diagnostics);
    require('./lib/crash-dumps.cjs').scanCrashDumps(app.getPath('crashDumps')).then(({fresh,removed,total})=>{
      for(const dump of fresh)diagnostics?.log('error','crash.dump_found',dump);
      if(removed.length)diagnostics?.log('info','crash.dumps_pruned',{removed:removed.length,kept:total});
    }).catch(error=>diagnostics?.log('warn','crash.scan_failed',{error}));
    const secrets = {
      load: async () => {
        try { return JSON.parse(safeStorage.decryptString(await fs.readFile(secretPath))); }
        catch (error) { if (error.code === 'ENOENT') return {}; throw new Error('授权文件无法读取，原文件已保留'); }
      },
      save: async data => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭证加密不可用，无法保存授权');
        const temp = `${secretPath}.tmp`; await fs.writeFile(temp, safeStorage.encryptString(JSON.stringify(data))); await fs.rename(temp, secretPath);
      }
    };
    const douyin=require('./lib/douyin-desktop.cjs').createDouyinDesktop({BrowserWindow,session});
    app.on('before-quit',()=>douyin.close());
    // 推送更新：只有装好的正式版才检查（开发时 electron . 跑的不检查）。
    const updater = app.isPackaged ? createUpdater() : null;
    const snapshotTools = createSnapshotTools();
    const startupPath = path.join(dataDir, 'desktop-startup.json');
    background = (await fs.readFile(startupPath, 'utf8').then(JSON.parse).catch(() => ({}))).background === true;
    const startup = createStartup(startupPath);
    syncTray();
    // 点歌台的 CD 唱片机：听电脑的声音
    const audioMeter=require('./lib/audio-meter-desktop.cjs').createAudioMeter({BrowserWindow,session,desktopCapturer,ipcMain,pageUrl:()=>runtime?.url?runtime.url+'/song/meter/':'',log:(level,event,data)=>diagnostics?.log(level,event,data)});
    runtime = await startServer({ dataDir, secrets, douyin, diagnostics, updater, audioMeter, snapshotTools, startup, autoSyncGifts: true, licenseOnline: true, openLogs:async logDir=>{const error=await shell.openPath(logDir);if(error)throw new Error(error);}, port: 3181, overtimeLegacyFiles:[path.join(app.getPath('appData'), '小萝卜巨无霸加班机', 'config.json')],feedingLegacyFiles:[path.join(app.getPath('documents'),'ChatGPT','B站弹幕小游戏','config.json')] });
    const boundsPath = path.join(dataDir, 'overtime-window.json');
    const loadBounds = async file => {
      const bounds = await fs.readFile(file,'utf8').then(JSON.parse).catch(() => ({}));
      return ['x','y','width','height'].every(key => Number.isInteger(bounds[key])) && bounds.width > 0 && bounds.height > 0 && screen.getAllDisplays().some(({workArea:r}) => bounds.x < r.x+r.width && bounds.x+bounds.width > r.x && bounds.y < r.y+r.height && bounds.y+30 > r.y) ? bounds : {};
    };
    let overtimeBounds = await loadBounds(boundsPath);
    // 合体模式的浮窗比例不一样，大小位置单独记。
    const comboBoundsPath = path.join(dataDir, 'overtime-combo-window.json');
    let comboBounds = await loadBounds(comboBoundsPath), overtimeCombo = false;
    const panelBounds = new Map();
    for (const panel of runtime.overtime.state.config.gift_panels) panelBounds.set(panel.id,await loadBounds(path.join(dataDir,`gift-panel-${panel.id}-window.json`)));
    const mediaBoundsPath = path.join(dataDir,'overtime-media-window.json');
    let mediaBounds = await loadBounds(mediaBoundsPath);
    // 后台看直播的隐藏窗口（送礼截图）不算：主窗口关了就退出。
    const quitIfOnlyMedia = () => { if (BrowserWindow.getAllWindows().every(win => win === mediaWindow || snapshotTools.owns(win) || audioMeter.owns(win))) app.quit(); };
    // A hidden media window keeps its renderer and last image or video decoded; release it after a minute without media.
    let mediaIdleTimer;
    const showMedia = cue => {
      if (closing) return;
      clearTimeout(mediaIdleTimer);
      if (!cue) {
        if (!mediaWindow || mediaWindow.isDestroyed()) return;
        mediaWindow.hide();
        const idle = mediaWindow;
        mediaIdleTimer = setTimeout(() => { if (!closing && idle === mediaWindow && !idle.isDestroyed() && !idle.isVisible() && !runtime.overtime.mediaCue) idle.close(); }, Number(process.env.LUOBO_MEDIA_IDLE_MS) || 60000);
        return;
      }
      if (mediaWindow && !mediaWindow.isDestroyed()) { mediaWindow.showInactive(); return; }
      mediaSize = {width:mediaBounds.width || 640,height:mediaBounds.height || 360};
      const workArea = screen.getPrimaryDisplay().workArea;
      mediaWindow = new BrowserWindow({title:'加班机 · 图片和视频',x:workArea.x+workArea.width-mediaSize.width-30,y:workArea.y+30,...mediaBounds,...mediaSize,useContentSize:true,minWidth:160,minHeight:90,show:false,frame:false,thickFrame:false,transparent:true,alwaysOnTop:true,resizable:true,autoHideMenuBar:true,backgroundColor:'#00000000',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required',preload:path.join(__dirname,'overtime-preload.cjs')}});
      const child = mediaWindow, url = runtime.url+'/overtime/?media=1';
      child.webContents.setWindowOpenHandler(() => ({action:'deny'}));
      child.webContents.on('will-navigate',(event,nextUrl) => {if(nextUrl !== url)event.preventDefault();});
      child.on('close',() => {mediaBounds={...child.getBounds(),...mediaSize};fs.writeFile(mediaBoundsPath,JSON.stringify(mediaBounds)).catch(error=>showError('素材浮窗位置保存失败',error));});
      child.on('closed',() => {mediaWindow=null;if(drag?.target===child)drag=null;quitIfOnlyMedia();});
      child.loadURL(url).then(() => {if(!child.isDestroyed() && runtime.overtime.mediaCue && !closing)child.showInactive();}).catch(error => {if(!closing)showError('素材浮窗加载失败',error);});
    };
    runtime.onOvertimeMedia(showMedia);
    window = new BrowserWindow({ width: 1280, height: 880, minWidth: 920, minHeight: 700, show: false, title: '小萝卜游戏控制台', icon: path.join(__dirname, 'public', 'app-icon.ico'), backgroundColor: '#dfebf7', autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, autoplayPolicy: 'no-user-gesture-required' } });
    window.webContents.setWindowOpenHandler(({ url }) => {
      const panel = runtime.overtime.state.config.gift_panels.find(panel => url === `${runtime.url}/overtime/?panel=${panel.id}`);
      if (panel) {
        const existing = panelWindows.get(panel.id);
        if (existing?.window && !existing.window.isDestroyed()) { existing.window.show(); existing.window.focus(); return {action:'deny'}; }
        const bounds = panelBounds.get(panel.id) || {}, size = {width:bounds.width || 640,height:bounds.height || 360};
        panelWindows.set(panel.id,{url,size,window:null});
        return {action:'allow',overrideBrowserWindowOptions:{title:`${panel.name} · 礼物面板`,...bounds,...size,useContentSize:true,minWidth:240,minHeight:160,frame:false,thickFrame:false,transparent:true,alwaysOnTop:true,resizable:true,autoHideMenuBar:true,backgroundColor:'#00000000',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,preload:path.join(__dirname,'overtime-preload.cjs')}}};
      }
      if (url === runtime.url + '/overtime/') {
        if (overtimeWindow && !overtimeWindow.isDestroyed()) { overtimeWindow.show(); overtimeWindow.focus(); return { action:'deny' }; }
        const combo = runtime.overtime.state.config.combo, area = screen.getPrimaryDisplay().workArea;
        overtimeCombo = combo.enabled;
        const savedBounds = overtimeCombo ? comboBounds : overtimeBounds, fit = overtimeCombo ? Math.min(1,area.width * .9 / combo.width,area.height * .9 / combo.height) : 1;
        overtimeSize = {width:savedBounds.width || (overtimeCombo ? Math.round(combo.width * fit) : 960),height:savedBounds.height || (overtimeCombo ? Math.round(combo.height * fit) : 320)};
        return { action:'allow', overrideBrowserWindowOptions:{ title:'巨无霸加班机 · 浮窗', ...savedBounds, ...overtimeSize, useContentSize:true, minWidth:320, minHeight:180, frame:false, thickFrame:false, transparent:true, alwaysOnTop:true, resizable:true, autoHideMenuBar:true, backgroundColor:'#00000000', webPreferences:{ contextIsolation:true, nodeIntegration:false, sandbox:true, backgroundThrottling:false, autoplayPolicy:'no-user-gesture-required', preload:path.join(__dirname,'overtime-preload.cjs') } } };
      }
      if(url===runtime.url+'/feeding/')return {action:'allow',overrideBrowserWindowOptions:{title:'小萝卜吃吃吃 · 网页操作',width:1280,height:760,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#e8ede8',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}}};
      if([runtime.url+'/mower/',runtime.url+'/mower/?play=1'].includes(url))return {action:'allow',overrideBrowserWindowOptions:{title:url.endsWith('?play=1')?'萝卜割草 · 操作窗口（WASD / 方向键）':'萝卜割草 · 直播画面',width:1280,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#7fb35c',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url===runtime.url+'/battle/')return {action:'allow',overrideBrowserWindowOptions:{title:'泽小酱闯关 · 直播画面',width:960,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#1d2a1a',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url.startsWith(runtime.url+'/draw/?k='))return {action:'allow',overrideBrowserWindowOptions:{title:url.includes('#host=')?'你画我猜 · 主播画板':'你画我猜 · 观众页',width:520,height:900,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#fdf6e9',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url===runtime.url+'/draw-guess/')return {action:'allow',overrideBrowserWindowOptions:{title:'你画我猜 · 直播画面',width:1280,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#fdf6e9',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url===runtime.url+'/number-bomb/')return {action:'allow',overrideBrowserWindowOptions:{title:'数字炸弹 · 直播画面',width:1280,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#f6f1e7',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url===runtime.url+'/blackjack/')return {action:'allow',overrideBrowserWindowOptions:{title:'21点 · 直播画面',width:1280,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#0b0710',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url.startsWith(runtime.url+'/fuweng/play/'))return {action:'allow',overrideBrowserWindowOptions:{title:url.includes('#host=')?'像素大富翁 · 主播端':'像素大富翁 · 玩家页',width:440,height:880,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#f4efff',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url===runtime.url+'/fuweng/')return {action:'allow',overrideBrowserWindowOptions:{title:'像素大富翁 · 直播画面',width:1280,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#1a1530',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url===runtime.url+'/dice/')return {action:'allow',overrideBrowserWindowOptions:{title:'摇骰子 · 直播画面',width:1280,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#2a140c',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if(url===runtime.url+'/roulette/')return {action:'allow',overrideBrowserWindowOptions:{title:'西部轮盘 · 直播画面',width:1280,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#1d120b',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      if([runtime.url+'/lottery/',...['wheel','duel','scratch','grid'].map(mode=>runtime.url+'/lottery/?game='+mode)].includes(url))return {action:'allow',overrideBrowserWindowOptions:{title:'抽奖工具 · 直播画面',width:1280,height:720,useContentSize:true,autoHideMenuBar:true,backgroundColor:'#f7f3e8',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}}};
      // AI 服务商「获取 Key」、爱发电购买页面用系统浏览器打开；只放行内置的这几个地址。
      if (runtime.externalPages?.has(url)) { shell.openExternal(url).catch(error => showError('打开网页失败', error)); return { action:'deny' }; }
      return url.startsWith(runtime.url + '/noodle/') ? { action:'allow', overrideBrowserWindowOptions:{ title:'弹幕面馆', width:1920, height:1080, useContentSize:true, autoHideMenuBar:true, backgroundColor:'#f6e5c4', webPreferences:{ contextIsolation:true, nodeIntegration:false, sandbox:true, backgroundThrottling:false } } } : { action:'deny' };
    });
    window.webContents.on('did-create-window', (child, details) => {
      const entry = Array.from(panelWindows).find(([,record]) => record.url === details.url);
      if (entry) {
        const [id,record] = entry; record.window = child;
        child.webContents.setWindowOpenHandler(() => ({action:'deny'}));
        child.webContents.on('will-navigate',(event,url) => {if(url !== record.url)event.preventDefault();});
        child.on('close',() => {const bounds = {...child.getBounds(),...record.size}; panelBounds.set(id,bounds); fs.writeFile(path.join(dataDir,`gift-panel-${id}-window.json`),JSON.stringify(bounds)).catch(error => showError('礼物面板位置保存失败',error));});
        child.on('closed',() => {panelWindows.delete(id); if(drag?.target === child)drag = null; quitIfOnlyMedia();});
        return;
      }
      if (details.url !== runtime.url + '/overtime/') return;
      overtimeWindow = child;
      child.webContents.setWindowOpenHandler(() => ({ action:'deny' }));
      child.webContents.on('will-navigate', (event, url) => { if (url !== runtime.url + '/overtime/') event.preventDefault(); });
      child.on('close', () => { const bounds = {...child.getBounds(),...overtimeSize}; if (overtimeCombo) comboBounds = bounds; else overtimeBounds = bounds; fs.writeFile(overtimeCombo ? comboBoundsPath : boundsPath, JSON.stringify(bounds)).catch(error => showError('浮窗位置保存失败', error)); });
      child.on('closed', () => { overtimeWindow = null; if(drag?.target===child)drag=null; quitIfOnlyMedia(); });
    });
    window.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(runtime.url + '/')) event.preventDefault(); });
    // 只有控制台自己和后台看直播的隐藏窗口（送礼截图、抖音连接）时才释放缓存；其他窗口（浮窗、游戏画面）开着就不动。
    const memoryTrim = createMemoryTrim(window.webContents, { quiet: () => BrowserWindow.getAllWindows().every(win => win === window || snapshotTools.owns(win) || !win.isVisible()) });
    // 切换页面时控制台会把离开的那个游戏预览换成空白页。
    window.webContents.on('did-frame-navigate', (_event, url, _code, _status, isMainFrame) => { if (!isMainFrame && url === 'about:blank') memoryTrim.schedule(); });
    window.on('hide', memoryTrim.schedule); window.on('minimize', memoryTrim.schedule); window.on('closed', memoryTrim.cancel);
    window.webContents.session.setPermissionRequestHandler((_contents, permission, callback, details) => callback(permission === 'clipboard-sanitized-write' && details.requestingUrl.startsWith(runtime.url + '/')));
    window.webContents.session.setPermissionCheckHandler((_contents, permission, requestingOrigin) => permission === 'clipboard-sanitized-write' && requestingOrigin === runtime.url);
    window.webContents.session.on('will-download', (_event, item) => {
      const source = item.getURL();
      if (!source.startsWith(runtime.url + '/') && !source.startsWith('blob:' + runtime.url + '/')) { item.cancel(); return; }
    });
    // 挂在后台：点 × 只把窗口藏起来（关机、注销、托盘「退出」、装更新时照常关）
    window.on('close', event => {
      if (!background || closing) return;
      event.preventDefault(); window.hide();
      if (!trayHinted && tray) { trayHinted = true; tray.displayBalloon({ iconType: 'info', title: '小萝卜游戏控制台还在后台运行', content: '点右下角托盘图标可以重新打开；右键图标选「退出」才会真正关掉。' }); }
    });
    // 关机 / 注销时 Windows 会直接结束程序，来不及走正常退出：先记一笔，免得下次被当成崩溃。
    const sessionEnd = event => () => { closing = true; diagnostics?.log('warn', event, {}); diagnostics?.flush().catch(() => {}); };
    window.on('query-session-end', sessionEnd('desktop.session_ending'));
    window.on('session-end', sessionEnd('desktop.session_end'));
    await window.loadURL(runtime.url);
    window.on('closed',quitIfOnlyMedia);
    // 开机自启动 + 挂在后台：不弹窗口，只在托盘里
    if (!(background && process.argv.includes('--autostart'))) window.show();
    else diagnostics?.log('info', 'desktop.started_hidden', {});
    // 每次打开控制台都检查一次更新（3 秒后，等界面先出来），之后每 6 小时再查一次；有新版本控制台会弹窗。
    if (updater) { setTimeout(() => updater.check(), 3000); setInterval(() => updater.check(), 6 * 3600 * 1000); }
  }).catch(async error => {closing=true;showError('控制台启动失败',error,{blocking:true});stopDiagnostics?.();await diagnostics?.close().catch(()=>{});app.quit();});
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (!runtime || closing) return;
    event.preventDefault(); closing = true;stopDiagnostics?.();
    runtime.close().catch(error => showError('加班记录保存失败', error, {blocking:true})).finally(async () => {stopDiagnostics?.();await diagnostics?.close().catch(()=>{});app.quit();});
  });
}
