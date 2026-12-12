const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { floatOf, DanmakuBoard } = require('../lib/danmaku.cjs');
const { publicFile } = require('../lib/static-files.cjs');
const { startServer } = require('../server.cjs');
const crypto = require('node:crypto');
const WebSocket = require('ws');
const L = require('../lib/license.cjs');

const KEYS = crypto.generateKeyPairSync('ed25519');
const PUB = KEYS.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), PRIV = KEYS.privateKey.export({ format: 'pem', type: 'pkcs8' });
const MACHINE = L.formatMachine('float-test');
const code = features => L.signLicense({ id: 'lic_float001', customer: '测试', machine: MACHINE, features, expires: null, issued: '2026-12-11' }, PRIV);
const post = (runtime, url, body) => fetch(runtime.url + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('飘屏弹幕设置：默认随机混着来、彩虹描边；乱填的退回默认，数字收在范围里', () => {
  const d = floatOf();
  assert.deepEqual([d.mode, d.area, d.edge, d.size, d.stay, d.max, d.glass], ['mix', 'full', 'rainbow', 26, 12, 20, 35]);
  assert.deepEqual([d.heart, d.badges, d.gift, d.enter, d.social, d.like], [true, true, true, false, false, false]);
  const odd = floatOf({ mode: 'fly', area: 'moon', edge: 'red', size: 999, stay: 0, max: -3, glass: 300, heart: 'no' });
  assert.deepEqual([odd.mode, odd.area, odd.edge, odd.size, odd.stay, odd.max, odd.glass, odd.heart], ['mix', 'full', 'rainbow', 72, 3, 1, 100, true]);
  for (const mode of ['mix', 'pop', 'left', 'up', 'stack']) assert.equal(floatOf({ mode }).mode, mode);
});

test('飘屏弹幕：画面能打开，设置存盘后还在，不影响手机聊天的设置；老存档没有飘屏设置也能用', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-float-'));
  const runtime = await startServer({ featuresOn: true, dataDir: dir, seedDir: dir, machine: MACHINE, licensePublicKey: PUB, licenseOnline: false });
  t.after(async () => { await runtime.close(); await fs.rm(dir, { recursive: true, force: true }); });
  assert.equal(publicFile('/danmaku/float/'), 'danmaku/float.html');
  for (const file of ['/danmaku/float/', '/danmaku/float.js', '/danmaku/float.css', '/danmaku/shared.js']) assert.equal((await fetch(runtime.url + file)).status, 200, file);
  assert.equal((await post(runtime, '/api/license/activate', { code: code(['danmaku_float']) })).ok, true);
  const { state } = await post(runtime, '/api/danmaku/action', { action: 'float', float: { mode: 'left', area: 'sides', edge: 'ice' } });
  assert.deepEqual([state.float.mode, state.float.area, state.float.edge, state.float.size], ['left', 'sides', 'ice', 26]);
  assert.equal(state.settings.size, 15);
  await post(runtime, '/api/danmaku/action', { action: 'settings', settings: { size: 18 } });
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'danmaku.json'), 'utf8').catch(() => fs.readFile(path.join(dir, 'bilibili', 'danmaku.json'), 'utf8')));
  assert.equal(saved.float.mode, 'left'); assert.equal(saved.settings.size, 18);

  const old = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-float-old-'));
  t.after(() => fs.rm(old, { recursive: true, force: true }));
  await fs.writeFile(path.join(old, 'danmaku.json'), JSON.stringify({ version: 1, settings: { size: 20 }, bubbles: [], users: {} }));
  const board = await new DanmakuBoard(old).init();
  assert.equal(board.snapshot().float.mode, 'mix'); assert.equal(board.snapshot().settings.size, 20);
});

