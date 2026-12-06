// 授权助手「电脑版 ⇄ 手机版」同步：客户列表、兑换码批次、收费清单草稿、兑换服务地址。
// 两边都把自己的数据和腾讯云上的那份合并，再把合并结果传回去：谁先谁后都不会丢东西。
// 腾讯云上的是加密的（AES-256-GCM，钥匙由授权私钥推出来）：存储桶能公开读，但没有私钥的人只看到乱码。
// 电脑版（Node / Electron）和手机版（WebView）共用这个文件，所以只用浏览器也有的 Web Crypto。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.XLBSync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const APP = 'xiaoluobo-license-sync';
  const SYNC_KEY = 'license-sync/data.json';
  const subtle = () => globalThis.crypto.subtle;
  const enc = text => new TextEncoder().encode(String(text));
  function b64(bytes) { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); }
  function unb64(text) { const s = atob(String(text)); return Uint8Array.from(s, c => c.charCodeAt(0)); }

  // —— 加密 ——
  async function cryptoKey(seed) {
    const base = await subtle().importKey('raw', Uint8Array.from(seed), 'HKDF', false, ['deriveKey']);
    return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc('xiaoluobo-license-sync-v1'), info: new Uint8Array(0) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(data, seed) {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: enc(APP) }, await cryptoKey(seed), enc(JSON.stringify(data))));
    return { app: APP, v: 1, iv: b64(iv), data: b64(cipher) };
  }
  async function open(doc, seed) {
    if (!doc || doc.app !== APP || doc.v !== 1) throw new Error('腾讯云上的同步数据格式不对');
    let plain;
    try { plain = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(doc.iv), additionalData: enc(APP) }, await cryptoKey(seed), unb64(doc.data)); }
    catch { throw new Error('腾讯云上的同步数据解不开（两边导入的私钥不一样？）'); }
    return clean(JSON.parse(new TextDecoder().decode(plain)));
  }

  // —— 合并 ——
  // 每条授权 / 每批兑换码看 changed（改过的时间，没改过就是 created），新的赢。
  // 删掉的授权记在 deleted（编号 → 删的时间），比它旧的那条在哪边都不要了。
  const empty = () => ({ v: 1, records: [], batches: [], redeemRevoked: [], deleted: {}, draft: null, redeem: null });
  const at = item => Number(item?.changed ?? item?.created) || 0;
  const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
  function clean(data) {
    const out = empty();
    if (!isObject(data)) return out;
    out.records = Array.isArray(data.records) ? data.records.filter(r => isObject(r) && typeof r.id === 'string' && typeof r.code === 'string') : [];
    out.batches = Array.isArray(data.batches) ? data.batches.filter(b => isObject(b) && typeof b.id === 'string' && Array.isArray(b.hashes)) : [];
    out.redeemRevoked = Array.isArray(data.redeemRevoked) ? data.redeemRevoked.filter(id => typeof id === 'string') : [];
    if (isObject(data.deleted)) for (const [id, time] of Object.entries(data.deleted)) if (Number.isFinite(Number(time))) out.deleted[id] = Number(time);
    out.draft = isObject(data.draft) && Array.isArray(data.draft.paid) ? { paid: data.draft.paid.map(String), updated: Number(data.draft.updated) || 0 } : null;
    out.redeem = isObject(data.redeem) && typeof data.redeem.url === 'string' ? data.redeem : null;
    return out;
  }
  function newest(lists, pick = (a, b) => (at(b) > at(a) ? b : a)) {
    const map = new Map();
    for (const list of lists) for (const item of list) map.set(item.id, map.has(item.id) ? pick(map.get(item.id), item) : item);
    return [...map.values()];
  }
  const byCreated = (a, b) => (Number(b.created) || 0) - (Number(a.created) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  function merge(a, b) {
    const x = clean(a), y = clean(b), out = empty();
    for (const side of [x, y]) for (const [id, time] of Object.entries(side.deleted)) out.deleted[id] = Math.max(out.deleted[id] || 0, time);
    out.records = newest([x.records, y.records]).filter(r => !(out.deleted[r.id] >= at(r))).sort(byCreated);
    // 兑换码批次：解绑记录两边都留（同一个码取最晚的解绑时间）。
    out.batches = newest([x.batches, y.batches], (old, next) => {
      const win = at(next) > at(old) ? next : old, resets = { ...(old.resets || {}) };
      for (const [k, v] of Object.entries(next.resets || {})) resets[k] = Math.max(resets[k] || 0, Number(v) || 0);
      return { ...win, resets, codes: (win.codes?.length ? win.codes : old.codes?.length ? old.codes : next.codes) || [] };
    }).sort(byCreated);
    out.redeemRevoked = [...new Set([...x.redeemRevoked, ...y.redeemRevoked])].sort();
    out.draft = [x.draft, y.draft].filter(Boolean).sort((p, q) => q.updated - p.updated)[0] || null;
    out.redeem = [x.redeem, y.redeem].filter(Boolean).sort((p, q) => (Number(q.updated) || 0) - (Number(p.updated) || 0))[0] || null;
    return out;
  }
  const same = (a, b) => JSON.stringify(clean(a)) === JSON.stringify(clean(b));

  // —— 同步一次 ——
  // readLocal / writeLocal 是同步的（中间不 await），合并时不会把刚改的东西冲掉。
  // fetchRemote 返回腾讯云上的文件（没有就 null）；putRemote 上传。
  async function syncOnce({ seed, readLocal, writeLocal, fetchRemote, putRemote }) {
    const doc = await fetchRemote();
    const remote = doc ? await open(doc, seed) : null;
    const local = readLocal(), merged = merge(local, remote || empty());
    const pulled = !same(local, merged);
    if (pulled) writeLocal(merged);
    const pushed = !remote || !same(remote, merged);
    if (pushed) await putRemote(JSON.stringify(await seal(merged, seed)));
    return { pulled, pushed, records: merged.records.length, batches: merged.batches.length, at: Date.now() };
  }

  return { APP, SYNC_KEY, seal, open, merge, clean, empty, same, syncOnce };
});
