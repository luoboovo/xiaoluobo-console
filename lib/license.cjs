// 按机器码授权：客户把机器码发给小萝卜 → 「小萝卜授权助手」用私钥签出激活码 → 客户粘贴进控制台解锁功能。
// 哪些功能要授权（收费清单）和吊销名单也用同一把私钥签名，放在腾讯云 COS 上，控制台定时拉；改收费功能不用发新版。
// 激活码 = XLB1.<内容 base64url>.<Ed25519 签名 base64url>；收费清单 = { payload, signature }（和更新清单一样）。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { FEATURES: GAME_FEATURES } = require('./feature-switches.cjs');
const { UPDATE_BASE_URL } = require('./updater.cjs');
const { CONFIG_KEY: REDEEM_CONFIG_KEY, cleanConfig: cleanRedeemConfig, normalizeCode: normalizeRedeemCode } = require('./redeem.cjs');

const PREFIX = 'XLB1';
const POLICY_KEY = 'license-policy.json';
const SALT = 'xiaoluobo-license-v1';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// 能锁的功能：玩法总开关 + 直播机器人（总开关、各子功能、其他直播间）。
// 子功能写成「robot.xxx」：机器人整体要授权时，子功能也跟着锁。
const ROBOT_FEATURES = [
  { id: 'robot', name: '直播机器人', hint: '机器人总开关（锁上后下面的都用不了）' },
  { id: 'robot.welcome', name: '机器人 · 欢迎进场' },
  { id: 'robot.entrance', name: '机器人 · 专属进场视频' },
  { id: 'robot.gift', name: '机器人 · 感谢礼物' },
  { id: 'robot.follow', name: '机器人 · 感谢关注' },
  { id: 'robot.blindbox', name: '机器人 · 盲盒查询' },
  { id: 'robot.pk', name: '机器人 · PK 查对手' },
  { id: 'robot.ai', name: '机器人 · AI 聊天' },
  { id: 'robot.ai_answer', name: '机器人 · AI 应答' },
  { id: 'robot.cue', name: '机器人 · 点名冒泡' },
  { id: 'robot.scene_command', name: '机器人 · 直播场景口令' },
  { id: 'robot.rooms', name: '机器人 · 其他直播间', hint: '除主直播间外再加直播间' },
];
// 一键外网扫码（走小萝卜的中转服务器）：不是玩法开关，单独授权；中转服务器（relay/relay.cjs）也按这个编号查激活码。
const SCAN_FEATURE = 'public_scan';
// 弹幕姬的飘屏弹幕画面：弹幕姬本身（手机聊天）不收费，只锁这一种画面。
const FLOAT_FEATURE = 'danmaku_float';
const EXTRA_FEATURES = [
  { id: FLOAT_FEATURE, name: '飘屏弹幕', hint: '弹幕姬的飘屏画面：彩色描边小框在直播画面上随机飘', group: '玩法' },
  { id: SCAN_FEATURE, name: '一键外网扫码', hint: '你画我猜、像素大富翁：外地观众扫码一起玩，不用装内网穿透', group: '联网服务' }
];
const LICENSE_FEATURES = [...GAME_FEATURES.map(({ id, name, hint }) => ({ id, name, hint, group: '玩法' })), ...EXTRA_FEATURES, ...ROBOT_FEATURES.map(f => ({ ...f, group: '直播机器人' }))];
const FEATURE_IDS = new Set(LICENSE_FEATURES.map(f => f.id));
// 一直收费的功能：不管腾讯云上的收费清单怎么写都锁着，激活码里带了才能用（小萝卜定的：礼物墙、像素大富翁、一键外网扫码、飘屏弹幕默认上锁）。
const ALWAYS_PAID = new Set(['gift_wall', 'fuweng', SCAN_FEATURE, FLOAT_FEATURE]);
// 功能编号的样子（以后新加的功能也这样）。控制台验激活码时只看样子：比自己新的版本加的功能不认识也没关系，
// 激活码照样能用，那个功能这一版本来就没有。授权助手签发时才严格按「能授权的功能列表」查。
const FEATURE_ID = /^[a-z][a-z0-9_]{0,31}(\.[a-z][a-z0-9_]{0,31})?$/;
// 能授权的功能列表：发新版控制台时签名传到腾讯云，授权助手启动时读，加了新功能授权助手不用跟着更新。
const FEATURES_KEY = 'license-features.json';

