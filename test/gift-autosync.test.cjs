const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { startServer } = require('../server.cjs');

// 假的 B站礼物面板：原来就有「小花花」，B站上新出了「新礼物」。图片下载一律失败（不影响结果）。
function fakeBili() {
  const calls = [];
  const requestImpl = async url => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    if (u.pathname.endsWith('/giftConfig')) return { body: Buffer.from(JSON.stringify({ code: 0, data: { list: [
      { id: 1, name: '小花花', price: 100, coin_type: 'gold', img_basic: 'https://i0.hdslb.com/bfs/live/a.png' },
      { id: 2, name: '新礼物', price: 5200, coin_type: 'gold', img_basic: 'https://i0.hdslb.com/bfs/live/b.png' },
    ] } })), headers: {} };
    throw new Error('网络不通');
  };
  return { calls, requestImpl };
}
const until = async (check, ms = 4000) => { const end = Date.now() + ms; while (!await check()) { if (Date.now() > end) throw new Error('等太久了'); await new Promise(r => setTimeout(r, 10)); } };

test('打开控制台自动刷新礼物库：有新礼物就在实时消息里说一声，按上次连的直播间查', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-gift-auto-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'gifts.json'), JSON.stringify({ updatedAt: null, list: [{ id: 1, name: '小花花', price: 100, coinType: 'gold', icon: 'https://i0.hdslb.com/bfs/live/a.png' }] }));
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ platform: 'bilibili', room: '6', rooms: { bilibili: '6', douyin: '' } }));
  const bili = fakeBili();
  const app = await startServer({ dataDir: dir, seedDir: dir, requestImpl: bili.requestImpl, autoSyncGifts: true });
  try {
    await until(async () => (await (await fetch(app.url + '/api/state')).json()).events.some(e => e.type === 'gift-library'));
    const { state, events } = await (await fetch(app.url + '/api/state')).json();
    assert.equal(events.find(e => e.type === 'gift-library').text, '礼物库自动更新：新增 1 种礼物（新礼物）');
    assert.equal(state.gifts.added.count, 1);
    assert.deepEqual(state.gifts.added.names, ['新礼物']);
    assert.ok(bili.calls.some(c => c.includes('/giftConfig?platform=pc&room_id=6')), '按上次连的直播间查');
    const gifts = await (await fetch(app.url + '/api/gifts')).json();
    assert.deepEqual(gifts.map(g => g.name).sort(), ['小花花', '新礼物']);
  } finally { await app.close(); }
});

test('没打开自动刷新（测试和脚本默认）就不去请求 B站礼物', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-gift-auto-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bili = fakeBili();
  const app = await startServer({ dataDir: dir, seedDir: dir, requestImpl: bili.requestImpl });
  try {
    await new Promise(r => setTimeout(r, 100));
    assert.equal(bili.calls.filter(c => c.includes('giftConfig')).length, 0);
  } finally { await app.close(); }
});

test('自动刷新礼物库失败（网慢超时）会隔一会儿再试；一直不行就提示手动刷新', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-gift-auto-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let fails = 2, configCalls = 0;
  const ok = fakeBili();
  const requestImpl = async url => { if (url.includes('/giftConfig')) { configCalls++; if (fails-- > 0) throw new Error('网络请求超时，请重试'); } return ok.requestImpl(url); };
  let app = await startServer({ dataDir: dir, seedDir: dir, requestImpl, autoSyncGifts: true, autoSyncRetryMs: 20 });
  try {
    await until(async () => (await (await fetch(app.url + '/api/state')).json()).state.gifts.count === 2);
    assert.equal(configCalls, 3, '前两次失败，第三次成功');
  } finally { await app.close(); }

  configCalls = 0;
  app = await startServer({ dataDir: dir, seedDir: dir, requestImpl: async () => { configCalls++; throw new Error('网络请求超时，请重试'); }, autoSyncGifts: true, autoSyncRetryMs: 20 });
  try {
    await until(async () => /自动刷新礼物库没成功/.test((await (await fetch(app.url + '/api/state')).json()).state.gifts.error || ''));
    assert.equal(configCalls, 3, '一共试 3 次');
  } finally { await app.close(); }
});

