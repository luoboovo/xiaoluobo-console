const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const L = require('../lib/license.cjs');

const keys = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), priv: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
};
const K = keys();
const MACHINE = L.formatMachine('11111111-2222-3333-4444-555555555555');
const OTHER = L.formatMachine('other');
const DAY = 864e5, T0 = Date.parse('2027-01-10T12:00:00+08:00');
const lic = (over = {}) => ({ id: 'lic_abcdef1', customer: '测试客户', machine: MACHINE, features: ['robot'], expires: '2027-02-10', issued: '2027-01-10', ...over });
const policy = (over = {}) => L.signPolicy({ app: 'xiaoluobo-license-policy', paid: ['robot', 'mower'], revoked: [], updated: 100, ...over }, K.priv);
const memoryStore = (initial = null) => { const s = { data: initial, saves: 0, load: async () => s.data, save: async d => { s.data = JSON.parse(JSON.stringify(d)); s.saves++; } }; return s; };
const fakeFetch = (doc, { status = 200, date } = {}) => async () => ({ status, ok: status >= 200 && status < 300, headers: { get: k => k === 'date' ? date : null }, json: async () => doc });
async function manager({ now = T0, store = memoryStore(), fetchDoc = null, defaultPolicy = policy() } = {}) {
  const clock = { t: now };
  const m = await new L.LicenseManager({ publicKey: K.pub, machine: MACHINE, store, defaultPolicy, now: () => clock.t, fetchImpl: fakeFetch(fetchDoc, fetchDoc ? {} : { status: 404 }) }).init();
  return { m, clock, store };
}