const b64u = buffer => Buffer.from(buffer).toString('base64url');
const publicKeyOf = key => typeof key === 'string' ? crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }) : key;
const privateKeyOf = key => typeof key === 'string' ? crypto.createPrivateKey(key) : key;

// —— 机器码 ——
// 系统自带的机器标识（重装系统会变）加盐做哈希，只给出 16 位，看不出原来的值。
function formatMachine(raw) {
  const hex = crypto.createHash('sha256').update(`${SALT}:${String(raw).trim().toLowerCase()}`).digest('hex').slice(0, 16).toUpperCase();
  return `XLB-${hex.match(/.{4}/g).join('-')}`;
}
const MACHINE = /^XLB-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
function normalizeMachineCode(text) {
  const code = String(text || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!MACHINE.test(code)) throw new Error('机器码格式不对，应该像 XLB-1A2B-3C4D-5E6F-7A8B');
  return code;
}
function run(file, args) {
  return new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, timeout: 10000 }, (error, stdout) => error ? reject(error) : resolve(String(stdout))));
}
async function readMachineId({ platform = process.platform, exec = run, readFile = fs.promises.readFile } = {}) {
  let raw = '';
  if (platform === 'win32') {
    const out = await exec('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64']);
    raw = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/i)?.[1] || '';
  } else if (platform === 'darwin') {
    const out = await exec('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
    raw = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1] || '';
  } else {
    for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) { raw = String(await readFile(file, 'utf8').catch(() => '')).trim(); if (raw) break; }
  }
  if (!raw) throw new Error('读不到这台电脑的机器标识');
  return formatMachine(raw);
}

// —— 激活码 ——
// known：签发时传「能授权的功能」（Set），不在里面的拒绝；不传（控制台验激活码）只看编号的样子。
function cleanLicense(data, known = null) {
  if (!data || typeof data !== 'object') throw new Error('授权内容无效');
  const id = String(data.id || ''), customer = String(data.customer ?? '').trim().slice(0, 40);
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) throw new Error('授权编号无效');
  const machine = normalizeMachineCode(data.machine);
  if (!Array.isArray(data.features) || !data.features.length) throw new Error('至少要开一个功能');
  const features = data.features.includes('*') ? ['*'] : [...new Set(data.features.map(String))];
  if (features[0] !== '*' && features.some(f => known ? !known.has(f) : !FEATURE_ID.test(f))) throw new Error('授权里有不认识的功能');
  const expires = data.expires == null ? null : String(data.expires);
  if (expires !== null && (!DATE.test(expires) || Number.isNaN(expiresAt(expires)))) throw new Error('到期日期格式不对');
  const issued = String(data.issued || '');
  if (!DATE.test(issued)) throw new Error('签发日期无效');
  return { v: 1, id, customer, machine, features, expires, issued };
}
// 到期日当天（北京时间）还能用，过了 24 点失效。
const expiresAt = date => Date.parse(`${date}T23:59:59.999+08:00`);
const today = (now = Date.now()) => new Date(now + 8 * 3600e3).toISOString().slice(0, 10);
const newLicenseId = () => crypto.randomBytes(9).toString('base64url');

function signLicense(data, privateKey, known = null) {
  const payload = Buffer.from(JSON.stringify(cleanLicense(data, known)));
  return `${PREFIX}.${b64u(payload)}.${b64u(crypto.sign(null, payload, privateKeyOf(privateKey)))}`;
}
// publicKey 可以是一把或几把（授权助手的 + 云端兑换的），哪把签的都认。
function verifyLicense(code, publicKey) {
  const parts = String(code || '').replace(/\s+/g, '').split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) throw new Error('激活码格式不对，请整段复制');
  const payload = Buffer.from(parts[1], 'base64url');
  let valid = false;
  for (const key of Array.isArray(publicKey) ? publicKey : [publicKey]) {
    try { valid = crypto.verify(null, payload, publicKeyOf(key), Buffer.from(parts[2], 'base64url')); } catch {}
    if (valid) break;
  }
  if (!valid) throw new Error('激活码不对（可能复制少了或被改过）');
  let data; try { data = JSON.parse(payload.toString('utf8')); } catch { throw new Error('激活码内容无效'); }
  return cleanLicense(data);
}

