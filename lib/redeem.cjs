// 兑换码：小萝卜在「授权助手」里批量生成兑换码，放到淘宝 / 闲鱼 / 发卡平台卖；客户在控制台填兑换码，
// 控制台把「兑换码 + 本机机器码」发给腾讯云云函数，云函数查这个码没被别的电脑用过，就绑定这台电脑、签好激活码返回。
//
// 兑换码 = 20 位（Crockford Base32，没有 I L O U，不会看错），显示成 XXXXX-XXXXX-XXXXX-XXXXX。
//   前 5 位是批次号，后 15 位随机（75 位，猜不到）。
// 腾讯云上只放每批的「兑换码指纹」（sha256），不放兑换码本身：redeem/batches/<批次号>.json。
// 用过的码记在 redeem/used/<批次号>/<指纹前 32 位>.json（哪台电脑、哪天用的、到期日）。
// 云函数签激活码用的是单独的「云端授权钥匙」，不是授权助手那把：万一云端泄露，只换这一把，手签的授权不受影响。
//
// 这个文件也会原样打进云函数，所以只能用 Node 自带的模块。
const crypto = require('node:crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BATCH_APP = 'xiaoluobo-redeem-batch';
const CONFIG_KEY = 'license-redeem.json';
const CODE = /^[0-9A-HJKMNP-TV-Z]{20}$/;
const BATCH_ID = /^[0-9A-HJKMNP-TV-Z]{5}$/;
const MACHINE = /^XLB-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
const FEATURE_ID = /^[a-z][a-z0-9_]{0,31}(\.[a-z][a-z0-9_]{0,31})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_COUNT = 1000;

const fail = (message, code = 'BAD_REQUEST') => Object.assign(new Error(message), { code });

// —— 兑换码 ——
function randomChars(n) {
  const bytes = crypto.randomBytes(n);
  let text = '';
  for (let i = 0; i < n; i++) text += ALPHABET[bytes[i] & 31];
  return text;
}
const newBatchId = () => randomChars(5);
const formatCode = code => code.match(/.{5}/g).join('-');
// 客户手打时常见的错：小写、空格、横线、把 0 打成 O、把 1 打成 I / L。
function normalizeCode(text) {
  const code = String(text || '').toUpperCase().replace(/[\s\-_—–]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!CODE.test(code)) throw fail('兑换码格式不对，应该是 20 位，像 AB12C-D34EF-5GH67-JK89M');
  return code;
}
function normalizeMachine(text) {
  const code = String(text || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!MACHINE.test(code)) throw fail('机器码格式不对，应该像 XLB-1A2B-3C4D-5E6F-7A8B');
  return code;
}
const hashCode = code => crypto.createHash('sha256').update(`xlb-redeem-v1:${code}`).digest('hex');
const batchKey = id => `redeem/batches/${id}.json`;
const usedKey = (id, hash) => `redeem/used/${id}/${hash.slice(0, 32)}.json`;
// 激活码编号由兑换码决定：同一台电脑重新兑换拿到的是同一个编号，小萝卜在收费清单里停用这个编号就行。
// 解绑后换的新电脑编号后面多一段（解绑时间），停用旧电脑那张不会连累新电脑。
const licenseIdOf = (hash, resetAt = 0) => `rd-${hash.slice(0, 20)}${resetAt ? `-${Number(resetAt).toString(36)}` : ''}`;

// —— 日期（北京时间）——
const today = (now = Date.now()) => new Date(now + 8 * 3600e3).toISOString().slice(0, 10);
const addDays = (date, days) => new Date(Date.parse(`${date}T12:00:00+08:00`) + days * 864e5 + 8 * 3600e3).toISOString().slice(0, 10);

// —— 批次 ——
// term：{ days } 从兑换那天起算几天；{ expires } 固定到某天；都不给就是永久。
function cleanTerm({ days = null, expires = null } = {}) {
  if (days != null && expires != null) throw fail('期限只能选一种');
  if (days != null) { const n = Number(days); if (!Number.isInteger(n) || n < 1 || n > 3650) throw fail('天数要在 1～3650 之间'); return { days: n, expires: null }; }
  if (expires != null) { const d = String(expires); if (!DATE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00+08:00`))) throw fail('到期日期格式不对'); return { days: null, expires: d }; }
  return { days: null, expires: null };
}
function cleanFeatures(list) {
  if (!Array.isArray(list) || !list.length) throw fail('至少要开一个功能');
  if (list.includes('*')) return ['*'];
  const features = [...new Set(list.map(String))];
  if (features.some(f => !FEATURE_ID.test(f))) throw fail('有不认识的功能');
  return features;
}
function cleanBatch(doc) {
  if (!doc || doc.app !== BATCH_APP) throw fail('批次文件无效', 'BAD_BATCH');
  const id = String(doc.id || '');
  if (!BATCH_ID.test(id)) throw fail('批次号无效', 'BAD_BATCH');
  const hashes = Array.isArray(doc.hashes) ? doc.hashes.map(String).filter(h => /^[0-9a-f]{64}$/.test(h)) : [];
  const resets = {};
  for (const [k, v] of Object.entries(doc.resets && typeof doc.resets === 'object' ? doc.resets : {})) if (/^[0-9a-f]{32}$/.test(k) && Number.isFinite(Number(v))) resets[k] = Number(v);
  return {
    app: BATCH_APP, v: 1, id,
    features: cleanFeatures(doc.features), ...cleanTerm({ days: doc.days ?? null, expires: doc.expires ?? null }),
    customer: String(doc.customer ?? '').trim().slice(0, 40), created: Number(doc.created) || 0,
    disabled: !!doc.disabled, resets, hashes,
  };
}
// 生成一批：返回要传上腾讯云的批次文件（只有指纹）和兑换码明文（只给小萝卜看、存在授权助手里）。
function makeBatch({ features, days = null, expires = null, count, customer = '', now = Date.now() }) {
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) throw fail(`一次生成 1～${MAX_COUNT} 个`);
  const term = cleanTerm({ days, expires });
  if (term.expires && term.expires < today(now)) throw fail('到期日期不能早于今天');
  const id = newBatchId(), codes = new Set();
  while (codes.size < n) codes.add(id + randomChars(15));
  const list = [...codes];
  const batch = cleanBatch({ app: BATCH_APP, id, features, ...term, customer, created: now, disabled: false, resets: {}, hashes: list.map(hashCode) });
  return { batch, codes: list.map(formatCode) };
}

// —— 签激活码（和 lib/license.cjs 的 signLicense 出来的一模一样，控制台照常验）——
function signLicense(data, privateKey) {
  const key = typeof privateKey === 'string' ? crypto.createPrivateKey(privateKey) : privateKey;
  const payload = Buffer.from(JSON.stringify({ v: 1, id: data.id, customer: data.customer, machine: data.machine, features: data.features, expires: data.expires, issued: data.issued }));
  return `XLB1.${payload.toString('base64url')}.${crypto.sign(null, payload, key).toString('base64url')}`;
}

// —— 兑换 ——
// store：{ getBatch(id), getUsed(key), putUsed(key, record, { exclusive }) }，云函数里是腾讯云 COS，测试里是内存。
// exclusive 时如果已经有人写过要抛 code === 'EXISTS'（两台电脑同时兑同一个码，只有一台成功）。
async function lookup(store, code) {
  const id = code.slice(0, 5), hash = hashCode(code);
  const raw = await store.getBatch(id);
  if (!raw) throw fail('兑换码不对，请检查有没有抄错', 'NOT_FOUND');
  const batch = cleanBatch(raw);
  if (!batch.hashes.includes(hash)) throw fail('兑换码不对，请检查有没有抄错', 'NOT_FOUND');
  const key = usedKey(id, hash), resetAt = batch.resets[hash.slice(0, 32)] || 0;
  let used = await store.getUsed(key);
  // 小萝卜「解绑」过：解绑之前的那次兑换不算了。
  if (used && Number(used.at) <= resetAt) used = null;
  return { batch, hash, key, used, resetAt };
}
const tail = machine => machine.slice(-4);
async function redeem({ code: input, machine: inputMachine, store, privateKey, now = Date.now() }) {
  const code = normalizeCode(input), machine = normalizeMachine(inputMachine);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { batch, hash, key, used, resetAt } = await lookup(store, code);
    if (batch.disabled) throw fail('这批兑换码已经停用，请联系小萝卜', 'DISABLED');
    const base = { id: licenseIdOf(hash, resetAt), customer: batch.customer, machine, features: batch.features };
    if (used) {
      // 同一台电脑重新兑换（重装了控制台、激活码丢了）：给回原来那张。
      if (used.machine !== machine) throw fail(`这个兑换码已经在另一台电脑（机器码尾号 ${tail(used.machine)}）上用过了。换电脑请联系小萝卜解绑`, 'USED');
      const data = { ...base, id: used.license || base.id, issued: used.issued, expires: used.expires ?? null };
      return { license: signLicense(data, privateKey), ...data, again: true };
    }
    const issued = today(now);
    if (batch.expires && batch.expires < issued) throw fail(`这批兑换码在 ${batch.expires} 就到期了，请联系小萝卜`, 'EXPIRED');
    const expires = batch.expires || (batch.days ? addDays(issued, batch.days) : null);
    const record = { machine, license: base.id, issued, expires, at: Math.max(now, resetAt + 1) };
    try { await store.putUsed(key, record, { exclusive: !resetAt }); }
    catch (error) { if (error.code === 'EXISTS' && attempt === 0) continue; throw error; }
    const data = { ...base, issued, expires };
    return { license: signLicense(data, privateKey), ...data, again: false };
  }
  throw fail('兑换的人太多了，请再试一次', 'BUSY');
}
// 查一个码的情况（授权助手「查兑换码」用；拿着码的人才查得到）。
async function inspect({ code: input, store }) {
  const code = normalizeCode(input);
  const { batch, used } = await lookup(store, code);
  return { code: formatCode(code), batch: batch.id, features: batch.features, days: batch.days, expires: batch.expires, customer: batch.customer, disabled: batch.disabled,
    used: used ? { machine: used.machine, license: used.license || null, issued: used.issued, expires: used.expires ?? null, at: used.at } : null };
}

// —— 云函数地址（腾讯云上的 license-redeem.json，控制台从这里找兑换服务）——
function cleanConfig(doc) {
  const url = String(doc?.url || '').trim().replace(/\/+$/, '');
  if (doc?.app !== 'xiaoluobo-redeem' || !/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(url)) throw fail('兑换服务地址无效');
  return { app: 'xiaoluobo-redeem', url, updated: Number(doc.updated) || 0 };
}

module.exports = { ALPHABET, BATCH_APP, CONFIG_KEY, MAX_COUNT, newBatchId, formatCode, normalizeCode, normalizeMachine, hashCode, batchKey, usedKey, licenseIdOf, today, addDays, cleanTerm, cleanFeatures, cleanBatch, makeBatch, signLicense, redeem, inspect, cleanConfig };
