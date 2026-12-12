const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { GiftVideo, buildCatalog, spell } = require('../lib/gift-video.cjs');

const CDN = 'https://i0.hdslb.com/bfs/live/';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(4000, 7)]);
const md5 = crypto.createHash('md5').update(MP4).digest('hex');
const LAYOUT = { info: { w: 720, h: 1280, videoW: 1088, videoH: 1296, rgbFrame: [0, 0, 720, 1280], aFrame: [724, 0, 360, 640] } };
const GIFTS = [{ id: 1, name: '浪漫城堡', price: 2233000, coin_type: 'gold', effect_id: 11, img_basic: 'https://s1.hdslb.com/a.png' }, { id: 2, name: '小花花', price: 100, coin_type: 'gold' }, { id: 3, name: '小电视飞船', price: 1245000, coin_type: 'gold', effect_id: 12 }, { id: 4, name: '小电视飞船', price: 2999000, coin_type: 'gold', effect_id: 13 }, { id: 5, name: '坏地址', price: 9000000, coin_type: 'gold', effect_id: 14 }];
const eff = (id, gift, name, over = {}) => ({ id, bind_gift_ids: [gift], web_mp4: CDN + name + '.mp4', web_mp4_json: CDN + name + '.json', web_mp4_md5: md5, web_mp4_file_size: MP4.length, ...over });
const EFFECTS = [eff(11, 1, 'castle'), eff(12, 3, 'ship1'), eff(13, 4, 'ship2'), eff(14, 5, 'bad', { web_mp4: 'https://evil.example/x.mp4' }), { id: 15, bind_gift_ids: [2], web_mp4: '', web_mp4_json: '' }];

async function setup(t, over = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gift-video-')), asked = [], clock = { t: 1_700_000_000_000 };
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  const fetchImpl = async url => {
    asked.push(url);
    if (over.fetch) { const r = over.fetch(url); if (r) return r; }
    if (url.includes('/giftPanel/')) return Response.json({ code: 0, data: { list: GIFTS } });
    if (url.includes('/fullScSpecialEffect/')) return Response.json({ code: 0, data: { full_sc_resource: { conf_list: EFFECTS } } });
    return url.endsWith('.json') ? Response.json(LAYOUT) : new Response(MP4);
  };
  const make = () => new GiftVideo(dir, { fetchImpl, now: () => clock.t, retryMs: 0 }).init();
  return { v: await make(), make, dir, asked, clock };
}
const chat = (text, over = {}) => ({ type: 'chat', text, uid: 7, ...over });

test('大礼物特效：清单只收有视频、地址是 B站素材服务器的礼物，同名留最贵的', () => {
  assert.deepEqual(buildCatalog(GIFTS, EFFECTS).map(g => [g.gift, g.yuan, g.mp4]), [['小电视飞船', 2999, CDN + 'ship2.mp4'], ['浪漫城堡', 2233, CDN + 'castle.mp4']]);
  assert.equal(spell('🥕浪漫城堡'), '浪漫城堡'); assert.equal(spell(' 🥕 浪漫城堡 '), '浪漫城堡'); assert.equal(spell('浪漫城堡'), ''); assert.equal(spell('🥕'), '');
});

test('大礼物特效：看清单不下载视频，选中哪个才下载哪个；重启还在，删除连文件一起删', async t => {
  const { v, make, dir, asked } = await setup(t);
  await v.catalogView();
  assert.equal(asked.filter(u => u.endsWith('.mp4')).length, 0);
  const [a, b] = await Promise.all([v.add('浪漫城堡'), v.add('浪漫城堡')]);
  assert.equal(a, b);
  assert.deepEqual(await v.assets(), [{ id: a.id, bytes: MP4.length }]);
  assert.deepEqual(asked.filter(u => u.endsWith('.mp4')), [CDN + 'castle.mp4'], '只下载选中的，同时点两次也只下一次');
  assert.deepEqual(await fs.readFile(v.videoFile(a.id)), MP4);
  const again = await make();
  assert.equal(again.play('浪漫城堡').id, a.id);
  const lists = []; again.on('assets', list => lists.push(list));
  await again.remove('浪漫城堡');
  assert.deepEqual(lists, [[]], '删掉后通知播放画面也删本地的');
  await assert.rejects(fs.access(v.videoFile(a.id)));
  assert.deepEqual((await fs.readdir(path.join(dir, 'gift-videos'))), ['catalog.json']);
  await assert.rejects(v.add('梦幻城堡'), /没有这个礼物/);
});

