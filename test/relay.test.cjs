// 一键外网扫码：真的中转程序 + 真的控制台 + 模拟手机，整条链路走一遍。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const L = require('../lib/license.cjs');
const { createRelay } = require('../relay/relay.cjs');
const { startServer } = require('../server.cjs');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB = publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), PRIV = privateKey.export({ format: 'pem', type: 'pkcs8' });
const MACHINE = L.formatMachine('relay-a'), OTHER = L.formatMachine('relay-b');
const code = (over = {}) => L.signLicense({ id: 'lic_relay01', customer: '测试', machine: MACHINE, features: ['fuweng', 'public_scan'], expires: null, issued: '2026-12-11', ...over }, PRIV);
const policy = revoked => L.signPolicy({ app: 'xiaoluobo-license-policy', paid: [], revoked, updated: 1 }, PRIV);
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const until = async (check, what) => { for (let i = 0; i < 200; i++) { const value = await check(); if (value) return value; await new Promise(r => setTimeout(r, 25)); } assert.fail('等不到：' + what); };
const post = (app, url, body) => fetch(app.url + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const get = (app, url) => fetch(app.url + url).then(r => r.json());

async function makeRelay(port, options = {}) {
  const relay = createRelay({ base: `http://127.0.0.1:${port}`, secret: 's'.repeat(40), licenseKeys: [PUB], policyKey: PUB, ...options });
  await relay.listen(port); return relay;
}
async function makeApp(t, port, over = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-relay-'));
  const app = await startServer({ featuresOn: true, dataDir: dir, seedDir: dir, licensePublicKey: PUB, machine: MACHINE, relayUrl: `http://127.0.0.1:${port}`, relayRetryMs: 50, ...over });
  t.after(async () => { await app.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return app;
}
// 手机：只认链接，像浏览器一样带 Origin 和 Cookie
function phone(link, socketPath, { origin, cookie } = {}) {
  const at = new URL(link), url = new URL(socketPath, at); url.protocol = 'ws:'; url.search = at.search;
  const ws = new WebSocket(url, { origin: origin ?? at.origin, headers: cookie ? { Cookie: cookie } : {} });
  const seen = []; ws.on('message', raw => seen.push(JSON.parse(String(raw)))); ws.on('error', () => {});
  return { ws, seen, closed: new Promise(resolve => ws.on('close', c => resolve(c))), say: m => ws.send(JSON.stringify(m)) };
}
const tunnel = port => new Promise((resolve, reject) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/_tunnel`); ws.once('open', () => resolve(ws)); ws.once('error', reject); });
const hello = async (port, license) => { const ws = await tunnel(port), reply = new Promise(resolve => ws.once('message', raw => resolve(JSON.parse(String(raw))))); ws.send(JSON.stringify({ t: 'hello', v: 1, code: license })); return { ws, reply: await reply }; };

test('外网扫码：没激活开不了；激活后一键开启，手机从中转打开页面、入座、两边消息互通', async t => {
  const port = await freePort(), relay = await makeRelay(port); t.after(() => relay.close());
  const app = await makeApp(t, port);
  assert.match((await post(app, '/api/relay', { enabled: true })).error, /先激活/);
  await post(app, '/api/license/activate', { code: code({ features: ['fuweng', 'draw_guess'] }) });
  assert.match((await post(app, '/api/relay', { enabled: true })).error, /没有「一键外网扫码」/);
  assert.equal((await get(app, '/api/relay')).locked, true, '有大富翁也不等于能用外网扫码');
  await post(app, '/api/license/activate', { code: code() });
  await post(app, '/api/relay', { enabled: true });
  await until(async () => (await get(app, '/api/relay')).online, '连上中转');

  // 没开「公网只读访问」也有外网链接和二维码
  const links = await get(app, '/api/fuweng/links');
  assert.equal(links.relay, true); assert.equal(links.public_running, false); assert.equal(links.links.length, 1);
  const link = links.links[0];
  assert.match(link, new RegExp(`^http://127\\.0\\.0\\.1:${port}/fuweng/play/\\?k=.+&r=[0-9a-z]{10}$`));
  assert.match((await get(app, '/api/fuweng/qr')).image, /^data:image\/png/);

  // 页面、脚本、图片
  const page = await fetch(link); assert.equal(page.status, 200); assert.match(await page.text(), /play\.js/);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  for (const file of ['/fuweng/play.js', '/fuweng/play.css', '/fuweng/board.json', '/fuweng/assets/map.webp']) {
    const response = await fetch(new URL(file, link), { headers: { cookie } });
    assert.equal(response.status, 200, file);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await fs.readFile(path.join(__dirname, '..', 'public', file)), file);
    assert.equal((await fetch(new URL(file, link), { headers: { cookie, 'if-none-match': response.headers.get('etag') } })).status, 304);
  }

  // 弹幕报名 → 手机点号码入座
  await app.fuweng.action({ action: 'configure', config: { join_mode: 'scan' } });
  await app.fuweng.receiveChat({ uid: 7, user: '小鱼干', text: '参与' });
  const a = phone(link, '/fuweng/socket');
  const first = await until(() => a.seen.find(m => m.type === 'state'), '第一份状态');
  assert.equal(first.state.me, null);
  const seat = await until(() => a.seen.filter(m => m.type === 'state').at(-1)?.state.seats?.[0]?.seat, '报名的号码');
  a.say({ type: 'claim', seat });
  const joined = await until(() => a.seen.find(m => m.type === 'joined'), '入座');
  assert.ok(joined.token);
  await until(() => a.seen.filter(m => m.type === 'state').at(-1).state.me, '状态里有自己');
  assert.equal((await get(app, '/api/relay')).viewers, 1);

  // 你画我猜走同一条路
  const draw = (await get(app, '/api/draw-guess/secret')).links[0];
  assert.equal((await fetch(draw)).status, 200);
  const b = phone(draw, '/draw/socket');
  await until(() => b.seen.find(m => m.type === 'ink'), '你画我猜的画布');

  // 换新链接：旧手机被断开，收到 4001
  await app.fuweng.action({ action: 'new_key' });
  assert.equal(await a.closed, 4001);
  assert.equal(await phone(link, '/fuweng/socket').closed, 1006, '旧链接进不来');

  // 关掉：手机断开，链接打不开
  await post(app, '/api/relay', { enabled: false });
  assert.equal(await b.closed, 1012);
  assert.equal((await fetch(draw)).status, 503);
  assert.deepEqual((await get(app, '/api/fuweng/links')).links, []);
});

test('外网扫码：控制台的其他接口、主播端、别的网站都进不来', async t => {
  const port = await freePort(), relay = await makeRelay(port); t.after(() => relay.close());
  const app = await makeApp(t, port);
  await post(app, '/api/license/activate', { code: code({ features: ['*'] }) });
  await post(app, '/api/relay', { enabled: true });
  await until(async () => (await get(app, '/api/relay')).online, '连上中转');
  const { links: [link], host } = await get(app, '/api/fuweng/links');
  const cookie = (await fetch(link)).headers.get('set-cookie').split(';')[0], base = new URL(link).origin, headers = { cookie };
  for (const url of ['/', '/api/state', '/api/license', '/api/fuweng/links', '/api/config/export', '/danmaku/', '/app.js', '/fuweng/', '/fuweng/assets/../../server.cjs', '/fuweng/assets/..%2f..%2findex.html'])
    assert.equal((await fetch(base + url, { headers })).status, 404, url);
  assert.equal((await fetch(base + '/fuweng/play/', { method: 'POST', headers })).status, 405);
  // 控制台自己也只认这几个文件，就算中转被换掉也拿不到别的
  const probe = phone(link, '/api/events/socket'); assert.equal(await probe.closed, 1006);
  assert.equal(await phone(link, '/fuweng/socket', { origin: 'https://evil.example' }).closed, 1006);
  const token = new URLSearchParams(new URL(host).hash.slice(1)).get('host');
  const asHost = new URL(link); asHost.searchParams.delete('k'); asHost.searchParams.set('h', token);
  assert.equal(await phone(asHost, '/fuweng/socket').closed, 1006, '主播凭证不能从外网用');
  // 网页不能冒充控制台
  assert.equal(await new Promise(resolve => { const ws = new WebSocket(`ws://127.0.0.1:${port}/_tunnel`, { origin: base }); ws.on('error', () => {}); ws.on('close', resolve); }), 1006);
});

test('外网扫码：激活码不对、到期、停用、没授权外网扫码都不给房间；两台电脑房间号不同', async t => {
  let now = Date.parse('2026-12-11T12:00:00+08:00'), revoked = [];
  const port = await freePort(), relay = await makeRelay(port, { now: () => now, fetchPolicy: async () => policy(revoked) }); t.after(() => relay.close());
  for (const [bad, reason] of [['XLB1.a.b', /./], [code({ features: ['fuweng', 'draw_guess'] }), /没有「一键外网扫码」/], [code({ expires: '2026-12-10' }), /到期/], [code().slice(0, -4) + 'AAAA', /激活码不对/]]) {
    const { ws, reply } = await hello(port, bad);
    assert.equal(reply.t, 'denied'); assert.match(reply.reason, reason); ws.terminate();
  }
  const a = await hello(port, code({ expires: '2026-12-11' })), b = await hello(port, code({ id: 'lic_relay02', machine: OTHER }));
  assert.equal(a.reply.t, 'ready'); assert.equal(b.reply.t, 'ready'); assert.notEqual(a.reply.room, b.reply.room);
  // 过了到期日、被停用：连着的也断开
  const gone = ({ ws }) => new Promise(resolve => ws.once('close', resolve));
  now += 24 * 3600e3; let closed = gone(a); relay.sweep(); assert.equal(await closed, 4003);
  revoked = ['lic_relay02']; closed = gone(b); await relay.refreshPolicy(); assert.equal(await closed, 4003);
  assert.equal(relay.rooms.size, 0);
});

test('外网扫码：中转重启后控制台自动连回，链接不变；重启控制台也会自动开', async t => {
  const port = await freePort(); let relay = await makeRelay(port);
  const app = await makeApp(t, port);
  await post(app, '/api/license/activate', { code: code() });
  await post(app, '/api/relay', { enabled: true });
  await until(async () => (await get(app, '/api/relay')).online, '连上中转');
  const before = (await get(app, '/api/fuweng/links')).links[0];
  await relay.close();
  await until(async () => (await get(app, '/api/relay')).status === 'offline', '发现断了');
  relay = await makeRelay(port); t.after(() => relay.close());
  await until(async () => (await get(app, '/api/relay')).online, '自动连回');
  assert.equal((await get(app, '/api/fuweng/links')).links[0], before);
  // 删掉激活码：马上断开
  await post(app, '/api/license/remove', {});
  await until(async () => (await get(app, '/api/relay')).status === 'denied', '没激活就断开');
  await until(() => relay.rooms.size === 0, '房间没了');
  await post(app, '/api/license/activate', { code: code() });
  await until(async () => (await get(app, '/api/relay')).online, '重新激活自动连回');
});

test('外网扫码：没填服务器地址的版本不显示、开不了', async t => {
  const app = await makeApp(t, 1, { relayUrl: '' });
  const state = await get(app, '/api/relay');
  assert.equal(state.available, false);
  assert.match((await post(app, '/api/relay', { enabled: true })).error, /还没有开放/);
});

test('外网扫码：一台手机乱发消息会被断开，不影响别人', async t => {
  const port = await freePort(), relay = await makeRelay(port, { limits: { messageBurst: 20, messagesPerSecond: 1 } }); t.after(() => relay.close());
  const app = await makeApp(t, port);
  await post(app, '/api/license/activate', { code: code() }); await post(app, '/api/relay', { enabled: true });
  await until(async () => (await get(app, '/api/relay')).online, '连上中转');
  const link = (await get(app, '/api/fuweng/links')).links[0], good = phone(link, '/fuweng/socket'), bad = phone(link, '/fuweng/socket');
  await until(() => good.seen.length && bad.seen.length, '都连上');
  for (let i = 0; i < 60; i++) bad.say({ type: 'ping' });
  assert.equal(await bad.closed, 1006);
  good.say({ type: 'ping' }); await until(() => good.seen.some(m => m.type === 'pong'), '另一台还能用');
});

test('外网扫码：有好几张授权时用带外网扫码的那张连，后兑换别的功能不会断', async t => {
  const port = await freePort(), relay = await makeRelay(port); t.after(() => relay.close());
  const app = await makeApp(t, port);
  await post(app, '/api/license/activate', { code: code({ id: 'lic_scan001', features: ['public_scan'] }) });
  await post(app, '/api/relay', { enabled: true });
  await until(async () => (await get(app, '/api/relay')).online, '连上中转');
  await post(app, '/api/license/activate', { code: code({ id: 'lic_wall001', features: ['gift_wall'] }) });
  await new Promise(r => setTimeout(r, 300));
  const state = await get(app, '/api/relay'); assert.equal(state.online, true); assert.equal(state.locked, false); assert.equal(relay.rooms.size, 1);
  // 断开重连也还是用对的那张
  await post(app, '/api/relay', { enabled: false }); await post(app, '/api/relay', { enabled: true });
  await until(async () => (await get(app, '/api/relay')).online, '重新连上');
});

test('外网扫码：默认自动——大富翁换成扫码玩、打开你画我猜就自动连，不用就断开；没授权不会连；手动关了就一直关着', async t => {
  const port = await freePort(), relay = await makeRelay(port); t.after(() => relay.close());
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-relay-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'relay.json'), '{"enabled":false}'); // 老版本存的「关」：那时默认就是关，不算手动关的
  const options = { featuresOn: false, dataDir: dir, seedDir: dir, licensePublicKey: PUB, machine: MACHINE, relayUrl: `http://127.0.0.1:${port}`, relayRetryMs: 50 };
  let app = await startServer(options); t.after(() => app.close());
  const state = () => get(app, '/api/relay'), join = join_mode => post(app, '/api/fuweng/action', { action: 'configure', config: { join_mode } });
  // 没授权：换成扫码也不连，也不报错
  await join('scan');
  assert.deepEqual([(await state()).status, (await state()).locked, (await state()).error], ['off', true, '']);
  await post(app, '/api/license/activate', { code: code({ features: ['fuweng', 'draw_guess', 'public_scan'] }) });
  await until(async () => (await state()).online, '激活后自动连上');
  assert.equal((await get(app, '/api/fuweng/links')).relay, true);
  // 弹幕玩：用不到就断开；打开你画我猜又连上
  await join('danmaku'); await until(async () => (await state()).status === 'off', '用不到就断开');
  await post(app, '/api/features', { id: 'draw_guess', enabled: true });
  await until(async () => (await state()).online, '打开你画我猜自动连');
  assert.equal((await get(app, '/api/draw-guess/secret')).relay, true);
  // 手动关：换来换去也不会自己开，重启也记得
  await post(app, '/api/relay', { enabled: false });
  await join('scan'); await new Promise(r => setTimeout(r, 200));
  assert.deepEqual([(await state()).status, (await state()).auto], ['off', false]);
  await app.close(); app = await startServer(options);
  await new Promise(r => setTimeout(r, 200)); assert.equal((await state()).enabled, false);
  await post(app, '/api/license/activate', { code: code() }); // 测试环境不存激活码，重启后要再填
  await new Promise(r => setTimeout(r, 200)); assert.equal((await state()).status, 'off', '关着就不连');
  await post(app, '/api/relay', { enabled: true }); await until(async () => (await state()).online, '手动再打开');
});
