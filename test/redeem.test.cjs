const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const R = require('../lib/redeem.cjs');
const L = require('../lib/license.cjs');
const cloud = require('../cloud/redeem/index.cjs');

const keys = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), priv: privateKey.export({ format: 'pem', type: 'pkcs8' }), key: privateKey };
};
const MAIN = keys(), CLOUD = keys();
const MACHINE = L.formatMachine('machine-a'), OTHER = L.formatMachine('machine-b');
const T0 = Date.parse('2027-01-10T12:00:00+08:00'), DAY = 864e5;

// 内存版的兑换记录（和云函数里 COS 的行为一样：exclusive 写已存在的会报 EXISTS）。
function memoryStore() {
  const s = { batches: new Map(), used: new Map(), writes: 0 };
  s.getBatch = async id => s.batches.has(id) ? JSON.parse(JSON.stringify(s.batches.get(id))) : null;
  s.getUsed = async key => s.used.has(key) ? JSON.parse(JSON.stringify(s.used.get(key))) : null;
  s.putUsed = async (key, record, { exclusive }) => {
    if (exclusive && s.used.has(key)) throw Object.assign(new Error('exists'), { code: 'EXISTS' });
    s.used.set(key, record); s.writes++;
  };
  s.add = batch => s.batches.set(batch.id, JSON.parse(JSON.stringify(batch)));
  return s;
}
function setup(options = {}) {
  const store = memoryStore();
  const { batch, codes } = R.makeBatch({ features: ['gift_wall'], count: 3, now: T0, ...options });
  store.add(batch);
  return { store, batch, codes };
}
const redeem = (store, code, machine = MACHINE, now = T0) => R.redeem({ code, machine, store, privateKey: CLOUD.priv, now });

test('兑换码：20 位、分组显示，手打的常见错误能认', () => {
  const { codes, batch } = setup();
  assert.equal(codes.length, 3);
  for (const code of codes) {
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    assert.equal(code.slice(0, 5), batch.id);
  }
  const raw = codes[0].replace(/-/g, '');
  assert.equal(R.normalizeCode(` ${codes[0].toLowerCase()} `), raw);
  assert.equal(R.normalizeCode('0O1IL'.repeat(4)), '00111'.repeat(4));
  assert.throws(() => R.normalizeCode('abc'), /格式不对/);
  assert.equal(new Set(R.makeBatch({ features: ['*'], count: 500 }).codes).size, 500);
});

test('批次文件里只有指纹，没有兑换码', () => {
  const { batch, codes } = setup();
  const text = JSON.stringify(batch);
  for (const code of codes) { assert.ok(!text.includes(code.replace(/-/g, '').slice(5))); assert.ok(batch.hashes.includes(R.hashCode(code.replace(/-/g, '')))); }
  assert.deepEqual(R.cleanBatch(batch), batch);
  assert.throws(() => R.makeBatch({ features: ['gift_wall'], count: 0 }), /1～1000/);
  assert.throws(() => R.makeBatch({ features: [], count: 1 }), /至少/);
  assert.throws(() => R.makeBatch({ features: ['x'], count: 1, days: 3, expires: '2030-01-01' }), /只能选一种/);
});

test('第一次兑换：绑定这台电脑，签出的激活码控制台能验', async () => {
  const { store, codes } = setup({ days: 30 });
  const result = await redeem(store, codes[0]);
  assert.equal(result.again, false);
  assert.equal(result.issued, '2027-01-10');
  assert.equal(result.expires, '2027-02-09');
  const data = L.verifyLicense(result.license, [MAIN.pub, CLOUD.pub]);
  assert.deepEqual(data, { v: 1, id: result.id, customer: '', machine: MACHINE, features: ['gift_wall'], expires: '2027-02-09', issued: '2027-01-10' });
  assert.match(result.id, /^rd-[0-9a-f]{20}$/);
  assert.throws(() => L.verifyLicense(result.license, MAIN.pub), /不对/);
});

test('同一台电脑再兑换拿回原来那张；别的电脑兑换被拒', async () => {
  const { store, codes } = setup({ days: 30 });
  const first = await redeem(store, codes[0]);
  const again = await redeem(store, codes[0].toLowerCase(), MACHINE, T0 + 40 * DAY);
  assert.equal(again.again, true);
  assert.equal(again.license, first.license);
  await assert.rejects(redeem(store, codes[0], OTHER), error => error.code === 'USED' && error.message.includes(MACHINE.slice(-4)));
  // 别的码不受影响
  assert.equal((await redeem(store, codes[1], OTHER)).machine, OTHER);
});

