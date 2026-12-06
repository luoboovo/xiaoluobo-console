// 授权助手安卓版的核心：手机上没有 Node，这里用浏览器自带的能力重写 lib/license.cjs 和 lib/cos.cjs 里签名要用的部分。
// Ed25519 签名是确定的：同一把私钥、同样的内容，签出来和电脑版逐字节一样（test/license-android.test.cjs 核对）。
// 网页（WebView）和 Node 测试都能用：XLBCore({ features, publicKey })。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.XLBCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const subtle = () => globalThis.crypto.subtle;
  const enc = text => new TextEncoder().encode(String(text));
  const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };
  const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  const fromHex = text => new Uint8Array(text.match(/../g).map(h => parseInt(h, 16)));

  // —— base64 ——
  function b64(bytes) { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); }
  function unb64(text) { const s = atob(String(text).replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')); return Uint8Array.from(s, c => c.charCodeAt(0)); }
  const b64u = bytes => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  // —— 哈希 ——
  const digest = async (name, bytes) => new Uint8Array(await subtle().digest(name, bytes));
  const sha512 = bytes => digest('SHA-512', bytes);
  async function hmacSha1Hex(key, text) {
    const k = await subtle().importKey('raw', enc(key), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    return hex(new Uint8Array(await subtle().sign('HMAC', k, enc(text))));
  }

  // —— Ed25519（RFC 8032）——
  const P = 2n ** 255n - 19n, L = 2n ** 252n + 27742317777372353535851937790883648493n;
  const mod = (a, m = P) => { const r = a % m; return r >= 0n ? r : r + m; };
  function pow(b, e, m = P) { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; }
  const inv = a => pow(a, P - 2n);
  const D = mod(-121665n * inv(121666n)), D2 = mod(2n * D), SQRT_M1 = pow(2n, (P - 1n) / 4n);
  const GX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
  const GY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n;
  const BASE = [GX, GY, 1n, mod(GX * GY)], ZERO = [0n, 1n, 1n, 0n];
  function add([X1, Y1, Z1, T1], [X2, Y2, Z2, T2]) {
    const A = mod((Y1 - X1) * (Y2 - X2)), B = mod((Y1 + X1) * (Y2 + X2)), C = mod(T1 * D2 * T2), DD = mod(Z1 * 2n * Z2);
    const E = B - A, F = DD - C, G = DD + C, H = B + A;
    return [mod(E * F), mod(G * H), mod(F * G), mod(E * H)];
  }
  function mul(point, n) { let r = ZERO, q = point; while (n > 0n) { if (n & 1n) r = add(r, q); q = add(q, q); n >>= 1n; } return r; }
  const le = bytes => { let n = 0n; for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]); return n; };
  const le32 = n => { const out = new Uint8Array(32); for (let i = 0; i < 32; i++) { out[i] = Number(n & 255n); n >>= 8n; } return out; };
  function encodePoint([X, Y, Z]) { const zi = inv(Z), x = mod(X * zi), y = mod(Y * zi), out = le32(y); if (x & 1n) out[31] |= 0x80; return out; }
  function decodePoint(bytes) {
    if (bytes.length !== 32) throw new Error('bad point');
    const copy = Uint8Array.from(bytes), sign = (copy[31] & 0x80) !== 0; copy[31] &= 0x7f;
    const y = le(copy); if (y >= P) throw new Error('bad point');
    const u = mod(y * y - 1n), v = mod(D * y * y + 1n);
    let x = mod(u * pow(v, 3n) * pow(u * pow(v, 7n), (P - 5n) / 8n));
    const vx2 = mod(v * x * x);
    if (vx2 === mod(-u)) x = mod(x * SQRT_M1); else if (vx2 !== u) throw new Error('bad point');
    if (x === 0n && sign) throw new Error('bad point');
    if ((x & 1n) !== (sign ? 1n : 0n)) x = P - x;
    return [x, y, 1n, mod(x * y)];
  }
  async function expand(seed) {
    const h = await sha512(seed), a = Uint8Array.from(h.subarray(0, 32));
    a[0] &= 248; a[31] &= 127; a[31] |= 64;
    const scalar = le(a);
    return { scalar, prefix: h.subarray(32), publicKey: encodePoint(mul(BASE, scalar)) };
  }
  const hashScalar = async (...parts) => mod(le(await sha512(concat(...parts))), L);
  async function sign(seed, message) {
    const { scalar, prefix, publicKey } = await expand(seed);
    const r = await hashScalar(prefix, message), R = encodePoint(mul(BASE, r));
    const k = await hashScalar(R, publicKey, message);
    return concat(R, le32(mod(r + k * scalar, L)));
  }
  async function verify(publicKey, message, signature) {
    try {
      if (signature.length !== 64) return false;
      const A = decodePoint(publicKey), R = decodePoint(signature.subarray(0, 32)), S = le(signature.subarray(32));
      if (S >= L) return false;
      const k = await hashScalar(signature.subarray(0, 32), publicKey, message);
      return hex(encodePoint(mul(BASE, S))) === hex(encodePoint(add(R, mul(A, k))));
    } catch { return false; }
  }

  // —— 钥匙格式：私钥 PEM（PKCS#8）、公钥 base64（SPKI DER）——
  const PKCS8_PREFIX = '302e020100300506032b657004220420', SPKI_PREFIX = '302a300506032b6570032100';
  function seedFromPem(pem) {
    const body = String(pem || '').match(/-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/);
    if (!body) throw new Error('这个文件不是私钥');
    const der = unb64(body[1]);
    if (der.length !== 48 || hex(der.subarray(0, 16)) !== PKCS8_PREFIX) throw new Error('这个文件不是 Ed25519 私钥');
    return der.subarray(16);
  }
  function rawFromSpki(base64) {
    const der = unb64(base64);
    if (der.length !== 44 || hex(der.subarray(0, 12)) !== SPKI_PREFIX) throw new Error('公钥格式不对');
    return der.subarray(12);
  }
  const spkiFromRaw = raw => b64(concat(fromHex(SPKI_PREFIX), raw));
  const fingerprint = async publicKeyBase64 => hex(await digest('SHA-256', enc(publicKeyBase64))).slice(0, 12).toUpperCase().match(/.{4}/g).join('-');

  // —— 兑换码（和 lib/redeem.cjs 一样，test/license-android.test.cjs 核对）——
  const redeem = (() => {
    const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ', BATCH_APP = 'xiaoluobo-redeem-batch', CONFIG_KEY = 'license-redeem.json';
    const CODE = /^[0-9A-HJKMNP-TV-Z]{20}$/, BATCH_ID = /^[0-9A-HJKMNP-TV-Z]{5}$/, FEATURE_ID = /^[a-z][a-z0-9_]{0,31}(\.[a-z][a-z0-9_]{0,31})?$/, DATE = /^\d{4}-\d{2}-\d{2}$/, MAX_COUNT = 1000;
    const randomChars = n => { const bytes = globalThis.crypto.getRandomValues(new Uint8Array(n)); let text = ''; for (let i = 0; i < n; i++) text += ALPHABET[bytes[i] & 31]; return text; };
    const formatCode = code => code.match(/.{5}/g).join('-');
    function normalizeCode(text) {
      const code = String(text || '').toUpperCase().replace(/[\s\-_—–]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
      if (!CODE.test(code)) throw new Error('兑换码格式不对，应该是 20 位，像 AB12C-D34EF-5GH67-JK89M');
      return code;
    }
    const hashCode = async code => hex(await digest('SHA-256', enc(`xlb-redeem-v1:${code}`)));
    const batchKey = id => `redeem/batches/${id}.json`;
    const today = (now = Date.now()) => new Date(now + 8 * 3600e3).toISOString().slice(0, 10);
    function cleanTerm({ days = null, expires = null } = {}) {
      if (days != null && expires != null) throw new Error('期限只能选一种');
      if (days != null) { const n = Number(days); if (!Number.isInteger(n) || n < 1 || n > 3650) throw new Error('天数要在 1～3650 之间'); return { days: n, expires: null }; }
      if (expires != null) { const d = String(expires); if (!DATE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00+08:00`))) throw new Error('到期日期格式不对'); return { days: null, expires: d }; }
      return { days: null, expires: null };
    }
    function cleanFeatures(list) {
      if (!Array.isArray(list) || !list.length) throw new Error('至少要开一个功能');
      if (list.includes('*')) return ['*'];
      const out = [...new Set(list.map(String))];
      if (out.some(f => !FEATURE_ID.test(f))) throw new Error('有不认识的功能');
      return out;
    }
    function cleanBatch(doc) {
      if (!doc || doc.app !== BATCH_APP) throw new Error('批次文件无效');
      const id = String(doc.id || '');
      if (!BATCH_ID.test(id)) throw new Error('批次号无效');
      const hashes = Array.isArray(doc.hashes) ? doc.hashes.map(String).filter(h => /^[0-9a-f]{64}$/.test(h)) : [];
      const resets = {};
      for (const [k, v] of Object.entries(doc.resets && typeof doc.resets === 'object' ? doc.resets : {})) if (/^[0-9a-f]{32}$/.test(k) && Number.isFinite(Number(v))) resets[k] = Number(v);
      return { app: BATCH_APP, v: 1, id, features: cleanFeatures(doc.features), ...cleanTerm({ days: doc.days ?? null, expires: doc.expires ?? null }),
        customer: String(doc.customer ?? '').trim().slice(0, 40), created: Number(doc.created) || 0, disabled: !!doc.disabled, resets, hashes };
    }
    async function makeBatch({ features, days = null, expires = null, count, customer = '', now = Date.now() }) {
      const n = Number(count);
      if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) throw new Error(`一次生成 1～${MAX_COUNT} 个`);
      const term = cleanTerm({ days, expires });
      if (term.expires && term.expires < today(now)) throw new Error('到期日期不能早于今天');
      const id = randomChars(5), codes = new Set();
      while (codes.size < n) codes.add(id + randomChars(15));
      const list = [...codes], hashes = [];
      for (const code of list) hashes.push(await hashCode(code));
      return { batch: cleanBatch({ app: BATCH_APP, id, features, ...term, customer, created: now, disabled: false, resets: {}, hashes }), codes: list.map(formatCode) };
    }
    function cleanConfig(doc) {
      const url = String(doc?.url || '').trim().replace(/\/+$/, '');
      if (doc?.app !== 'xiaoluobo-redeem' || !/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(url)) throw new Error('兑换服务地址无效');
      return { app: 'xiaoluobo-redeem', url, updated: Number(doc.updated) || 0 };
    }
    return { CONFIG_KEY, formatCode, normalizeCode, hashCode, batchKey, cleanFeatures, cleanBatch, makeBatch, cleanConfig };
  })();

  return function XLBCore({ features, publicKey }) {
    const FEATURE_IDS = new Set(features.map(f => f.id)), PUBLIC = rawFromSpki(publicKey);
    const FEATURE_ID = /^[a-z][a-z0-9_]{0,31}(\.[a-z][a-z0-9_]{0,31})?$/;
    const DATE = /^\d{4}-\d{2}-\d{2}$/, MACHINE = /^XLB-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/, ID = /^[A-Za-z0-9_-]{6,40}$/;
    const expiresAt = date => Date.parse(`${date}T23:59:59.999+08:00`);
    const today = (now = Date.now()) => new Date(now + 8 * 3600e3).toISOString().slice(0, 10);
    const newLicenseId = () => b64u(globalThis.crypto.getRandomValues(new Uint8Array(9)));
    function normalizeMachineCode(text) {
      const code = String(text || '').trim().toUpperCase().replace(/\s+/g, '');
      if (!MACHINE.test(code)) throw new Error('机器码格式不对，应该像 XLB-1A2B-3C4D-5E6F-7A8B');
      return code;
    }
    // 和 lib/license.cjs 的 cleanLicense / cleanPolicy 一模一样（字段顺序也一样，签出来才能逐字节相同）。
    // known：签发时传能授权的功能（Set）；不传只看编号的样子（和 lib/license.cjs 一样）。
    function cleanLicense(data, known = null) {
      if (!data || typeof data !== 'object') throw new Error('授权内容无效');
      const id = String(data.id || ''), customer = String(data.customer ?? '').trim().slice(0, 40);
      if (!ID.test(id)) throw new Error('授权编号无效');
      const machine = normalizeMachineCode(data.machine);
      if (!Array.isArray(data.features) || !data.features.length) throw new Error('至少要开一个功能');
      const list = data.features.includes('*') ? ['*'] : [...new Set(data.features.map(String))];
      if (list[0] !== '*' && list.some(f => known ? !known.has(f) : !FEATURE_ID.test(f))) throw new Error('授权里有不认识的功能');
      const expires = data.expires == null ? null : String(data.expires);
      if (expires !== null && (!DATE.test(expires) || Number.isNaN(expiresAt(expires)))) throw new Error('到期日期格式不对');
      const issued = String(data.issued || '');
      if (!DATE.test(issued)) throw new Error('签发日期无效');
      return { v: 1, id, customer, machine, features: list, expires, issued };
    }
    function cleanPolicy(policy, known = FEATURE_IDS) {
      if (!policy || policy.app !== 'xiaoluobo-license-policy') throw new Error('收费清单无效');
      const paid = Array.isArray(policy.paid) ? [...new Set(policy.paid.map(String))].filter(id => known.has(id)) : [];
      const revoked = Array.isArray(policy.revoked) ? [...new Set(policy.revoked.map(String))].filter(id => ID.test(id)) : [];
      const updated = Number(policy.updated);
      if (!Number.isFinite(updated) || updated < 0) throw new Error('收费清单时间无效');
      return { app: 'xiaoluobo-license-policy', paid, revoked, updated };
    }
    async function signLicense(data, seed, known = null) {
      const payload = enc(JSON.stringify(cleanLicense(data, known)));
      return `XLB1.${b64u(payload)}.${b64u(await sign(seed, payload))}`;
    }
    async function verifyLicense(code) {
      const parts = String(code || '').replace(/\s+/g, '').split('.');
      if (parts.length !== 3 || parts[0] !== 'XLB1') throw new Error('激活码格式不对，请整段复制');
      let payload, signature;
      try { payload = unb64(parts[1]); signature = unb64(parts[2]); } catch { throw new Error('激活码不对（可能复制少了或被改过）'); }
      if (!await verify(PUBLIC, payload, signature)) throw new Error('激活码不对（可能复制少了或被改过）');
      let data; try { data = JSON.parse(new TextDecoder().decode(payload)); } catch { throw new Error('激活码内容无效'); }
      return cleanLicense(data);
    }
    async function signPolicy(policy, seed, known = FEATURE_IDS) {
      const payload = JSON.stringify(cleanPolicy(policy, known));
      return { payload, signature: b64(await sign(seed, enc(payload))) };
    }
    async function verifyPolicy(document, known = FEATURE_IDS) {
      if (!document || typeof document.payload !== 'string' || typeof document.signature !== 'string') throw new Error('收费清单格式无效');
      let signature; try { signature = unb64(document.signature); } catch { signature = new Uint8Array(0); }
      if (!await verify(PUBLIC, enc(document.payload), signature)) throw new Error('收费清单签名不对，已忽略');
      return cleanPolicy(JSON.parse(document.payload), known);
    }
    // 能授权的功能列表（腾讯云上的 license-features.json）：和 lib/license.cjs 的 cleanFeatureList / verifyFeatureList / mergeFeatures 一样。
    function cleanFeatureList(list) {
      if (!list || list.app !== 'xiaoluobo-license-features') throw new Error('功能列表无效');
      const seen = new Set(), out = [];
      for (const item of Array.isArray(list.features) ? list.features : []) {
        const id = String(item?.id || '');
        if (!FEATURE_ID.test(id) || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, name: String(item.name || id).slice(0, 40), ...(item.hint ? { hint: String(item.hint).slice(0, 80) } : {}), group: String(item.group || '其他').slice(0, 20) });
      }
      const updated = Number(list.updated);
      if (!out.length || !Number.isFinite(updated) || updated < 0) throw new Error('功能列表无效');
      return { app: 'xiaoluobo-license-features', version: String(list.version || '').slice(0, 20), updated, features: out };
    }
    async function verifyFeatureList(document) {
      if (!document || typeof document.payload !== 'string' || typeof document.signature !== 'string') throw new Error('功能列表格式无效');
      let signature; try { signature = unb64(document.signature); } catch { signature = new Uint8Array(0); }
      if (!await verify(PUBLIC, enc(document.payload), signature)) throw new Error('功能列表签名不对，已忽略');
      return cleanFeatureList(JSON.parse(document.payload));
    }
    function mergeFeatures(online, builtin = features) {
      const list = [...(online || [])], ids = new Set(list.map(f => f.id));
      for (const f of builtin) if (!ids.has(f.id)) list.push(f);
      return list;
    }
    // 导入的私钥：算出它的公钥，和控制台里的公钥比对。
    async function keyInfo(pem) {
      const seed = seedFromPem(pem), raw = (await expand(seed)).publicKey, pub = spkiFromRaw(raw);
      return { seed, publicKey: pub, fingerprint: await fingerprint(pub), match: pub === publicKey };
    }
    return { cleanLicense, cleanPolicy, cleanFeatureList, verifyFeatureList, mergeFeatures, signLicense, verifyLicense, signPolicy, verifyPolicy, keyInfo, normalizeMachineCode, expiresAt, today, newLicenseId,
      expectedFingerprint: () => fingerprint(publicKey), cosAuthorization, redeem };
  };

  // —— 腾讯云 COS 请求签名（和 lib/cos.cjs 的 cosAuthorization 一样）——
  async function cosAuthorization({ secretId, secretKey, method, pathname, headers = {}, params = {}, now = Math.floor(Date.now() / 1000), expires = 3600 }) {
    const cosEncode = text => encodeURIComponent(text).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const list = object => Object.entries(object).map(([k, v]) => [cosEncode(k.toLowerCase()), cosEncode(String(v))]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    const h = list(headers), p = list(params);
    const httpString = `${method.toLowerCase()}\n${pathname}\n${p.map(([k, v]) => `${k}=${v}`).join('&')}\n${h.map(([k, v]) => `${k}=${v}`).join('&')}\n`;
    const keyTime = `${now - 60};${now + expires}`;
    const stringToSign = `sha1\n${keyTime}\n${hex(await digest('SHA-1', enc(httpString)))}\n`;
    const signature = await hmacSha1Hex(await hmacSha1Hex(secretKey, keyTime), stringToSign);
    return `q-sign-algorithm=sha1&q-ak=${secretId}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=${h.map(x => x[0]).join(';')}&q-url-param-list=${p.map(x => x[0]).join(';')}&q-signature=${signature}`;
  }
});