test('大礼物特效：弹幕「🥕礼物名」按身份放，观众有间隔，没下载的忽略', async t => {
  const { v, clock } = await setup(t), cues = [];
  v.on('play', cue => cues.push(cue));
  const { id } = await v.add('浪漫城堡');
  assert.equal(v.who, 'all', '默认所有观众都能放');
  await v.configure({ who: 'anchor' });
  assert.equal(v.receive(chat('🥕浪漫城堡')), null);
  assert.equal(v.receive(chat('🥕浪漫城堡', { admin: true })), null);
  assert.ok(v.receive(chat('🥕浪漫城堡'), { anchor: true }));
  assert.deepEqual([cues[0].url, cues[0].layout.rgb], [`/api/gift-video/file/${id}.mp4`, [0, 0, 720, 1280]]);
  for (const text of ['浪漫城堡', '我要🥕浪漫城堡', '🥕浪漫城堡好看', '🥕小电视飞船']) assert.equal(v.receive(chat(text), { anchor: true }), null, text);
  await v.configure({ who: 'admin' });
  assert.ok(v.receive(chat('🥕浪漫城堡', { admin: true }))); assert.equal(v.receive(chat('🥕浪漫城堡')), null);
  await v.configure({ who: 'all', cooldown: 20 });
  assert.equal(v.receive(chat('🥕浪漫城堡')), null, '刚放过'); clock.t += 20000;
  assert.ok(v.receive(chat('🥕浪漫城堡'))); assert.equal(v.receive(chat('🥕浪漫城堡')), null);
  await v.configure({ who: 'off' });
  assert.equal(v.receive(chat('🥕浪漫城堡'), { anchor: true }), null);
  assert.equal(v.play('🥕浪漫城堡').id, id); assert.equal(v.play('浪漫城堡').id, id);
  assert.throws(() => v.play('小电视飞船'), /还没有下载/); assert.throws(() => v.play(' '), /请输入/);
  await assert.rejects(v.configure({ who: 'x' }), /无效/); await assert.rejects(v.configure({ cooldown: -1 }), /0 ~ 3600/);
});

test('大礼物特效：断线自动重试；视频不完整、格式不对不收', async t => {
  let drops = 1;
  const ok = await setup(t, { fetch: url => { if (url.endsWith('.mp4') && drops-- > 0) throw new TypeError('reset'); } });
  assert.ok(await ok.v.add('浪漫城堡'));
  const bad = await setup(t, { fetch: url => url.endsWith('.mp4') ? new Response(MP4.subarray(0, 3000)) : null });
  await assert.rejects(bad.v.add('浪漫城堡'), /没下载完整/); assert.equal(bad.v.items.length, 0);
  const odd = await setup(t, { fetch: url => url.includes('castle.json') ? Response.json({ info: { ...LAYOUT.info, aFrame: [9000, 0, 1, 1] } }) : null });
  await assert.rejects(odd.v.add('浪漫城堡'), /格式认不出来/);
});