// —— 收费清单 + 吊销名单 ——
// known：控制台用自己认识的功能（不认识的收费功能这一版本来就没有）；授权助手用线上的功能列表。
function cleanPolicy(policy, known = FEATURE_IDS) {
  if (!policy || policy.app !== 'xiaoluobo-license-policy') throw new Error('收费清单无效');
  const paid = Array.isArray(policy.paid) ? [...new Set(policy.paid.map(String))].filter(id => known.has(id)) : [];
  const revoked = Array.isArray(policy.revoked) ? [...new Set(policy.revoked.map(String))].filter(id => /^[A-Za-z0-9_-]{6,40}$/.test(id)) : [];
  const updated = Number(policy.updated);
  if (!Number.isFinite(updated) || updated < 0) throw new Error('收费清单时间无效');
  return { app: 'xiaoluobo-license-policy', paid, revoked, updated };
}
function signPolicy(policy, privateKey, known = FEATURE_IDS) {
  const payload = JSON.stringify(cleanPolicy(policy, known));
  return { payload, signature: crypto.sign(null, Buffer.from(payload), privateKeyOf(privateKey)).toString('base64') };
}
function verifyPolicy(document, publicKey, known = FEATURE_IDS) {
  if (!document || typeof document.payload !== 'string' || typeof document.signature !== 'string') throw new Error('收费清单格式无效');
  let valid = false;
  try { valid = crypto.verify(null, Buffer.from(document.payload), publicKeyOf(publicKey), Buffer.from(document.signature, 'base64')); } catch {}
  if (!valid) throw new Error('收费清单签名不对，已忽略');
  return cleanPolicy(JSON.parse(document.payload), known);
}
const EMPTY_POLICY = { app: 'xiaoluobo-license-policy', paid: [], revoked: [], updated: 0 };

