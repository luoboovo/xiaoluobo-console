// 小萝卜授权助手：按客户的机器码签激活码；管理客户列表（续期、停用）；设置哪些功能要授权并发布到腾讯云。
// 授权私钥和腾讯云上传密钥都用系统加密（Windows DPAPI）存在本机，安装包里不带任何密钥。
const { app, BrowserWindow, ipcMain, dialog, safeStorage, clipboard } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const lib = name => { try { return require(`./lib/${name}`); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; return require(`../../lib/${name}`); } };
const L = lib('license.cjs');
const { LICENSE_PUBLIC_KEY } = lib('license-key.cjs');
const { putObject, checkCredentials } = lib('cos.cjs');
const { UPDATE_BASE_URL } = lib('updater.cjs');

app.setName('小萝卜授权助手');
if (!app.requestSingleInstanceLock()) app.quit();
let win;
const file = name => path.join(app.getPath('userData'), name);
const fingerprint = publicKeyBase64 => crypto.createHash('sha256').update(publicKeyBase64).digest('hex').slice(0, 12).toUpperCase().match(/.{4}/g).join('-');

// —— 加密保存的东西 ——
function readSecret(name) {
  try { return safeStorage.decryptString(fs.readFileSync(file(name))); } catch { return null; }
}
function writeSecret(name, text) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('这台电脑的系统加密不可用，没法安全保存');
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(file(name), safeStorage.encryptString(text));
}
function privateKey() {
  const pem = readSecret('license-key.bin');
  if (!pem) throw new Error('请先导入授权私钥');
  return crypto.createPrivateKey(pem);
}
const credentials = () => { try { return JSON.parse(readSecret('cos-key.bin')); } catch { return null; } };

// —— 客户列表（不加密，里面只有激活码和客户名，没有私钥）——
function readJson(name, fallback) { try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return fallback; } }
function writeJson(name, data) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const temp = file(name + '.tmp'); fs.writeFileSync(temp, JSON.stringify(data, null, 2)); fs.renameSync(temp, file(name));
}
const records = () => readJson('licenses.json', { version: 1, list: [] }).list;
const saveRecords = list => writeJson('licenses.json', { version: 1, list });
// 本机记着的收费清单草稿：{ paid, updated }；第一次打开时用线上的那份。
const draft = () => readJson('policy-draft.json', null);