test('大礼物特效：外网只读地址打开的画面能拿到清单、下载视频，但不能让服务器去 B站拉清单、不能改设置', async t => {
  const { LicenseManager } = require('../lib/license.cjs'), { startServer } = require('../server.cjs'), WebSocket = require('ws'), net = require('node:net');
  const { dir, v } = await setup(t), { id } = await v.add('浪漫城堡');
  const allows = LicenseManager.prototype.allows; LicenseManager.prototype.allows = () => true; t.after(() => { LicenseManager.prototype.allows = allows; });
  const runtime = await startServer({ featuresOn: true, dataDir: dir, seedDir: dir, giftVideoFetch: async () => { throw new Error('不该联网'); } });
  try {
    const port = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
    await fetch(runtime.url + '/api/public-view', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, port }) });
    const { token } = JSON.parse(await fs.readFile(path.join(dir, 'public-view.json'), 'utf8')), headers = { Cookie: 'luobo_view=' + token }, base = 'http://127.0.0.1:' + port;
    const events = new WebSocket(`ws://127.0.0.1:${port}/api/events/socket?giftwall=1`, { headers }), seen = [];
    const until = async (type, count = 1) => { for (let i = 0; i < 200 && seen.filter(s => s.includes(type)).length < count; i++) await new Promise(r => setTimeout(r, 20)); return seen.filter(s => s.includes(type)); };
    events.on('message', data => seen.push(String(data)));
    assert.match((await until('gift-video-assets'))[0], new RegExp(id));
    const file = await fetch(`${base}/api/gift-video/file/${id}.mp4`, { headers });
    assert.equal(file.status, 200); assert.deepEqual(Buffer.from(await file.arrayBuffer()), MP4);
    assert.equal((await fetch(`${base}/api/gift-video/file/${id}.mp4`)).status, 401);
    assert.equal((await fetch(`${base}/api/gift-video/file/${'0'.repeat(40)}.mp4`, { headers })).status, 404);
    assert.equal((await fetch(base + '/api/gift-video/catalog', { headers })).status, 403);
    assert.equal((await fetch(base + '/api/gift-video/bulk', { headers })).status, 403, '外网地址看不到也开不了一键下载');
    assert.equal((await fetch(base + '/api/gift-video/bulk/start', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{"platform":"douyin"}' })).status, 403);
    assert.equal((await fetch(base + '/api/gift-video/play', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{"text":"浪漫城堡"}' })).status, 403);
    // 普通观众发弹幕就放；删掉后画面收到新清单
    runtime.services.addEvent('chat', '观众', '🥕浪漫城堡', { uid: 5 });
    assert.equal((await until('gift-video-play')).length, 1);
    // 真的送了这个礼物也放
    runtime.services.addEvent('gift', '观众', '浪漫城堡 × 1', { uid: 6, giftId: 1, giftName: '浪漫城堡', count: 1 });
    assert.equal((await until('gift-video-play', 2)).length, 2);
    await fetch(runtime.url + '/api/gift-video/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"gift":"浪漫城堡"}' });
    assert.doesNotMatch((await until('gift-video-assets', 2))[1], new RegExp(id));
    events.close();
  } finally { await runtime.close(); }
});

// —— 抖音 ——
const zlib = require('node:zlib');
const { buildDouyinCatalog, unpackDouyin } = require('../lib/gift-video.cjs');
// 和抖音特效包一样的 zip：config.json（压缩）+ 视频（不压缩），外加一个苹果电脑打包留下的垃圾文件
function makeZip(files) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const deflate = name.endsWith('.json'), body = deflate ? zlib.deflateRawSync(data) : data, n = Buffer.from(name), crc = zlib.crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(deflate ? 8 : 0, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10); central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, body); centrals.push(central, n); offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const DY_INFO = { v: 1, path: 'output.mp4', align: 8, has_audio: 0, f: 184, aFrame: [0, 0, 720, 1280], rgbFrame: [720, 0, 720, 1280], videoW: 1440, videoH: 1280, w: 720, h: 1280 };
const ZIP = makeZip({ 'config.json': Buffer.from(JSON.stringify({ portrait: DY_INFO })), '__MACOSX/._config.json': Buffer.from('x'), 'output.mp4': MP4 });
const ZIP2 = makeZip({ '1_720.mp4': MP4, 'config.json': Buffer.from(JSON.stringify({ portrait: { ...DY_INFO, path: '1_720.mp4' } })) });
const zmd5 = buf => crypto.createHash('md5').update(buf).digest('hex');
const DY_CDN = 'https://lf3-webcastcdn-tos.douyinstatic.com/obj/webcast/', DY_BACKUP = 'https://sf1-cdn-tos.huoshanstatic.com/obj/webcast/';
const dyGift = (id, name, coins, effect) => ({ id, name, diamond_count: coins, primary_effect_id: effect, icon: { url_list: [`https://p3-webcast.douyinpic.com/img/webcast/${id}.png`] } });
const DY_GIFTS = [dyGift(21253, '星夜之约', 5200, 9879), dyGift(1, '嘉年华', 30000, 100), dyGift(2, '嘉年华', 300, 101), dyGift(3, '为你心动', 5200, 200), dyGift(4, '小心心', 1, 0), dyGift(5, '坏地址', 9000, 300), dyGift(6, '玫瑰', 10, 400), dyGift(7, '下不动', 6000, 500), dyGift(8, '免费的', 0, 400)];
const asset = (id, zip, over = {}) => ({ id, resource_type: 4, md5: zip ? zmd5(zip) : '0'.repeat(32), size: 0, resource_uri: DY_BACKUP + id + '.zip', resource_url: { url_list: [DY_CDN + id + '.zip'] }, ...over });
const DY_ASSETS = [asset(9879, ZIP), asset(100, ZIP2), asset(101, ZIP), asset(200, ZIP, { resource_type: 5 }), asset(300, ZIP, { resource_url: { url_list: ['https://evil.example/300.zip'] }, resource_uri: '' }), asset(400, ZIP), asset(500, ZIP)];

async function setupDouyin(t, over = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gift-video-dy-')), asked = [];
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  const fetchImpl = async (url, init = {}) => {
    asked.push((init.method || 'GET') + ' ' + url);
    if (over.fetch) { const r = await over.fetch(url, init); if (r) return r; }
    if (url.includes('/webcast/gift/list/')) return Response.json({ status_code: 0, data: { gifts: DY_GIFTS } });
    if (url.includes('/webcast/assets/effects/')) return Response.json({ status_code: 0, data: { assets: DY_ASSETS } });
    if (url.includes('/500.zip')) return new Response('busy', { status: 503 });
    const body = url.includes('/100.zip') ? ZIP2 : ZIP;
    return init.method === 'HEAD' ? new Response(null, { headers: { 'content-length': String(body.length) } }) : new Response(body, { headers: { 'content-length': String(body.length) } });
  };
  const make = () => new GiftVideo(dir, { fetchImpl, retryMs: 0, freeBytes: over.freeBytes }).init();
  return { v: await make(), make, dir, asked };
}
const waitBulk = async v => { await v.bulkTask; return v.bulkView(); };

test('抖音大礼物特效：清单按 primary_effect_id 对上特效包，只收全屏视频类、抖音自己服务器的；10 抖币 = 1 元', () => {
  const list = buildDouyinCatalog(DY_GIFTS, DY_ASSETS);
  assert.deepEqual(list.map(g => [g.gift, g.yuan]), [['嘉年华', 3000], ['下不动', 600], ['星夜之约', 520], ['玫瑰', 1]], '同名留最贵；类型 5、外站地址、没特效、免费的都不要');
  assert.deepEqual(list.find(g => g.gift === '星夜之约').zip, [DY_CDN + '9879.zip', DY_BACKUP + '9879.zip'], '有备用地址');
  assert.equal(list[0].giftId, 1);
  const { layout, body } = unpackDouyin(ZIP);
  assert.deepEqual([layout.rgb, layout.alpha, layout.videoW], [[720, 0, 720, 1280], [0, 0, 720, 1280], 1440]);
  assert.deepEqual(body, MP4);
  assert.deepEqual(unpackDouyin(ZIP2).body, MP4, '视频文件名照 config.json 里写的找');
  // 老特效包：config.json 只写了文件名，按视频宽高算成「左透明右彩色」
  const tkhd = Buffer.alloc(92); tkhd.writeUInt32BE(92, 0); tkhd.write('tkhd', 4); tkhd.writeUInt32BE(1440 << 16 >>> 0, 84); tkhd.writeUInt32BE(1280 << 16 >>> 0, 88);
  const old = unpackDouyin(makeZip({ '1_720.mp4': Buffer.concat([MP4, tkhd]), 'config.json': Buffer.from('{"portrait":{"path":"1_720.mp4","align":2},"landscape":{"path":"2_720.mp4","align":2}}') }));
  assert.deepEqual([old.layout.w, old.layout.h, old.layout.alpha, old.layout.rgb], [720, 1280, [0, 0, 720, 1280], [720, 0, 720, 1280]]);
  assert.throws(() => unpackDouyin(makeZip({ 'output.mp4': MP4, 'config.json': Buffer.from('{"portrait":{"path":"output.mp4"}}') })), /格式认不出来/, '视频里也读不到宽高');
  assert.throws(() => unpackDouyin(makeZip({ 'main.scene': Buffer.from('x') })), /不是一段视频/);
  assert.throws(() => unpackDouyin(makeZip({ 'config.json': Buffer.from('{"effect":{},"em_tool":"PixelEffectLive"}') })), /不是一段视频/, '抖音特效引擎的包');
  assert.throws(() => unpackDouyin(Buffer.from('not a zip')), /打不开/);
  assert.throws(() => unpackDouyin(makeZip({ 'config.json': Buffer.from('{"portrait":{"w":1}}'), 'output.mp4': MP4 })), /格式认不出来/);
});

test('抖音大礼物特效：挑一个下载，有人送这个礼物就放；和 B站同名的互不影响', async t => {
  const { v, asked, make } = await setupDouyin(t), cues = [];
  v.on('play', cue => cues.push(cue));
  assert.equal((await v.catalogView(false, 'douyin')).length, 4);
  assert.equal(asked.filter(u => u.includes('.zip')).length, 0, '看清单不下载特效');
  const item = await v.add('星夜之约', 'douyin');
  assert.deepEqual([item.platform, item.giftId, item.yuan, item.layout.rgb], ['douyin', 21253, 520, [720, 0, 720, 1280]]);
  assert.deepEqual(await fs.readFile(v.videoFile(item.id)), MP4, '存的是解出来的视频，不是 zip');
  // 抖音送礼（礼物名可能变了，按礼物 ID 认）
  assert.ok(v.receive({ type: 'gift', platform: 'douyin', giftId: 21253, giftName: '星夜之约（新）', count: 1 }));
  assert.equal(v.receive({ type: 'gift', platform: 'douyin', giftId: 99, giftName: '玫瑰', count: 1 }), null, '没下载的不放');
  assert.equal(v.receive({ type: 'gift', platform: 'bilibili', giftId: 21253, giftName: '星夜之约', count: 1 }), null, 'B站送的同名礼物不放抖音的特效');
  assert.ok(v.receive(chat('🥕星夜之约', { platform: 'bilibili' })), '弹幕口令：这个平台没有就用另一个平台下载的');
  assert.equal(cues.length, 2);
  await v.configure({ onGift: false });
  assert.equal(v.receive({ type: 'gift', platform: 'douyin', giftId: 21253, giftName: '星夜之约', count: 1 }), null, '关掉「送礼自动放」');
  assert.equal((await make()).onGift, false, '设置重启还在');
  await assert.rejects(v.configure({ onGift: 'yes' }), /无效/);
  await v.remove('星夜之约', 'bilibili');
  assert.equal(v.items.length, 1, '删 B站的不会删到抖音的');
  await v.remove('星夜之约', 'douyin');
  assert.equal(v.items.length, 0);
  await assert.rejects(v.add('为你心动', 'douyin'), /没有这个礼物/);
  await assert.rejects(v.add('星夜之约', 'kuaishou'), /平台只能是/);
});

test('抖音大礼物特效：特效包不完整不收；主地址断了换备用地址', async t => {
  const broken = await setupDouyin(t, { fetch: url => url.endsWith('9879.zip') ? new Response(ZIP.subarray(0, ZIP.length - 10)) : null });
  await assert.rejects(broken.v.add('星夜之约', 'douyin'), /没下载完整/);
  let drops = 0;
  const backup = await setupDouyin(t, { fetch: url => { if (url.startsWith(DY_CDN)) { drops++; throw new TypeError('reset'); } } });
  assert.ok(await backup.v.add('星夜之约', 'douyin'));
  assert.equal(drops, 1, '主地址断了，第二次换备用地址就成功');
});

test('B站大礼物特效：真送礼也放，开通大航海不算', async t => {
  const { v } = await setup(t), cues = [];
  v.on('play', cue => cues.push(cue));
  await v.add('浪漫城堡');
  assert.ok(v.receive({ type: 'gift', platform: 'bilibili', giftId: 1, giftName: '浪漫城堡', count: 1 }));
  assert.ok(v.receive({ type: 'gift', platform: 'bilibili', giftName: '浪漫城堡', count: 1 }), '老版本下载的没记礼物 ID，按名字认');
  assert.equal(v.receive({ type: 'gift', platform: 'bilibili', giftName: '舰长', guardName: '舰长', count: 1 }), null);
  assert.equal(cues.length, 2);
});

test('一键下载 500 元以上：先算有几个多大，再排队下载；一个失败不影响别的', async t => {
  const { v, asked } = await setupDouyin(t);
  const plan = await v.bulkPlan('douyin');
  assert.deepEqual([plan.count, plan.bytes, plan.guessed, plan.yuan], [3, Math.round((ZIP.length + ZIP2.length) * 1.5), 1, 500], '嘉年华 3000 元、下不动 600 元、星夜之约 520 元；玫瑰 1 元不算；下不动问不到大小，按平均估');
  assert.equal(asked.filter(u => u.startsWith('GET') && u.includes('.zip')).length, 0, '算大小只问头，不下载');
  assert.equal((await v.catalog(false, 'douyin')).find(g => g.gift === '嘉年华').size, ZIP2.length, '问到的大小记在清单里');
  await v.add('星夜之约', 'douyin');
  assert.equal((await v.bulkPlan('douyin')).count, 2, '已经下载的不算');
  const started = v.bulkStart('douyin');
  assert.equal(started.running, true);
  assert.throws(() => v.bulkStart('douyin'), /已经在批量下载/);
  const done = await waitBulk(v);
  assert.deepEqual([done.running, done.total, done.done, done.ok, done.cancelled, done.error], [false, 2, 2, 1, false, '']);
  assert.deepEqual(done.failed.map(f => f.gift), ['下不动']);
  assert.match(done.failed[0].error, /下载失败/);
  assert.deepEqual(v.items.map(i => i.gift).sort(), ['嘉年华', '星夜之约']);
  // B站：清单里本来就有大小
  const bili = await setup(t);
  assert.deepEqual(await bili.v.bulkPlan('bilibili').then(p => [p.count, p.bytes]), [2, MP4.length * 2], '小电视飞船 2999 元、浪漫城堡 2233 元（金瓜子 ÷ 1000）');
  bili.v.bulkStart('bilibili');
  assert.equal((await waitBulk(bili.v)).ok, 2);
  assert.equal((await bili.v.bulkPlan('bilibili')).count, 0);
});

test('一键下载 500 元以上：可以取消，正在下的断开、下好的留着；硬盘不够不开始', async t => {
  let release;
  const hang = new Promise(resolve => { release = resolve; });
  const { v } = await setupDouyin(t, { fetch: async (url, init) => {
    if (!url.endsWith('100.zip') || init.method === 'HEAD') return null;
    // 嘉年华一直下不完，直到取消
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(ZIP2.subarray(0, 100)); release(); init.signal.addEventListener('abort', () => controller.error(new Error('aborted'))); } }));
  } });
  v.bulkStart('douyin');
  await hang;
  for (let i = 0; i < 100 && v.items.length < 1; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(v.bulkView().current, ['嘉年华']);
  v.bulkCancel();
  const done = await waitBulk(v);
  assert.deepEqual([done.running, done.cancelled, done.failed.map(f => f.gift)], [false, true, ['下不动']], '取消的不算失败');
  assert.ok(!v.items.some(i => i.gift === '嘉年华'));
  assert.ok(v.items.some(i => i.gift === '星夜之约'), '下好的留着');
  const full = await setupDouyin(t, { freeBytes: async () => 1024 });
  full.v.bulkStart('douyin');
  assert.match((await waitBulk(full.v)).error, /硬盘空间不够/);
  assert.equal(full.v.items.length, 0);
});