// —— 能授权的功能列表（腾讯云上的 license-features.json，和收费清单一样用授权私钥签名）——
function cleanFeatureList(list) {
  if (!list || list.app !== 'xiaoluobo-license-features') throw new Error('功能列表无效');
  const seen = new Set(), features = [];
  for (const item of Array.isArray(list.features) ? list.features : []) {
    const id = String(item?.id || '');
    if (!FEATURE_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    features.push({ id, name: String(item.name || id).slice(0, 40), ...(item.hint ? { hint: String(item.hint).slice(0, 80) } : {}), group: String(item.group || '其他').slice(0, 20) });
  }
  const updated = Number(list.updated);
  if (!features.length || !Number.isFinite(updated) || updated < 0) throw new Error('功能列表无效');
  return { app: 'xiaoluobo-license-features', version: String(list.version || '').slice(0, 20), updated, features };
}
function signFeatureList(list, privateKey) {
  const payload = JSON.stringify(cleanFeatureList(list));
  return { payload, signature: crypto.sign(null, Buffer.from(payload), privateKeyOf(privateKey)).toString('base64') };
}
function verifyFeatureList(document, publicKey) {
  if (!document || typeof document.payload !== 'string' || typeof document.signature !== 'string') throw new Error('功能列表格式无效');
  let valid = false;
  try { valid = crypto.verify(null, Buffer.from(document.payload), publicKeyOf(publicKey), Buffer.from(document.signature, 'base64')); } catch {}
  if (!valid) throw new Error('功能列表签名不对，已忽略');
  return cleanFeatureList(JSON.parse(document.payload));
}
// 线上列表为主（新功能、改过的名字），自带的里有、线上没有的也留着。
function mergeFeatures(online, builtin = LICENSE_FEATURES) {
  const list = [...(online || [])], ids = new Set(list.map(f => f.id));
  for (const f of builtin) if (!ids.has(f.id)) list.push(f);
  return list;
}

// —— 控制台里的授权管理 ——
// 一台电脑可以有好几张激活码（客户不同时间买的不同功能）：每张各自计时，谁也不顶掉谁；
// 同一个功能有好几张时，有一张没到期就能用，按到期最晚的算（天数不相加）。
// store：{ load():Promise<{codes,code,seen,policy}|null>, save(data) }，桌面版存进系统加密的凭证文件。
// code 是最后激活的那张：v4.4.0 及以前只存这一张，留着它，老版本的授权能带过来，退回老版本也还认得。
class LicenseManager extends EventEmitter {
  // publicKey：授权助手那把（激活码 + 收费清单）；licenseKeys：另外认的激活码钥匙（云端兑换），收费清单只认 publicKey。
  constructor({ publicKey, licenseKeys = [], machine, store, defaultPolicy = null, fetchImpl = globalThis.fetch, baseUrl = UPDATE_BASE_URL, now = Date.now, refreshMs = 6 * 3600e3, tickMs = 60e3, log = () => {} }) {
    super();
    Object.assign(this, { publicKey: publicKeyOf(publicKey), machine, store, fetch: fetchImpl, baseUrl, clock: now, refreshMs, tickMs, log });
    this.licenseKeys = [this.publicKey, ...licenseKeys.filter(Boolean).map(publicKeyOf)];
    this.codes = []; this.parsed = new Map(); this.statuses = new Map(); this.seen = 0; this.policy = EMPTY_POLICY; this.policyDoc = null; this.policyError = ''; this.policyCheckedAt = 0;
    this.defaultPolicy = defaultPolicy; this.stamp = ''; this.timers = [];
  }
  async init() {
    const saved = await this.store.load().catch(error => { this.log('warn', 'license.load_failed', { error }); return null; });
    this.codes = [...new Set([...(Array.isArray(saved?.codes) ? saved.codes : []), saved?.code])].filter(code => typeof code === 'string' && code);
    this.seen = Number(saved?.seen) || 0;
    for (const doc of [saved?.policy, this.defaultPolicy]) {
      if (!doc) continue;
      try { const policy = verifyPolicy(doc, this.publicKey); if (policy.updated >= this.policy.updated) { this.policy = policy; this.policyDoc = doc; } } catch {}
    }
    this.touch();
    this.stamp = this.fingerprint(); this.remember();
    return this;
  }
  start() {
    const tick = setInterval(() => { this.touch(); this.check(); }, this.tickMs); tick.unref?.();
    const refresh = setInterval(() => this.refreshPolicy().catch(() => {}), this.refreshMs); refresh.unref?.();
    this.timers.push(tick, refresh);
    this.refreshPolicy().catch(() => {});
    return this;
  }
  close() { for (const timer of this.timers) clearInterval(timer); this.timers = []; return this.persist(); }
  // 系统时间往回拨不管用：一直按见过的最晚时间算。
  now() { return Math.max(this.clock(), this.seen); }
  touch(at = this.clock()) { if (at > this.seen) { const save = at - this.seen > 3600e3; this.seen = at; if (save) this.persist().catch(() => {}); } }
  persist() { return this.saving = Promise.resolve(this.saving).then(() => this.store.save({ codes: this.codes, code: this.codes.at(-1) || '', seen: this.seen, policy: this.policyDoc })); }
  // 验过签名的内容记下来，不用每次重新验。
  parse(code) {
    let result = this.parsed.get(code);
    if (!result) { try { result = { data: verifyLicense(code, this.licenseKeys) }; } catch (error) { result = { error: error.message }; } this.parsed.set(code, result); }
    return result;
  }
  daysLeft(expires) { return Math.max(0, Math.ceil((expiresAt(expires) - this.now()) / 864e5)); }
  infoOf(code) {
    const { data, error } = this.parse(code);
    if (!data) return { status: 'invalid', error };
    const info = { status: 'ok', id: data.id, customer: data.customer, features: data.features, expires: data.expires, issued: data.issued };
    if (data.machine !== this.machine) return { ...info, status: 'machine', error: '这个激活码是给别的电脑的' };
    if (this.policy.revoked.includes(data.id)) return { ...info, status: 'revoked', error: '这个授权已经停用' };
    if (data.expires && this.now() > expiresAt(data.expires)) return { ...info, status: 'expired', error: `授权已在 ${data.expires} 到期` };
    if (data.expires) info.days_left = this.daysLeft(data.expires);
    return info;
  }
  // 每一张的情况，先激活的在前。
  licenses() { return this.codes.map(code => this.infoOf(code)); }
  // 合起来看：有一张能用就是 ok；都不能用时给最后激活那张的原因。
  license() {
    const all = this.licenses(), ok = all.filter(l => l.status === 'ok');
    if (!all.length) return { status: 'none' };
    if (!ok.length) return all.at(-1);
    if (ok.length === 1) return ok[0];
    const last = ok.at(-1), expires = ok.some(l => !l.expires) ? null : ok.map(l => l.expires).sort().at(-1);
    const features = ok.some(l => l.features[0] === '*') ? ['*'] : [...new Set(ok.flatMap(l => l.features))];
    return { status: 'ok', id: last.id, customer: [...new Set(ok.map(l => l.customer).filter(Boolean))].join('、'), features, expires, issued: last.issued, ...(expires ? { days_left: this.daysLeft(expires) } : {}) };
  }
  // 带这个功能、还能用的那几张里到期最晚的一张（永久的最优先）。
  best(id, status = 'ok') {
    const late = l => l.expires || '9999';
    return this.codes.map(code => ({ code, ...this.infoOf(code) })).filter(l => l.status === status && (l.features[0] === '*' || l.features.includes(id)))
      .reduce((top, l) => !top || late(l) >= late(top) ? l : top, null);
  }
  codeFor(id) { return this.best(id)?.code || ''; }
  isPaid(id) { return this.policy.paid.includes(id) || ALWAYS_PAID.has(id); }
  allows(id) {
    const dot = id.indexOf('.');
    if (dot > 0 && !this.allows(id.slice(0, dot))) return false;
    return !this.isPaid(id) || !!this.best(id);
  }
  // 每个收费功能各自用到哪天：{ 功能: { expires, days_left, soon } }；没解锁但以前有过的是 { ended }。
  // 机器人的子功能还要看机器人总开关，按先到期的算。
  terms() {
    const terms = {};
    for (const { id } of LICENSE_FEATURES) {
      const needs = [id, ...(id.includes('.') ? [id.slice(0, id.indexOf('.'))] : [])].filter(need => this.isPaid(need));
      if (!needs.length) continue;
      const have = needs.map(need => this.best(need));
      if (have.every(Boolean)) {
        const first = have.reduce((a, b) => (b.expires || '9999') < (a.expires || '9999') ? b : a);
        if (!first.expires) { terms[id] = { expires: null }; continue; }
        // 快到期的提醒跟着买的长短走：月卡提前 7 天，7 天卡提前 3 天，3 天卡提前 1 天。
        const total = Math.round((expiresAt(first.expires) - expiresAt(first.issued)) / 864e5), days = this.daysLeft(first.expires);
        terms[id] = { expires: first.expires, days_left: days, soon: days <= Math.min(7, Math.ceil(total / 3)) };
      } else {
        const past = needs.filter((need, i) => !have[i]).map(need => this.best(need, 'expired')).filter(Boolean)[0];
        if (past) terms[id] = { ended: past.expires };
      }
    }
    return terms;
  }
  locked() { return LICENSE_FEATURES.map(f => f.id).filter(id => !this.allows(id)); }
  snapshot() {
    return { machine: this.machine, license: this.license(), licenses: this.licenses(), terms: this.terms(), paid: [...new Set([...this.policy.paid, ...ALWAYS_PAID])], locked: this.locked(), features: LICENSE_FEATURES, policy_updated: this.policy.updated || null, policy_checked_at: this.policyCheckedAt || null, policy_error: this.policyError };
  }
  fingerprint() { return JSON.stringify([this.licenses().map(l => [l.status, l.id, l.expires]), this.locked()]); }
  // 记住每张现在的状态，返回刚刚到期的那几张。
  remember() {
    const list = this.licenses(), ended = list.filter(l => l.status === 'expired' && this.statuses.get(l.id) === 'ok');
    this.statuses = new Map(list.map(l => [l.id, l.status]));
    return ended;
  }
  // 授权状态或锁着的功能变了才通知。
  check() {
    const stamp = this.fingerprint();
    if (stamp === this.stamp) return false;
    this.stamp = stamp; this.emit('change', { ...this.snapshot(), ended: this.remember() });
    return true;
  }
  async activate(code) {
    const text = String(code || '').replace(/\s+/g, '');
    const data = verifyLicense(text, this.licenseKeys);
    if (data.machine !== this.machine) throw new Error(`这个激活码是给 ${data.machine} 的，这台电脑的机器码是 ${this.machine}`);
    if (this.policy.revoked.includes(data.id)) throw new Error('这个激活码已经停用');
    if (data.expires && this.now() > expiresAt(data.expires)) throw new Error(`这个激活码已在 ${data.expires} 到期`);
    // 加进去，不顶掉别的；同一张重新填就换成新的。到期一个月以上的、坏掉的顺手清掉。
    const previous = this.codes;
    this.codes = [...previous.filter(old => {
      const info = this.infoOf(old);
      return info.id !== data.id && !['invalid', 'machine'].includes(info.status) && !(info.status === 'expired' && this.now() - expiresAt(info.expires) > 30 * 864e5);
    }), text];
    try { await this.persist(); } catch (error) { this.codes = previous; throw error; }
    this.check();
    return { ...this.snapshot(), activated: { features: data.features, expires: data.expires } };
  }
  // 填兑换码：先从腾讯云读兑换服务地址，把兑换码和本机机器码发过去，拿回激活码直接激活。
  async redeem(input) {
    const code = normalizeRedeemCode(input);
    let url;
    try {
      const response = await this.fetch(`${this.baseUrl}/${REDEEM_CONFIG_KEY}?t=${this.clock()}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (response.status === 404) throw new Error('兑换服务还没开通，请联系小萝卜');
      if (!response.ok) throw new Error(`读取兑换服务地址失败（${response.status}）`);
      url = cleanRedeemConfig(await response.json()).url;
    } catch (error) { throw new Error(/兑换服务/.test(error.message) ? error.message : `连不上兑换服务：${error.message}`); }
    let result;
    try {
      const response = await this.fetch(`${url}/redeem`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, machine: this.machine }), signal: AbortSignal.timeout(20000) });
      result = await response.json().catch(() => null);
      if (!result) throw new Error(`兑换服务返回 ${response.status}`);
    } catch (error) { throw new Error(`连不上兑换服务：${error.name === 'TimeoutError' ? '超时了' : error.message}，请稍后再试`); }
    if (!result.ok) throw new Error(result.error || '兑换失败');
    return this.activate(result.license);
  }
  // 删掉这台电脑上的全部授权。
  async remove() { this.codes = []; await this.persist(); this.check(); return this.snapshot(); }
  async refreshPolicy() {
    try {
      const response = await this.fetch(`${this.baseUrl}/${POLICY_KEY}?t=${this.clock()}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      const date = Date.parse(response.headers?.get?.('date') || '');
      if (Number.isFinite(date)) this.touch(date);
      if (response.status === 404) { this.policyError = ''; this.policyCheckedAt = this.clock(); return this.snapshot(); }
      if (!response.ok) throw new Error(`读取收费清单失败（${response.status}）`);
      const doc = await response.json();
      const policy = verifyPolicy(doc, this.publicKey);
      // 只接受不比现在旧的清单，防止有人拿旧清单（收费功能少的那份）顶替。
      if (policy.updated >= this.policy.updated) { this.policy = policy; this.policyDoc = doc; await this.persist(); }
      this.policyError = ''; this.policyCheckedAt = this.clock();
    } catch (error) {
      this.policyError = error.message; this.log('warn', 'license.policy_failed', { error });
    }
    this.check();
    return this.snapshot();
  }
}

// 打包时内置的收费清单（data/license-policy.json，可能没有）。
function readDefaultPolicy(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, POLICY_KEY), 'utf8')); } catch { return null; }
}

module.exports = { ALWAYS_PAID, SCAN_FEATURE, FLOAT_FEATURE, LICENSE_FEATURES, ROBOT_FEATURES, FEATURE_ID, FEATURES_KEY, cleanFeatureList, signFeatureList, verifyFeatureList, mergeFeatures, POLICY_KEY, EMPTY_POLICY, formatMachine, normalizeMachineCode, readMachineId, signLicense, verifyLicense, cleanLicense, signPolicy, verifyPolicy, cleanPolicy, expiresAt, today, newLicenseId, LicenseManager, readDefaultPolicy };