// —— 能授权的功能列表 ——
// 腾讯云上的 license-features.json 为主（控制台加了新功能，发版时传上去，授权助手不用重装）；
// 读不到就用上次读到的（features-cache.json），再没有就用安装包自带的。
let featureList, featureSource = 'builtin', featureError = '';
function cachedList() {
  if (featureList === undefined) { try { featureList = L.cleanFeatureList(readJson('features-cache.json', null)); featureSource = 'cache'; } catch { featureList = null; } }
  return featureList;
}
const features = () => L.mergeFeatures(cachedList()?.features);
const known = () => new Set(features().map(f => f.id));
const featuresInfo = () => ({ source: featureSource, version: cachedList()?.version || '', updated: cachedList()?.updated || 0, error: featureError });
async function refreshFeatures() {
  cachedList();
  try {
    const response = await fetch(`${UPDATE_BASE_URL}/${L.FEATURES_KEY}?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (response.status === 404) throw new Error('线上还没有功能列表');
    if (!response.ok) throw new Error(`读取线上功能列表失败（${response.status}）`);
    const list = L.verifyFeatureList(await response.json(), LICENSE_PUBLIC_KEY);
    if (!featureList || list.updated >= featureList.updated) { featureList = list; writeJson('features-cache.json', list); }
    featureSource = 'online'; featureError = '';
  } catch (error) { featureSource = featureList ? 'cache' : 'builtin'; featureError = error.message; }
  return { features: features(), features_info: featuresInfo() };
}

async function onlinePolicy() {
  const response = await fetch(`${UPDATE_BASE_URL}/${L.POLICY_KEY}?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`读取线上收费清单失败（${response.status}）`);
  return L.verifyPolicy(await response.json(), LICENSE_PUBLIC_KEY, known());
}

ipcMain.handle('state', () => {
  const pem = readSecret('license-key.bin');
  let key = { saved: false };
  if (pem) {
    try { const pub = crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64'); key = { saved: true, fingerprint: fingerprint(pub), match: pub === LICENSE_PUBLIC_KEY }; }
    catch { key = { saved: false, error: '保存的私钥读不出来了，请重新导入' }; }
  }
  const cos = credentials();
  return { key, cos: cos ? { saved: true, id: `${cos.secretId.slice(0, 6)}…${cos.secretId.slice(-4)}` } : { saved: false }, features: features(), features_info: featuresInfo(), records: records(), draft: draft(), encryption: safeStorage.isEncryptionAvailable(), version: app.getVersion(), today: L.today(), expected: fingerprint(LICENSE_PUBLIC_KEY) };
});

ipcMain.handle('import-key', async () => {
  const result = await dialog.showOpenDialog(win, { title: '选择授权私钥（license-signing-key.pem）', filters: [{ name: '私钥', extensions: ['pem'] }], properties: ['openFile'] });
  if (result.canceled) return null;
  const pem = fs.readFileSync(result.filePaths[0], 'utf8');
  let pub;
  try { pub = crypto.createPublicKey(crypto.createPrivateKey(pem)).export({ type: 'spki', format: 'der' }).toString('base64'); }
  catch { throw new Error('这个文件不是私钥'); }
  if (pub !== LICENSE_PUBLIC_KEY) throw new Error('这把私钥和控制台里的公钥对不上，用它签的激活码客户那边用不了');
  writeSecret('license-key.bin', pem);
  return { saved: true, fingerprint: fingerprint(pub), match: true };
});
ipcMain.handle('clear-key', () => { fs.rmSync(file('license-key.bin'), { force: true }); return { saved: false }; });

ipcMain.handle('issue', (_event, input) => {
  const data = L.cleanLicense({ id: L.newLicenseId(), customer: input?.customer, machine: input?.machine, features: input?.features, expires: input?.expires || null, issued: L.today() }, known());
  if (data.expires && data.expires < data.issued) throw new Error('到期日期不能早于今天');
  const code = L.signLicense(data, privateKey(), known());
  const record = { ...data, note: String(input?.note || '').slice(0, 200), code, revoked: false, created: Date.now(), ...(input?.replaces ? { replaces: String(input.replaces) } : {}) };
  saveRecords([record, ...records()]);
  return record;
});
ipcMain.handle('copy', (_event, text) => { clipboard.writeText(String(text || '')); return true; });
ipcMain.handle('set-revoked', (_event, { id, revoked }) => {
  const list = records(), record = list.find(r => r.id === id);
  if (!record) throw new Error('没有这条授权');
  // unrevoked：在这台电脑上手动恢复过的，发布时才会从线上的停用名单里去掉（没碰过的不会把别的电脑停用的冲掉）。
  record.revoked = !!revoked; record.unrevoked = !revoked; saveRecords(list);
  return record;
});
ipcMain.handle('delete-record', (_event, id) => { saveRecords(records().filter(r => r.id !== id)); return true; });

ipcMain.handle('online-policy', () => onlinePolicy());
ipcMain.handle('refresh-features', () => refreshFeatures());
ipcMain.handle('save-draft', (_event, paid) => { const next = { paid: L.cleanPolicy({ app: 'xiaoluobo-license-policy', paid, updated: 0 }, known()).paid }; writeJson('policy-draft.json', next); return next; });
ipcMain.handle('save-credentials', async (_event, input) => {
  const value = { secretId: String(input?.secretId || '').trim(), secretKey: String(input?.secretKey || '').trim() };
  await checkCredentials(value);
  writeSecret('cos-key.bin', JSON.stringify(value));
  return { saved: true, id: `${value.secretId.slice(0, 6)}…${value.secretId.slice(-4)}` };
});
ipcMain.handle('clear-credentials', () => { fs.rmSync(file('cos-key.bin'), { force: true }); return { saved: false }; });
// 发布：收费清单用本机草稿；停用名单 = 本机停用的 + 线上已经停用的（在别的电脑上停用的不会被冲掉）。
ipcMain.handle('publish', async (_event, paid) => {
  const cos = credentials();
  if (!cos) throw new Error('请先保存腾讯云上传密钥');
  const online = await onlinePolicy();
  const revoked = [...new Set([...(online?.revoked || []), ...records().filter(r => r.revoked).map(r => r.id)])];
  const restored = new Set(records().filter(r => !r.revoked && r.unrevoked).map(r => r.id));
  const policy = { app: 'xiaoluobo-license-policy', paid, revoked: revoked.filter(id => !restored.has(id)), updated: Math.max(Date.now(), (online?.updated || 0) + 1) };
  const document = L.signPolicy(policy, privateKey(), known());
  await putObject(cos, L.POLICY_KEY, { body: JSON.stringify(document), contentType: 'application/json' });
  const check = await onlinePolicy();
  if (!check || check.updated !== policy.updated) throw new Error('上传了，但回读核对没对上，请稍后点刷新看看');
  writeJson('policy-draft.json', { paid: check.paid });
  return check;
});

ipcMain.handle('export', async () => {
  const result = await dialog.showSaveDialog(win, { title: '导出客户列表', defaultPath: `小萝卜授权客户-${L.today()}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (result.canceled) return null;
  fs.writeFileSync(result.filePath, JSON.stringify({ version: 1, list: records(), draft: draft() }, null, 2));
  return result.filePath;
});
// 导入：按授权编号合并，已有的保留本机这份（停用状态取两边任一停用）。
ipcMain.handle('import', async () => {
  const result = await dialog.showOpenDialog(win, { title: '导入客户列表', filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] });
  if (result.canceled) return null;
  const data = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'));
  if (!Array.isArray(data?.list)) throw new Error('不是授权助手导出的客户列表');
  const list = records(), byId = new Map(list.map(r => [r.id, r]));
  let added = 0;
  for (const item of data.list) {
    try { L.verifyLicense(item.code, LICENSE_PUBLIC_KEY); } catch { continue; }
    const mine = byId.get(item.id);
    if (mine) { mine.revoked = mine.revoked || !!item.revoked; continue; }
    list.push(item); byId.set(item.id, item); added++;
  }
  list.sort((a, b) => (b.created || 0) - (a.created || 0));
  saveRecords(list);
  if (!draft() && data.draft) writeJson('policy-draft.json', data.draft);
  return { added, total: list.length };
});

app.whenReady().then(() => {
  win = new BrowserWindow({ width: 980, height: 820, minWidth: 760, minHeight: 600, title: '小萝卜授权助手', backgroundColor: '#eef4fa', autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