test('机器码：同一台电脑固定，格式统一，看不出原值', () => {
  assert.match(MACHINE, /^XLB-[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  assert.equal(L.formatMachine(' 11111111-2222-3333-4444-555555555555 '.toUpperCase()), MACHINE);
  assert.notEqual(MACHINE, OTHER);
  assert.equal(L.normalizeMachineCode(MACHINE.toLowerCase() + '  '), MACHINE);
  assert.throws(() => L.normalizeMachineCode('abc'), /格式不对/);
});

test('机器码：Windows / 苹果 / Linux 都能读', async () => {
  const win = await L.readMachineId({ platform: 'win32', exec: async () => '\r\n    MachineGuid    REG_SZ    11111111-2222-3333-4444-555555555555\r\n' });
  assert.equal(win, MACHINE);
  const mac = await L.readMachineId({ platform: 'darwin', exec: async () => '  "IOPlatformUUID" = "ABC-123"\n' });
  assert.equal(mac, L.formatMachine('ABC-123'));
  const linux = await L.readMachineId({ platform: 'linux', readFile: async () => 'deadbeef\n' });
  assert.equal(linux, L.formatMachine('deadbeef'));
  await assert.rejects(L.readMachineId({ platform: 'win32', exec: async () => '' }), /读不到/);
});

test('激活码：签发后能验证；改一个字、换钥匙都不行', () => {
  const code = L.signLicense(lic(), K.priv);
  assert.match(code, /^XLB1\.[\w-]+\.[\w-]+$/);
  assert.equal(L.verifyLicense(code, K.pub).customer, '测试客户');
  const [p, body, sig] = code.split('.');
  const forged = Buffer.from(JSON.stringify({ ...lic(), features: ['*'] })).toString('base64url');
  assert.throws(() => L.verifyLicense(`${p}.${forged}.${sig}`, K.pub), /激活码不对/);
  assert.throws(() => L.verifyLicense(code, keys().pub), /激活码不对/);
  assert.throws(() => L.verifyLicense(code.slice(0, -3), K.pub), /激活码不对/);
  assert.throws(() => L.verifyLicense('hello', K.pub), /格式不对/);
  assert.equal(L.verifyLicense(` ${code.slice(0, 20)}\n${code.slice(20)} `, K.pub).id, 'lic_abcdef1');
  // 授权助手签发时按「能授权的功能列表」查；控制台验激活码只看编号样子（比它新的版本加的功能也能带）。
  const known = new Set(L.LICENSE_FEATURES.map(f => f.id));
  assert.throws(() => L.signLicense(lic({ features: ['nope'] }), K.priv, known), /不认识的功能/);
  const future = L.signLicense(lic({ features: ['robot', 'new_game', 'robot.new_thing'] }), K.priv);
  assert.deepEqual(L.verifyLicense(future, K.pub).features, ['robot', 'new_game', 'robot.new_thing']);
  assert.throws(() => L.signLicense(lic({ features: ['Bad Id!'] }), K.priv), /不认识的功能/);
  assert.throws(() => L.signLicense(lic({ features: ['a.b.c'] }), K.priv), /不认识的功能/);
  assert.throws(() => L.signLicense(lic({ features: [] }), K.priv), /至少/);
  assert.throws(() => L.signLicense(lic({ expires: '2027/1/1' }), K.priv), /到期日期/);
});

test('能授权的功能列表：签名、验签、合并自带的', () => {
  const list = { app: 'xiaoluobo-license-features', version: '4.3.0', updated: 5, features: [
    { id: 'robot', name: '直播机器人（新名字）', group: '直播机器人' },
    { id: 'new_game', name: '新玩法', hint: '以后加的', group: '玩法' },
    { id: 'new_game', name: '重复的', group: '玩法' },
    { id: 'Bad Id', name: '坏的', group: '玩法' },
  ] };
  const doc = L.signFeatureList(list, K.priv);
  const back = L.verifyFeatureList(doc, K.pub);
  assert.deepEqual(back.features.map(f => f.id), ['robot', 'new_game']);
  assert.equal(back.version, '4.3.0');
  assert.throws(() => L.verifyFeatureList(doc, keys().pub), /签名不对/);
  assert.throws(() => L.verifyFeatureList({ ...doc, payload: doc.payload.replace('新玩法', '旧玩法') }, K.pub), /签名不对/);
  assert.throws(() => L.signFeatureList({ ...list, features: [] }, K.priv), /无效/);
  const merged = L.mergeFeatures(back.features);
  assert.equal(merged[0].name, '直播机器人（新名字）');
  assert.ok(merged.some(f => f.id === 'noodle'));
  assert.equal(merged.filter(f => f.id === 'robot').length, 1);
  // 收费清单：控制台丢掉不认识的收费功能，授权助手按线上列表保留。
  const policy = L.signPolicy({ app: 'xiaoluobo-license-policy', paid: ['robot', 'new_game'], updated: 1 }, K.priv, new Set(merged.map(f => f.id)));
  assert.deepEqual(L.verifyPolicy(policy, K.pub).paid, ['robot']);
  assert.deepEqual(L.verifyPolicy(policy, K.pub, new Set(merged.map(f => f.id))).paid, ['robot', 'new_game']);
});

test('收费清单为空时什么都不锁（发新版不影响现有用户）', async () => {
  const { m } = await manager({ defaultPolicy: null });
  // 只有固定收费的（礼物墙）锁着，其他都不锁
  assert.deepEqual([...m.locked()].sort(), [...L.ALWAYS_PAID].sort());
  assert.equal(m.allows('robot.ai'), true);
});

test('收费功能没授权就锁；机器人锁了子功能一起锁', async () => {
  const { m } = await manager();
  assert.equal(m.allows('robot'), false);
  assert.equal(m.allows('robot.ai'), false);
  assert.equal(m.allows('mower'), false);
  assert.equal(m.allows('noodle'), true);
  assert.ok(m.locked().includes('robot.welcome'));
});

test('激活：解锁授权里的功能；到期日当天还能用，第二天自动锁上并通知', async () => {
  const { m, clock, store } = await manager();
  const changes = []; m.on('change', s => changes.push(s.license.status));
  await m.activate(L.signLicense(lic(), K.priv));
  assert.equal(m.allows('robot'), true);
  assert.equal(m.allows('robot.ai'), true);
  assert.equal(m.allows('mower'), false);
  assert.equal(m.snapshot().license.days_left, 32);
  assert.ok(store.data.code.startsWith('XLB1.'));
  clock.t = Date.parse('2027-02-10T23:00:00+08:00'); m.touch(); assert.equal(m.check(), false);
  assert.equal(m.allows('robot'), true);
  clock.t = Date.parse('2027-02-11T00:00:01+08:00'); m.touch(); assert.equal(m.check(), true);
  assert.equal(m.allows('robot'), false);
  assert.equal(m.snapshot().license.status, 'expired');
  assert.deepEqual(changes, ['ok', 'expired']);
});

test('永久授权和全部功能', async () => {
  const { m, clock } = await manager();
  await m.activate(L.signLicense(lic({ expires: null, features: ['*'] }), K.priv));
  clock.t = T0 + 3650 * DAY;
  assert.equal(m.allows('mower'), true);
  assert.equal(m.allows('robot.rooms'), true);
  assert.equal(m.snapshot().license.days_left, undefined);
});

test('激活码给别的电脑、已过期、已吊销都激活不了', async () => {
  const { m } = await manager({ defaultPolicy: policy({ revoked: ['lic_revoked'] }) });
  await assert.rejects(m.activate(L.signLicense(lic({ machine: OTHER }), K.priv)), /给 XLB-/);
  await assert.rejects(m.activate(L.signLicense(lic({ expires: '2027-01-09' }), K.priv)), /到期/);
  await assert.rejects(m.activate(L.signLicense(lic({ id: 'lic_revoked' }), K.priv)), /停用/);
  assert.equal(m.snapshot().license.status, 'none');
});

test('把系统时间往回拨不能续命', async () => {
  const store = memoryStore();
  const first = await manager({ store, now: Date.parse('2027-03-01T10:00:00+08:00') });
  await first.m.activate(L.signLicense(lic({ expires: '2027-03-05' }), K.priv)).catch(() => {});
  first.clock.t = Date.parse('2027-03-06T10:00:00+08:00'); first.m.touch(); await first.m.persist();
  assert.equal(first.m.allows('robot'), false);
  // 重启，系统时间改回 3 月 2 日
  const again = await manager({ store, now: Date.parse('2027-03-02T10:00:00+08:00') });
  assert.equal(again.m.snapshot().license.status, 'expired');
  assert.equal(again.m.allows('robot'), false);
});

test('线上收费清单：验签后生效并缓存；吊销立即生效；旧清单和假清单不接受', async () => {
  const store = memoryStore();
  const { m } = await manager({ store, defaultPolicy: policy({ paid: [], updated: 50 }) });
  await m.activate(L.signLicense(lic(), K.priv));
  assert.equal(m.allows('mower'), true);
  m.fetch = fakeFetch(policy({ paid: ['mower', 'robot'], revoked: ['lic_abcdef1'], updated: 200 }), { date: new Date(T0).toUTCString() });
  await m.refreshPolicy();
  assert.equal(m.allows('mower'), false);
  assert.equal(m.snapshot().license.status, 'revoked');
  assert.equal(L.verifyPolicy(store.data.policy, K.pub).updated, 200);
  m.fetch = fakeFetch(policy({ paid: [], updated: 150 }));
  await m.refreshPolicy();
  assert.equal(m.policy.updated, 200);
  const fake = policy({ paid: [], updated: 999 }); fake.payload = fake.payload.replace('999', '1000');
  m.fetch = fakeFetch(fake);
  await m.refreshPolicy();
  assert.equal(m.policy.updated, 200);
  assert.match(m.snapshot().policy_error, /签名不对/);
  // 重启后用缓存的清单
  const again = await manager({ store, defaultPolicy: null });
  assert.equal(again.m.policy.updated, 200);
});

test('腾讯云的时间也算「见过的时间」', async () => {
  const { m } = await manager();
  m.fetch = fakeFetch(null, { status: 404, date: new Date(T0 + 40 * DAY).toUTCString() });
  await m.refreshPolicy();
  assert.ok(m.now() >= T0 + 40 * DAY - 1000);
});

test('好几张授权各自计时：后激活的不顶掉前面的，到期一张只锁那一张的功能', async () => {
  const { m, clock, store } = await manager();
  const ended = []; m.on('change', s => ended.push(s.ended.map(l => l.id)));
  // 1 月 10 日买大富翁 3 天，1 月 12 日买机器人 7 天
  const first = await m.activate(L.signLicense(lic({ id: 'rd-fuweng', features: ['fuweng'], expires: '2027-01-13' }), K.priv));
  assert.deepEqual(first.activated, { features: ['fuweng'], expires: '2027-01-13' });
  clock.t = T0 + 2 * DAY;
  const both = await m.activate(L.signLicense(lic({ id: 'rd-robot7', features: ['robot'], expires: '2027-01-19', issued: '2027-01-12' }), K.priv));
  assert.equal(m.allows('fuweng'), true); assert.equal(m.allows('robot'), true); assert.equal(m.allows('robot.ai'), true); assert.equal(m.allows('mower'), false);
  assert.equal(both.licenses.length, 2);
  assert.deepEqual(both.terms.fuweng, { expires: '2027-01-13', days_left: 2, soon: false });
  assert.equal(both.terms.robot.expires, '2027-01-19');
  clock.t = Date.parse('2027-01-14T00:00:01+08:00'); m.touch(); assert.equal(m.check(), true);
  assert.equal(m.allows('fuweng'), false); assert.equal(m.allows('robot'), true); assert.equal(m.license().status, 'ok');
  assert.deepEqual(m.terms().fuweng, { ended: '2027-01-13' });
  clock.t = Date.parse('2027-01-20T00:00:01+08:00'); m.touch(); m.check();
  assert.equal(m.allows('robot'), false); assert.equal(m.license().status, 'expired');
  assert.deepEqual(ended, [[], [], ['rd-fuweng'], ['rd-robot7']]);
  assert.equal(store.data.codes.length, 2);
  const again = await manager({ store, now: clock.t });
  assert.equal(again.m.allows('robot'), false);
});

test('同一个功能有好几张：按到期最晚的算；填回旧的不会变短；同一张重新填不会多一张', async () => {
  const { m } = await manager();
  const long = L.signLicense(lic({ id: 'long001', features: ['mower'], expires: '2027-04-10' }), K.priv), short = L.signLicense(lic({ id: 'short01', features: ['mower', 'robot'], expires: '2027-01-13' }), K.priv);
  await m.activate(long); await m.activate(short); await m.activate(short);
  assert.equal(m.licenses().length, 2);
  assert.equal(m.terms().mower.expires, '2027-04-10'); assert.equal(m.terms().robot.expires, '2027-01-13');
  assert.equal(m.codeFor('mower'), long); assert.equal(m.codeFor('robot'), short); assert.equal(m.codeFor('gift_wall'), '');
  await m.activate(L.signLicense(lic({ id: 'forever', features: ['mower'], expires: null }), K.priv));
  assert.deepEqual(m.terms().mower, { expires: null });
  await m.remove(); assert.equal(m.license().status, 'none'); assert.equal(m.allows('mower'), false);
});

test('停用其中一张，别的照样能用；机器人子功能按先到期的算', async () => {
  const { m } = await manager({ defaultPolicy: policy({ paid: ['robot', 'robot.ai', 'mower'], revoked: ['stopped'], updated: 100 }) });
  const store = memoryStore({ code: '', codes: [L.signLicense(lic({ id: 'stopped', features: ['mower'] }), K.priv), L.signLicense(lic({ id: 'robot01', features: ['robot'], expires: '2027-01-20' }), K.priv), L.signLicense(lic({ id: 'robotai', features: ['robot.ai'], expires: '2027-03-01' }), K.priv)], seen: 0, policy: m.policyDoc });
  const some = (await manager({ store, defaultPolicy: null })).m;
  assert.equal(some.allows('mower'), false); assert.equal(some.allows('robot.ai'), true);
  assert.equal(some.terms()['robot.ai'].expires, '2027-01-20');
});

test('老版本存的那一张授权自动带过来，再兑换新的也不丢', async () => {
  const old = L.signLicense(lic({ id: 'old-one', features: ['gift_wall'], expires: null }), K.priv), store = memoryStore({ code: old, seen: T0, policy: null });
  const { m } = await manager({ store });
  assert.equal(m.allows('gift_wall'), true);
  const added = L.signLicense(lic({ id: 'new-one', features: ['fuweng'] }), K.priv);
  await m.activate(added);
  assert.equal(m.allows('gift_wall'), true); assert.equal(m.allows('fuweng'), true);
  assert.deepEqual(store.data.codes, [old, added]); assert.equal(store.data.code, added);
  // 存盘失败时原来的不受影响
  store.save = async () => { throw new Error('磁盘满了'); };
  await assert.rejects(m.activate(L.signLicense(lic({ id: 'third-1', features: ['mower'] }), K.priv)), /磁盘满了/);
  assert.equal(m.licenses().length, 2); assert.equal(m.allows('mower'), false);
});

// —— 接进控制台以后 ——
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('../server.cjs');
const post = async (app, url, body) => {
  const response = await fetch(app.url + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await response.json();
  return response.ok ? json : { error: json.error || String(response.status) };
};
const wait = ms => new Promise(r => setTimeout(r, ms));

test('控制台：收费功能没授权打不开（直接调接口也不行）；激活后能用；到期自动关掉', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-license-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'license-policy.json'), JSON.stringify(policy({ paid: ['robot', 'mower'] })));
  const clock = { t: T0 };
  const app = await startServer({ dataDir: dir, seedDir: dir, licensePublicKey: K.pub, machine: MACHINE, licenseNow: () => clock.t });
  try {
    const state = await (await fetch(app.url + '/api/license')).json();
    assert.equal(state.machine, MACHINE);
    assert.equal(state.license.status, 'none');
    assert.ok(state.locked.includes('robot') && state.locked.includes('robot.ai') && state.locked.includes('mower'));
    const features = await (await fetch(app.url + '/api/features')).json();
    assert.equal(features.find(f => f.id === 'mower').locked, true);
    assert.equal(features.find(f => f.id === 'noodle').locked, undefined);
    assert.match((await post(app, '/api/features', { id: 'mower', enabled: true })).error, /需要授权/);
    assert.ok((await post(app, '/api/features', { id: 'noodle', enabled: true })).ok, '不收费的照常能开');
    assert.match((await post(app, '/api/robot/action', { action: 'toggle', enabled: true })).error, /需要授权/);
    assert.match((await post(app, '/api/robot/action', { action: 'say', text: '你好' })).error, /需要授权/);
    assert.match((await post(app, '/api/robot/rooms', { action: 'add', room: '12345' })).error, /需要授权/);
    assert.match((await post(app, '/api/license/activate', { code: L.signLicense(lic({ machine: OTHER }), K.priv) })).error, /给 XLB-/);

    const activated = await post(app, '/api/license/activate', { code: L.signLicense(lic({ features: ['robot', 'mower'], expires: '2027-01-20' }), K.priv) });
    assert.equal(activated.license.license.status, 'ok');
    assert.deepEqual([...activated.license.locked].sort(), ['danmaku_float', 'fuweng', 'gift_wall', 'public_scan'], '其他直播间不收费，跟着机器人一起解锁；礼物墙、像素大富翁、外网扫码、飘屏弹幕没在授权里，还锁着');
    assert.match((await post(app, '/api/gift-wall/config', { settings: {} })).error, /礼物墙」需要授权/);
    assert.match((await post(app, '/api/features', { id: 'gift_wall', enabled: true })).error, /需要授权/);
    assert.ok((await post(app, '/api/robot/action', { action: 'toggle', enabled: true })).ok);
    assert.ok((await post(app, '/api/robot/action', { action: 'configure', config: { ai: { enabled: true }, welcome: { enabled: true } } })).ok);
    assert.ok((await post(app, '/api/features', { id: 'mower', enabled: true })).ok);
    assert.equal(app.robot.config.enabled, true);
    assert.equal(app.robot.config.ai.enabled, true);

    // 到期：机器人自动关掉，割草收不到直播间消息；各功能开关保留，续费后不用重新打开
    clock.t = Date.parse('2027-01-21T08:00:00+08:00');
    app.license.touch(); app.license.check();
    for (let i = 0; i < 50 && app.robot.config.enabled; i++) await wait(20);
    assert.equal(app.robot.config.enabled, false);
    assert.equal(app.robot.config.ai.enabled, true);
    assert.equal((await (await fetch(app.url + '/api/features')).json()).find(f => f.id === 'mower').enabled, false);
    assert.ok(app.services.events.some(e => /授权到期，已关掉：直播机器人/.test(e.text)));
    assert.equal((await (await fetch(app.url + '/api/license')).json()).license.status, 'expired');

    // 续费成永久授权：之前开着的割草开关直接恢复
    const renewed = await post(app, '/api/license/activate', { code: L.signLicense(lic({ id: 'lic_renew01', features: ['robot', 'robot.welcome', 'mower'], expires: null }), K.priv) });
    assert.equal(renewed.license.license.status, 'ok');
    assert.equal((await (await fetch(app.url + '/api/features')).json()).find(f => f.id === 'mower').enabled, true, '割草开关一直开着，续上就恢复');
  } finally { await app.close(); }
});