// B站礼物面板上的礼物可以中途再上新；记下每次查礼物列表时带的直播间。
function growingBili() {
  const list = [{ id: 1, name: '小花花', price: 100, coin_type: 'gold', img_basic: 'https://i0.hdslb.com/bfs/live/a.png' }];
  const rooms = [];
  const requestImpl = async url => {
    const u = new URL(url);
    if (u.pathname.endsWith('/giftConfig')) { rooms.push(u.searchParams.get('room_id') || ''); return { body: Buffer.from(JSON.stringify({ code: 0, data: { list } })), headers: {} }; }
    throw new Error('网络不通');
  };
  return { list, rooms, requestImpl };
}
const giftEvents = async app => (await (await fetch(app.url + '/api/state')).json()).events.filter(e => e.type === 'gift-library').map(e => e.text);
const setLive = (app, status, roomId = null) => { Object.assign(app.services.state.live, { status, roomId }); app.services.publish(); };

test('控制台一直开着不关：隔一段时间在后台再刷一次礼物库，有新礼物照样提示', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-gift-auto-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bili = growingBili();
  const app = await startServer({ dataDir: dir, seedDir: dir, requestImpl: bili.requestImpl, autoSyncGifts: true, autoSyncEveryMs: 150, autoSyncCheckMs: 20 });
  try {
    await until(() => bili.rooms.length >= 1);
    bili.list.push({ id: 3, name: '后上新的', price: 1000, coin_type: 'gold', img_basic: 'https://i0.hdslb.com/bfs/live/c.png' });
    await until(async () => (await giftEvents(app)).includes('礼物库自动更新：新增 1 种礼物（后上新的）'));
    assert.ok(bili.rooms.length >= 2);
  } finally { await app.close(); }
});

test('正在直播时先不在后台刷礼物库，下播后补上', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-gift-auto-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bili = growingBili();
  const app = await startServer({ dataDir: dir, seedDir: dir, requestImpl: bili.requestImpl, autoSyncGifts: true, autoSyncEveryMs: 100, autoSyncCheckMs: 20 });
  try {
    await until(() => bili.rooms.length >= 1);
    setLive(app, 'connected', 6); // 刚刷过（1 小时内），连上直播间这次就跳过
    const before = bili.rooms.length;
    await new Promise(r => setTimeout(r, 300));
    assert.equal(bili.rooms.length, before, '直播中不刷');
    setLive(app, 'disconnected');
    await until(() => bili.rooms.length > before);
  } finally { await app.close(); }
});

test('连上直播间时刷一次礼物库（按这个直播间查），1 小时内刷过就不重复刷', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-gift-auto-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bili = growingBili();
  let app = await startServer({ dataDir: dir, seedDir: dir, requestImpl: bili.requestImpl, autoSyncGifts: true, autoSyncConnectGapMs: 0 });
  try {
    await until(() => bili.rooms.length >= 1);
    await new Promise(r => setTimeout(r, 50));
    setLive(app, 'connected', 99);
    await until(() => bili.rooms.includes('99'));
    const after = bili.rooms.length;
    setLive(app, 'connected', 99); // 还是连着的，没有重新连上，不再刷
    await new Promise(r => setTimeout(r, 100));
    assert.equal(bili.rooms.length, after);
  } finally { await app.close(); }

  bili.rooms.length = 0;
  app = await startServer({ dataDir: dir, seedDir: dir, requestImpl: bili.requestImpl, autoSyncGifts: true });
  try {
    await until(() => bili.rooms.length >= 1);
    await new Promise(r => setTimeout(r, 50));
    setLive(app, 'connected', 99);
    await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(bili.rooms, [''], '打开时刚刷过，连上直播间就跳过');
  } finally { await app.close(); }
});
