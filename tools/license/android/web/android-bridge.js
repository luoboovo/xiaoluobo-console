// 安卓版的 window.licenseTool：和电脑版 tools/license/main.cjs 做同样的事，界面（app.js）一行不改。
// 加密保存、联网、选文件、剪贴板交给安卓那边（MainActivity.java 里的 XLBNative）。
(() => {
  const native = window.XLBNative, config = window.XLB_CONFIG;
  const core = window.XLBCore({ features: config.features, publicKey: config.publicKey });

  // —— 和安卓那边通话 ——
  const sync = (method, ...args) => { const r = JSON.parse(native[method](...args.map(a => a == null ? '' : String(a)))); if (!r.ok) throw new Error(r.error); return r.value; };
  const pending = new Map(); let seq = 0;
  window.__xlbDone = (id, ok, payload) => { const p = pending.get(id); if (!p) return; pending.delete(id); ok ? p.resolve(payload === '' ? null : JSON.parse(payload)) : p.reject(new Error(payload)); };
  const call = (method, args = {}) => new Promise((resolve, reject) => { const id = String(++seq); pending.set(id, { resolve, reject }); native.start(id, method, JSON.stringify(args)); });

  // —— 存储 ——
  const readJson = (name, fallback) => { try { const text = sync('read', name); return text ? JSON.parse(text) : fallback; } catch { return fallback; } };
  const writeJson = (name, data) => sync('write', name, JSON.stringify(data, null, 2));
  const records = () => readJson('licenses.json', { version: 1, list: [] }).list;
  const saveRecords = list => writeJson('licenses.json', { version: 1, list });
  const draft = () => readJson('policy-draft.json', null);
  const secret = name => { try { return sync('secretRead', name) || null; } catch { return null; } };
  const credentials = () => { try { return JSON.parse(secret('cos-key')); } catch { return null; } };
  async function seed() {
    const pem = secret('license-key');
    if (!pem) throw new Error('请先导入授权私钥');
    return (await core.keyInfo(pem)).seed;
  }

  // —— 腾讯云 ——
  const HOST = new URL(config.baseUrl).host;
  const cosError = (status, text) => {
    const code = (/<Code>(.*?)<\/Code>/.exec(text) || [])[1] || '', message = (/<Message>(.*?)<\/Message>/.exec(text) || [])[1] || String(text).slice(0, 200);
    if (status === 403 && /SignatureDoesNotMatch|InvalidAccessKeyId/.test(code)) return new Error('上传密钥不对（SecretId 或 SecretKey 填错了）');
    if (status === 403) return new Error('上传密钥没有这个存储桶的上传权限');
    return new Error(`腾讯云返回 ${status}${code ? ` ${code}` : ''}：${message}`);
  };
  async function cosRequest(cos, method, key, body = null) {
    const pathname = '/' + key, bytes = body == null ? 0 : new TextEncoder().encode(body).length;
    const signed = { host: HOST, ...(method === 'PUT' ? { 'content-length': String(bytes), 'content-type': 'application/json' } : {}) };
    const headers = { ...signed, ...(method === 'PUT' ? { 'cache-control': 'no-cache, max-age=0' } : {}) };
    headers.authorization = await core.cosAuthorization({ ...cos, method, pathname, headers: signed });
    return call('http', { method, url: `https://${HOST}${pathname}`, headers, body });
  }
  // —— 能授权的功能列表：腾讯云上的为主，读不到用上次读到的，再没有用安装包自带的（和电脑版一样）——
  let featureList, featureSource = 'builtin', featureError = '';
  function cachedList() {
    if (featureList === undefined) { try { featureList = core.cleanFeatureList(readJson('features-cache.json', null)); featureSource = 'cache'; } catch { featureList = null; } }
    return featureList;
  }
  const features = () => core.mergeFeatures(cachedList()?.features);
  const known = () => new Set(features().map(f => f.id));
  const featuresInfo = () => ({ source: featureSource, version: cachedList()?.version || '', updated: cachedList()?.updated || 0, error: featureError });
  async function refreshFeatures() {
    cachedList();
    try {
      const response = await call('http', { method: 'GET', url: `${config.baseUrl}/${config.featuresKey}?t=${Date.now()}` });
      if (response.status === 404) throw new Error('线上还没有功能列表');
      if (response.status < 200 || response.status >= 300) throw new Error(`读取线上功能列表失败（${response.status}）`);
      let doc; try { doc = JSON.parse(response.text); } catch { throw new Error('线上功能列表内容坏了'); }
      const list = await core.verifyFeatureList(doc);
      if (!featureList || list.updated >= featureList.updated) { featureList = list; writeJson('features-cache.json', list); }
      featureSource = 'online'; featureError = '';
    } catch (error) { featureSource = featureList ? 'cache' : 'builtin'; featureError = error.message; }
    return { features: features(), features_info: featuresInfo() };
  }

  async function onlinePolicy() {
    const response = await call('http', { method: 'GET', url: `${config.baseUrl}/${config.policyKey}?t=${Date.now()}` });
    if (response.status === 404) return null;
    if (response.status < 200 || response.status >= 300) throw new Error(`读取线上收费清单失败（${response.status}）`);
    let doc; try { doc = JSON.parse(response.text); } catch { throw new Error('线上收费清单内容坏了'); }
    return core.verifyPolicy(doc, known());
  }

  // —— 兑换码（和电脑版 main.cjs 一样）——
  const R = core.redeem;
  const batches = () => readJson('redeem-batches.json', { version: 1, list: [] }).list;
  const saveBatches = list => writeJson('redeem-batches.json', { version: 1, list });
  const redeemRevoked = () => readJson('redeem-revoked.json', []);
  const redeemConfig = () => readJson('redeem-config.json', null);
  const needCos = () => { const cos = credentials(); if (!cos) throw new Error('请先在「钥匙」里保存腾讯云上传密钥'); return cos; };
  async function getJson(url) {
    const response = await call('http', { method: 'GET', url: `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` });
    if (response.status === 404) return null;
    if (response.status < 200 || response.status >= 300) throw new Error(`腾讯云返回 ${response.status}`);
    try { return JSON.parse(response.text); } catch { throw new Error('腾讯云上的内容坏了'); }
  }
  async function putJson(cos, key, body) {
    const result = await cosRequest(cos, 'PUT', key, body);
    if (result.status !== 200) throw cosError(result.status, result.text);
  }
  async function uploadBatch(cos, record) {
    const doc = R.cleanBatch(record);
    await putJson(cos, R.batchKey(doc.id), JSON.stringify(doc));
    const online = await getJson(`${config.baseUrl}/${R.batchKey(doc.id)}`).catch(() => null);
    let same = false; try { same = !!online && JSON.stringify(R.cleanBatch(online)) === JSON.stringify(doc); } catch {}
    if (!same) throw new Error('上传了，但回读核对没对上，请稍后再点一次');
  }
  const redeemUrl = () => { const url = redeemConfig()?.url; if (!url) throw new Error('请先填「兑换服务地址」'); return url; };
  async function postJson(url, body) {
    const response = await call('http', { method: 'POST', url, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let data = null; try { data = JSON.parse(response.text); } catch {}
    if (!data?.ok) throw new Error(data?.error || `兑换服务返回 ${response.status}`);
    return data;
  }

  // —— 电脑版 ⇄ 手机版同步（lib/license-sync.cjs）——
  const S = window.XLBSync;
  const localData = () => ({ records: records(), batches: batches(), redeemRevoked: redeemRevoked(), deleted: readJson('sync-deleted.json', {}), draft: draft(), redeem: redeemConfig() });
  function writeLocal(data) {
    saveRecords(data.records); saveBatches(data.batches); writeJson('redeem-revoked.json', data.redeemRevoked); writeJson('sync-deleted.json', data.deleted);
    if (data.draft) writeJson('policy-draft.json', data.draft);
    if (data.redeem) writeJson('redeem-config.json', data.redeem);
  }
  let syncing = null;
  async function runSync() {
    const cos = needCos();
    try {
      const result = await S.syncOnce({ seed: await seed(), readLocal: localData, writeLocal,
        fetchRemote: () => getJson(`${config.baseUrl}/${S.SYNC_KEY}`), putRemote: body => putJson(cos, S.SYNC_KEY, body) });
      writeJson('sync-status.json', { at: result.at, error: '' });
      return result;
    } catch (error) {
      writeJson('sync-status.json', { ...readJson('sync-status.json', {}), error: error.message });
      throw error;
    }
  }

  window.licenseTool = {
    sync() { syncing ||= runSync().finally(() => { syncing = null; }); return syncing; },
    async makeBatch(input) {
      const cos = needCos(), features = R.cleanFeatures(input?.features);
      if (features[0] !== '*' && features.some(f => !known().has(f))) throw new Error('有不认识的功能');
      const { batch, codes } = await R.makeBatch({ features, days: input?.days ?? null, expires: input?.expires ?? null, count: input?.count, customer: input?.customer || '' });
      const record = { ...batch, note: String(input?.note || '').slice(0, 200), codes };
      await uploadBatch(cos, record);
      saveBatches([record, ...batches()]);
      return record;
    },
    async batchDisable({ id, disabled }) {
      const list = batches(), record = list.find(b => b.id === id);
      if (!record) throw new Error('没有这批兑换码');
      const next = { ...record, disabled: !!disabled, changed: Date.now() };
      await uploadBatch(needCos(), next);
      Object.assign(record, next); saveBatches(list);
      return record;
    },
    async batchReset({ code: input, revoke }) {
      const code = R.normalizeCode(input), hash = await R.hashCode(code), list = batches(), record = list.find(b => b.id === code.slice(0, 5));
      if (!record || !record.hashes.includes(hash)) throw new Error('这个兑换码不在你的批次里，没法解绑（先同步一下）');
      const next = { ...record, resets: { ...record.resets, [hash.slice(0, 32)]: Date.now() }, changed: Date.now() };
      await uploadBatch(needCos(), next);
      Object.assign(record, next); saveBatches(list);
      if (revoke && /^rd-[A-Za-z0-9_-]{6,36}$/.test(String(revoke))) writeJson('redeem-revoked.json', [...new Set([...redeemRevoked(), String(revoke)])]);
      return { revoked: !!revoke };
    },
    async batchExport(id) {
      const record = batches().find(b => b.id === id);
      if (!record) throw new Error('没有这批兑换码');
      return call('saveText', { name: `兑换码-${record.id}-${record.codes.length}个.txt`, text: record.codes.join('\r\n') + '\r\n' });
    },
    async saveRedeemUrl(input) {
      const value = R.cleanConfig({ app: 'xiaoluobo-redeem', url: input, updated: Date.now() });
      const body = await getJson(value.url + '/').catch(error => { throw new Error(`打不开这个地址：${error.message}`); });
      if (body?.service !== 'xiaoluobo-redeem') throw new Error('这个地址不是兑换码云函数（打开后应该看到 xiaoluobo-redeem）');
      await putJson(needCos(), R.CONFIG_KEY, JSON.stringify(value));
      writeJson('redeem-config.json', value);
      return value;
    },
    async checkCode(input) { return (await postJson(`${redeemUrl()}/check`, { code: R.normalizeCode(input) })).info; },
    async state() {
      const pem = secret('license-key');
      let key = { saved: false };
      if (pem) {
        try { const info = await core.keyInfo(pem); key = { saved: true, fingerprint: info.fingerprint, match: info.match }; }
        catch { key = { saved: false, error: '保存的私钥读不出来了，请重新导入' }; }
      }
      const cos = credentials();
      return { key, cos: cos ? { saved: true, id: `${cos.secretId.slice(0, 6)}…${cos.secretId.slice(-4)}` } : { saved: false }, features: features(), features_info: featuresInfo(), records: records(), draft: draft(),
        batches: batches(), redeem_revoked: redeemRevoked(), redeem_url: redeemConfig()?.url || '', sync: { ...readJson('sync-status.json', {}), ready: !!pem && !!cos },
        encryption: true, version: sync('version'), today: core.today(), expected: await core.expectedFingerprint() };
    },
    async importKey() {
      const file = await call('pickText');
      if (!file) return null;
      let info;
      try { info = await core.keyInfo(file.text); } catch { throw new Error('这个文件不是授权私钥（应该是 license-signing-key.pem）'); }
      if (!info.match) throw new Error('这把私钥和控制台里的公钥对不上，用它签的激活码客户那边用不了');
      sync('secretWrite', 'license-key', file.text);
      return { saved: true, fingerprint: info.fingerprint, match: true };
    },
    async clearKey() { sync('remove', 'license-key'); return { saved: false }; },
    async issue(input) {
      const data = core.cleanLicense({ id: core.newLicenseId(), customer: input?.customer, machine: input?.machine, features: input?.features, expires: input?.expires || null, issued: core.today() }, known());
      if (data.expires && data.expires < data.issued) throw new Error('到期日期不能早于今天');
      const code = await core.signLicense(data, await seed(), known());
      const record = { ...data, note: String(input?.note || '').slice(0, 200), code, revoked: false, created: Date.now(), ...(input?.replaces ? { replaces: String(input.replaces) } : {}) };
      saveRecords([record, ...records()]);
      return record;
    },
    async copy(text) { sync('copy', String(text || '')); return true; },
    async setRevoked({ id, revoked }) {
      const list = records(), record = list.find(r => r.id === id);
      if (!record) throw new Error('没有这条授权');
      record.revoked = !!revoked; record.unrevoked = !revoked; record.changed = Date.now(); saveRecords(list);
      return record;
    },
    async deleteRecord(id) { saveRecords(records().filter(r => r.id !== id)); writeJson('sync-deleted.json', { ...readJson('sync-deleted.json', {}), [String(id)]: Date.now() }); return true; },
    onlinePolicy,
    refreshFeatures,
    async saveDraft(paid) { const next = { paid: core.cleanPolicy({ app: 'xiaoluobo-license-policy', paid, updated: 0 }, known()).paid, updated: Date.now() }; writeJson('policy-draft.json', next); return next; },
    async saveCredentials(input) {
      const value = { secretId: String(input?.secretId || '').trim(), secretKey: String(input?.secretKey || '').trim() };
      if (!/^AKID[\w-]{8,}$/.test(value.secretId) || !value.secretKey) throw new Error('请填写 SecretId（AKID 开头）和 SecretKey');
      const result = await cosRequest(value, 'HEAD', '__key_check__');
      if (result.status === 403) throw new Error('上传密钥不对，或者没有这个存储桶的权限');
      if (![200, 404].includes(result.status)) throw new Error(`腾讯云返回 ${result.status}，请稍后再试`);
      sync('secretWrite', 'cos-key', JSON.stringify(value));
      return { saved: true, id: `${value.secretId.slice(0, 6)}…${value.secretId.slice(-4)}` };
    },
    async clearCredentials() { sync('remove', 'cos-key'); return { saved: false }; },
    // 和电脑版一样：停用名单 = 本机停用的 + 线上已经停用的（在别的电脑上停用的不会被冲掉）。
    async publish(paid) {
      const cos = credentials();
      if (!cos) throw new Error('请先保存腾讯云上传密钥');
      const online = await onlinePolicy();
      const list = records();
      const revoked = [...new Set([...(online?.revoked || []), ...list.filter(r => r.revoked).map(r => r.id), ...redeemRevoked()])];
      const restored = new Set(list.filter(r => !r.revoked && r.unrevoked).map(r => r.id));
      const policy = { app: 'xiaoluobo-license-policy', paid, revoked: revoked.filter(id => !restored.has(id)), updated: Math.max(Date.now(), (online?.updated || 0) + 1) };
      const document = await core.signPolicy(policy, await seed(), known());
      const result = await cosRequest(cos, 'PUT', config.policyKey, JSON.stringify(document));
      if (result.status !== 200) throw cosError(result.status, result.text);
      const check = await onlinePolicy();
      if (!check || check.updated !== policy.updated) throw new Error('上传了，但回读核对没对上，请稍后点刷新看看');
      writeJson('policy-draft.json', { paid: check.paid, updated: Date.now() });
      return check;
    },
    async exportList() {
      return call('saveText', { name: `小萝卜授权客户-${core.today()}.json`, text: JSON.stringify({ version: 1, list: records(), draft: draft(), batches: batches(), redeem: redeemConfig() }, null, 2) });
    },
    async importList() {
      const file = await call('pickText');
      if (!file) return null;
      let data; try { data = JSON.parse(file.text); } catch { data = null; }
      if (!Array.isArray(data?.list)) throw new Error('不是授权助手导出的客户列表');
      const list = records(), byId = new Map(list.map(r => [r.id, r]));
      let added = 0;
      for (const item of data.list) {
        try { await core.verifyLicense(item.code); } catch { continue; }
        const mine = byId.get(item.id);
        if (mine) { mine.revoked = mine.revoked || !!item.revoked; continue; }
        list.push(item); byId.set(item.id, item); added++;
      }
      list.sort((a, b) => (b.created || 0) - (a.created || 0));
      saveRecords(list);
      if (!draft() && data.draft) writeJson('policy-draft.json', data.draft);
      // 兑换码批次：按批次号合并，已有的保留本机这份。
      const mineBatches = batches(), batchIds = new Set(mineBatches.map(b => b.id));
      let addedBatches = 0;
      for (const item of Array.isArray(data.batches) ? data.batches : []) {
        try { R.cleanBatch(item); } catch { continue; }
        if (batchIds.has(item.id) || !Array.isArray(item.codes)) continue;
        mineBatches.push(item); batchIds.add(item.id); addedBatches++;
      }
      if (addedBatches) saveBatches(mineBatches.sort((a, b) => (b.created || 0) - (a.created || 0)));
      if (data.redeem?.url && !redeemConfig()) writeJson('redeem-config.json', data.redeem);
      return { added, total: list.length, batches: addedBatches };
    },
  };
})();