test('两台电脑同时兑换同一个码：只有一台成功', async () => {
  const { store, codes } = setup();
  const results = await Promise.allSettled([redeem(store, codes[0], MACHINE), redeem(store, codes[0], OTHER)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'USED');
});

test('解绑后能在新电脑兑换，新电脑的编号和旧的不一样', async () => {
  const { store, codes, batch } = setup();
  const code = codes[0].replace(/-/g, ''), hash = R.hashCode(code);
  const old = await redeem(store, code);
  store.add({ ...batch, resets: { [hash.slice(0, 32)]: T0 + 1000 } });
  const moved = await redeem(store, code, OTHER, T0 + 2000);
  assert.equal(moved.machine, OTHER);
  assert.notEqual(moved.id, old.id);
  assert.ok(moved.id.startsWith(old.id + '-'));
  // 旧电脑想再兑换：已经绑到新电脑了
  await assert.rejects(redeem(store, code, MACHINE, T0 + 3000), { code: 'USED' });
  // 新电脑重新兑换拿回同一张
  assert.equal((await redeem(store, code, OTHER, T0 + 4000)).license, moved.license);
  const info = await R.inspect({ code, store });
  assert.equal(info.used.machine, OTHER);
  assert.equal(info.used.license, moved.id);
});

test('错码、停用的批次、过期的批次、永久的批次', async () => {
  const { store, codes, batch } = setup();
  const wrong = codes[0].slice(0, -1) + (codes[0].endsWith('0') ? '1' : '0');
  await assert.rejects(redeem(store, wrong), { code: 'NOT_FOUND' });
  await assert.rejects(redeem(store, 'ZZZZZ' + codes[0].replace(/-/g, '').slice(5)), { code: 'NOT_FOUND' });
  store.add({ ...batch, disabled: true });
  await assert.rejects(redeem(store, codes[0]), { code: 'DISABLED' });

  const fixed = setup({ expires: '2027-01-20' });
  assert.equal((await redeem(fixed.store, fixed.codes[0])).expires, '2027-01-20');
  await assert.rejects(redeem(fixed.store, fixed.codes[1], MACHINE, T0 + 20 * DAY), { code: 'EXPIRED' });

  const forever = setup({ features: ['*'], customer: '闲鱼月卡' });
  const result = await redeem(forever.store, forever.codes[0]);
  assert.equal(result.expires, null);
  assert.deepEqual(L.verifyLicense(result.license, CLOUD.pub).features, ['*']);
  assert.equal(L.verifyLicense(result.license, CLOUD.pub).customer, '闲鱼月卡');
  await assert.rejects(redeem(forever.store, forever.codes[1], 'XLB-1234'), /机器码格式不对/);
});

test('控制台：认云端钥匙签的激活码，但收费清单只认授权助手那把', async () => {
  const { store, codes } = setup({ features: ['robot'], days: 30 });
  const { license } = await redeem(store, codes[0]);
  const memory = { data: null, load: async () => memory.data, save: async d => { memory.data = d; } };
  const policyBy = priv => L.signPolicy({ app: 'xiaoluobo-license-policy', paid: ['robot'], revoked: [], updated: 100 }, priv);
  const m = await new L.LicenseManager({ publicKey: MAIN.pub, licenseKeys: [CLOUD.pub], machine: MACHINE, store: memory, defaultPolicy: policyBy(MAIN.priv), now: () => T0, fetchImpl: async () => ({ status: 404, ok: false, headers: { get: () => null } }) }).init();
  assert.equal(m.allows('robot'), false);
  await m.activate(license);
  assert.equal(m.allows('robot'), true);
  assert.equal(m.license().status, 'ok');
  // 用云端钥匙签的收费清单不认
  const fake = await new L.LicenseManager({ publicKey: MAIN.pub, licenseKeys: [CLOUD.pub], machine: MACHINE, store: { load: async () => null, save: async () => {} }, defaultPolicy: policyBy(CLOUD.priv), now: () => T0 }).init();
  assert.deepEqual(fake.policy.paid, []);
  // 不认云端钥匙的旧控制台：激活失败
  const old = await new L.LicenseManager({ publicKey: MAIN.pub, machine: MACHINE, store: { load: async () => null, save: async () => {} }, now: () => T0 }).init();
  await assert.rejects(old.activate(license), /不对/);
});

test('控制台「兑换并激活」：读兑换服务地址 → 发兑换码和机器码 → 激活', async () => {
  const { store, codes } = setup({ features: ['robot'] });
  const handle = cloud.createHandler({ store, privateKey: () => CLOUD.key, now: () => T0, log: {} });
  const calls = [];
  let configStatus = 200;
  const fetchImpl = async (url, options = {}) => {
    calls.push(url);
    if (url.includes(R.CONFIG_KEY)) return { status: configStatus, ok: configStatus === 200, json: async () => ({ app: 'xiaoluobo-redeem', url: 'https://redeem.example.com/' }) };
    const { status, json } = await handle(options.method, new URL(url).pathname, options.body);
    return { status, ok: status === 200, json: async () => json };
  };
  const memory = { data: null, load: async () => memory.data, save: async d => { memory.data = d; } };
  const m = await new L.LicenseManager({ publicKey: MAIN.pub, licenseKeys: [CLOUD.pub], machine: MACHINE, store: memory, fetchImpl, now: () => T0, baseUrl: 'https://bucket.example.com' }).init();
  const snapshot = await m.redeem(codes[0].toLowerCase());
  assert.equal(snapshot.license.status, 'ok');
  assert.ok(calls.some(url => url === 'https://redeem.example.com/redeem'));
  assert.ok(memory.data.code.startsWith('XLB1.'));
  // 别的电脑用同一个码
  const other = await new L.LicenseManager({ publicKey: MAIN.pub, licenseKeys: [CLOUD.pub], machine: OTHER, store: { load: async () => null, save: async () => {} }, fetchImpl, now: () => T0, baseUrl: 'https://bucket.example.com' }).init();
  await assert.rejects(other.redeem(codes[0]), /另一台电脑/);
  await assert.rejects(other.redeem('nope'), /格式不对/);
  configStatus = 404;
  await assert.rejects(other.redeem(codes[1]), /还没开通/);
});

test('云函数：路由、跨域、出错时不把内部细节给客户', async () => {
  const { store, codes } = setup();
  const errors = [];
  const handle = cloud.createHandler({ store, privateKey: () => CLOUD.key, now: () => T0, log: { error: (...a) => errors.push(a), info: () => {} } });
  assert.deepEqual((await handle('GET', '/', '')).json, { ok: true, service: 'xiaoluobo-redeem' });
  assert.equal((await handle('OPTIONS', '/redeem', '')).status, 204);
  assert.equal((await handle('POST', '/nope', '{}')).status, 404);
  assert.equal((await handle('POST', '/redeem', 'not json')).status, 400);
  const bad = await handle('POST', '/redeem', JSON.stringify({ code: 'x', machine: MACHINE }));
  assert.equal(bad.status, 400); assert.match(bad.json.error, /格式不对/);
  const ok = await handle('POST', '/redeem', JSON.stringify({ code: codes[0], machine: MACHINE }));
  assert.equal(ok.json.ok, true);
  const check = await handle('POST', '/check', JSON.stringify({ code: codes[0] }));
  assert.equal(check.json.info.used.machine, MACHINE);
  store.getBatch = async () => { throw new Error('COS 403 secret detail'); };
  const broken = await handle('POST', '/redeem', JSON.stringify({ code: codes[1], machine: MACHINE }));
  assert.equal(broken.status, 500);
  assert.ok(!JSON.stringify(broken.json).includes('secret'));
  assert.equal(errors.length, 1);
});

test('云函数：环境变量里的钥匙两种写法都认', () => {
  const der = CLOUD.key.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const pub = k => crypto.createPublicKey(k).export({ type: 'spki', format: 'der' }).toString('base64');
  assert.equal(pub(cloud.readKey(der)), CLOUD.pub);
  assert.equal(pub(cloud.readKey(`  ${der.slice(0, 20)}\n${der.slice(20)} `)), CLOUD.pub);
  assert.equal(pub(cloud.readKey(CLOUD.priv)), CLOUD.pub);
  assert.throws(() => cloud.readKey(''), /LICENSE_CLOUD_KEY/);
});

test('云函数：COS 读写带签名，用过的码不覆盖写', async () => {
  const requests = [];
  const objects = new Map([['redeem/batches/AAAAA.json', '{"x":1}']]);
  const transport = {
    request(options, onResponse) {
      const { EventEmitter } = require('node:events');
      const req = new EventEmitter(); let body = '';
      req.setTimeout = () => {};
      req.end = data => {
        body = data || '';
        requests.push({ ...options, body });
        const key = options.path.slice(1), res = new EventEmitter();
        res.setEncoding = () => {};
        let status = 200, text = '';
        if (options.method === 'GET') { if (objects.has(key)) text = objects.get(key); else status = 404; }
        if (options.method === 'PUT') { if (options.headers['x-cos-forbid-overwrite'] && objects.has(key)) status = 409; else objects.set(key, body); }
        res.statusCode = status;
        onResponse(res); res.emit('data', text); res.emit('end');
      };
      return req;
    },
  };
  const store = cloud.cosStore({ host: 'bucket.example.com', transport, credentials: () => ({ secretId: 'AKIDtest', secretKey: 'k', token: 'tok' }) });
  assert.deepEqual(await store.getBatch('AAAAA'), { x: 1 });
  assert.equal(await store.getUsed('redeem/used/AAAAA/x.json'), null);
  await store.putUsed('redeem/used/AAAAA/x.json', { a: 1 }, { exclusive: true });
  await assert.rejects(store.putUsed('redeem/used/AAAAA/x.json', { a: 2 }, { exclusive: true }), { code: 'EXISTS' });
  await store.putUsed('redeem/used/AAAAA/x.json', { a: 3 }, { exclusive: false });
  assert.deepEqual(JSON.parse(objects.get('redeem/used/AAAAA/x.json')), { a: 3 });
  for (const r of requests) {
    assert.match(r.headers.authorization, /q-ak=AKIDtest/);
    assert.equal(r.headers['x-cos-security-token'], 'tok');
  }
  assert.match(requests.find(r => r.headers['x-cos-forbid-overwrite']).headers.authorization, /x-cos-forbid-overwrite/);
});