test('飘屏弹幕默认上锁：没授权时画面收不到弹幕、设置改不了，手机聊天照常；激活后马上能用', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-float-lock-'));
  const runtime = await startServer({ featuresOn: true, dataDir: dir, seedDir: dir, machine: MACHINE, licensePublicKey: PUB, licenseOnline: false });
  t.after(async () => { await runtime.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const listen = async kind => {
    const ws = new WebSocket(runtime.url.replace('http', 'ws') + '/api/events/socket?danmaku=' + kind, { origin: runtime.url }), got = [];
    ws.on('message', data => got.push(String(data)));
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    t.after(() => ws.close());
    return () => got.join('');
  };
  const float = await listen('float'), phone = await listen('1');
  const say = async text => { runtime.services.liveMessage({ cmd: 'DANMU_MSG', info: [[], text, [1, '萝卜']] }); await post(runtime, '/api/danmaku/demo', { events: [{ type: 'chat', user: '演示', text: '演示' + text }] }); await wait(300); };
  await say('锁着的时候');
  assert.match(float(), /"float_locked":true/);
  assert.doesNotMatch(float(), /锁着的时候/); assert.match(phone(), /"锁着的时候"/); assert.match(phone(), /演示锁着的时候/);
  assert.match((await post(runtime, '/api/danmaku/action', { action: 'float', float: { mode: 'up' } })).error, /飘屏弹幕」需要授权/);
  assert.equal((await post(runtime, '/api/danmaku/action', { action: 'settings', settings: { size: 16 } })).state.settings.size, 16);
  await post(runtime, '/api/license/activate', { code: code(['danmaku_float']) });
  await wait(200); await say('解锁以后');
  assert.match(float(), /"float_locked":false/); assert.match(float(), /"解锁以后"/); assert.match(float(), /演示解锁以后/);
  assert.equal((await post(runtime, '/api/danmaku/action', { action: 'float', float: { mode: 'up' } })).state.float.mode, 'up');
});

test('飘屏自己配色和形象图：颜色最多 6 种、乱填的不收，图片只收控制台上传的', () => {
  const d = floatOf();
  assert.equal(d.colors.length, 4); assert.deepEqual([d.fill, d.line, d.round, d.charm, d.charm_size, d.charm_at], ['#12101c', 3, 11, '', 100, 'br']);
  const image = '/api/feeding/assets/' + 'a'.repeat(64) + '.png';
  const own = floatOf({ edge: 'custom', colors: ['#FF0000', 'red', '#00ff00', 7], fill: '#ABCDEF', line: 99, round: -1, charm: image, charm_size: 220, charm_at: 'tl' });
  assert.deepEqual([own.edge, own.colors, own.fill, own.line, own.round, own.charm, own.charm_size, own.charm_at], ['custom', ['#ff0000', '#00ff00'], '#abcdef', 12, 0, image, 220, 'tl']);
  assert.equal(floatOf({ colors: Array(9).fill('#112233') }).colors.length, 6);
  assert.deepEqual(floatOf({ colors: [] }).colors, d.colors);
  for (const bad of ['https://evil.com/a.png', 'javascript:alert(1)', '/api/feeding/assets/../x.png']) assert.equal(floatOf({ charm: bad }).charm, '', bad);
});

test('每个直播间各存一套飘屏样子：换直播间自动换，断开后改的算上一个直播间的，重启后还在', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-float-rooms-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const board = await new DanmakuBoard(dir).init(), edge = () => board.snapshot().float.edge;
  assert.equal(board.snapshot().float_room, null);
  await board.action({ action: 'float', float: { edge: 'ice' } });
  assert.equal(board.useRoom('300', '萝卜'), true); assert.equal(edge(), 'ice', '头一个直播间沿用连接前调好的');
  assert.equal(board.useRoom('300', '萝卜'), false, '没变就不用再存');
  assert.equal(board.useRoom('300'), false, '名字晚到时不清掉');
  board.useRoom('100', '小鱼'); assert.equal(edge(), 'ice', '新直播间先沿用现在的');
  await board.action({ action: 'float', float: { edge: 'custom', colors: ['#ff0000'], mode: 'up' } });
  board.useRoom('300', '萝卜'); assert.equal(edge(), 'ice'); assert.equal(board.snapshot().float.mode, 'mix');
  assert.equal(board.useRoom(''), false); assert.equal(edge(), 'ice', '断开后还是这个直播间的');
  await board.action({ action: 'float', float: { edge: 'gold' } });
  board.useRoom('100', '小鱼'); assert.deepEqual([edge(), board.snapshot().float.colors], ['custom', ['#ff0000']]);
  await board.saving;
  const again = await new DanmakuBoard(dir).init();
  assert.equal(again.snapshot().float_room.name, '小鱼'); assert.equal(again.snapshot().float.edge, 'custom');
  again.useRoom('300'); assert.equal(again.snapshot().float.edge, 'gold'); assert.equal(again.snapshot().float_room.name, '萝卜');
  // 最多记 50 个，先忘最久没连的，刚连过的（账号数字再小）也留着
  for (let i = 0; i < 49; i++) again.useRoom(String(1000 + i), '观众' + i);
  assert.equal(Object.keys(again.state.rooms).length, 50); assert.ok(again.state.rooms['u:300']); assert.equal(again.state.rooms['u:100'], undefined);
  await again.saving;
});

test('连上直播间后按主播账号认，形象图不会被当成没用的素材删掉', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-float-live-'));
  const runtime = await startServer({ featuresOn: true, dataDir: dir, seedDir: dir, machine: MACHINE, licensePublicKey: PUB, licenseOnline: false });
  t.after(async () => { await runtime.close(); await fs.rm(dir, { recursive: true, force: true }); });
  await post(runtime, '/api/license/activate', { code: code(['danmaku_float']) });
  const connect = (anchorUid, anchorName) => { runtime.services.state.live = { status: 'connected', roomId: 9, title: '', liveStatus: 1, anchorUid, anchorName }; runtime.services.publish(); };
  const state = async () => (await fetch(runtime.url + '/api/danmaku/state')).json();
  connect(11, '萝卜');
  await post(runtime, '/api/danmaku/action', { action: 'float', float: { edge: 'sakura' } });
  connect(22, '小鱼');
  const image = '/api/feeding/assets/' + 'b'.repeat(64) + '.png';
  await post(runtime, '/api/danmaku/action', { action: 'float', float: { edge: 'gold', charm: image } });
  connect(11, '萝卜');
  const now = await state();
  assert.deepEqual([now.float_room.name, now.float.edge, now.float.charm], ['萝卜', 'sakura', '']);
  const { assetNames } = require('../lib/asset-cleanup.cjs');
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'danmaku.json'), 'utf8'));
  assert.ok(assetNames(saved).has('b'.repeat(64) + '.png'), '别的直播间在用的图也算在用');
});
