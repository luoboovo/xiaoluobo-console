const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { startServer } = require('../server.cjs');
const { publicFile } = require('../lib/static-files.cjs');
const { DanmakuBoard, bubbleOf } = require('../lib/danmaku.cjs');

const IMAGE = '/api/feeding/assets/' + 'a'.repeat(64) + '.png';
const frames = list => list.join('').split('\n\n').map(frame => ({ type: frame.match(/^event: (.+)$/m)?.[1], data: frame.match(/^data: ([^\n]+)$/m)?.[1] })).filter(f => f.type);
async function listen(runtime) {
  const ws = new WebSocket(runtime.url.replace('http', 'ws') + '/api/events/socket?danmaku=1', { origin: runtime.url });
  const got = [];
  ws.on('message', data => got.push(String(data)));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { got, close: () => ws.close() };
}

test('弹幕姬：画面页面可访问，只收弹幕消息，带上舰长、粉丝牌和礼物单价', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  const runtime = await startServer({ featuresOn: true, dataDir: dir, seedDir: dir });
  try {
    assert.equal(publicFile('/danmaku/'), 'danmaku/overlay.html');
    assert.equal(publicFile('/danmaku/overlay.js'), 'danmaku/overlay.js');
    assert.equal(publicFile('/danmaku/../server.cjs'), null);
    assert.equal((await fetch(runtime.url + '/danmaku/')).status, 200);
    runtime.services.liveMessage({ cmd: 'DANMU_MSG', info: [[], '早', [7, '旧消息']] });

    const socket = await listen(runtime);
    runtime.services.liveMessage({ cmd: 'DANMU_MSG', info: [[], '舰长来了', [1, '萝卜'], [21, '小萝卜', '主播', 6, 0, 0, 0, 0, 0, 0, 3, 1, 99], 0, 0, 0, 3] });
    runtime.services.liveMessage({ cmd: 'SEND_GIFT', data: { uname: '观众', uid: 2, giftId: 1, giftName: '小花花', num: 3, price: 100, guard_level: 2 } });
    await new Promise(resolve => setTimeout(resolve, 400));
    socket.close();

    const events = frames(socket.got);
    assert.deepEqual([...new Set(events.map(e => e.type))].sort(), ['danmaku', 'danmaku-history', 'message']);
    assert.equal(JSON.parse(events.find(e => e.type === 'danmaku').data).enabled, true);
    assert.equal(JSON.parse(events.find(e => e.type === 'danmaku-history').data)[0].text, '早');
    const messages = events.filter(e => e.type === 'message').map(e => JSON.parse(e.data));
    const chat = messages.find(m => m.type === 'chat');
    assert.equal(chat.guard, 3); assert.equal(chat.medalLevel, 21); assert.equal(chat.medalName, '小萝卜');
    const gift = messages.find(m => m.type === 'gift');
    assert.equal(gift.guard, 2); assert.equal(gift.giftUnit, 100); assert.equal(gift.giftCoin, 'gold');
  } finally { await runtime.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('弹幕姬：总开关关着时画面收不到消息，口令也不生效', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  const runtime = await startServer({ dataDir: dir, seedDir: dir });
  try {
    assert.equal((await fetch(runtime.url + '/danmaku/bubbles/luobo.png')).headers.get('content-type'), 'image/png');
    const socket = await listen(runtime);
    runtime.services.liveMessage({ cmd: 'DANMU_MSG', info: [[], '切换萝卜专属气泡', [5, '萝卜']] });
    await new Promise(resolve => setTimeout(resolve, 300));
    let events = frames(socket.got);
    assert.equal(JSON.parse(events.find(e => e.type === 'danmaku').data).enabled, false);
    assert.equal(events.filter(e => e.type === 'message').length, 0);
    assert.equal(runtime.services.events[0].bubbleCommand, undefined);

    const on = await (await fetch(runtime.url + '/api/features', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'danmaku', enabled: true }) })).json();
    assert.equal(on.features.find(f => f.id === 'danmaku').enabled, true);
    runtime.services.liveMessage({ cmd: 'DANMU_MSG', info: [[], '切换萝卜专属气泡', [5, '萝卜']] });
    runtime.services.liveMessage({ cmd: 'DANMU_MSG', info: [[], '换好啦', [5, '萝卜']] });
    await new Promise(resolve => setTimeout(resolve, 300));
    socket.close();
    events = frames(socket.got);
    const messages = events.filter(e => e.type === 'message').map(e => JSON.parse(e.data));
    assert.match(messages[0].bubbleCommand.text, /萝卜专属气泡/);
    assert.equal(messages[1].bubble, 'luobo');
    const state = await (await fetch(runtime.url + '/api/danmaku/state')).json();
    assert.equal(state.bubbles[0].id, 'luobo'); assert.equal(state.bubbles[0].builtin, true); assert.equal(state.bubbles[0].users, 1);
    assert.equal(state.users, undefined);
  } finally { await runtime.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('定制气泡：口令切换、换回默认、权限、名字口令不能重复、存盘后还在', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.keyword), ['切换萝卜专属气泡', '切换诉诉专属气泡', '切换茵茵专属气泡', '切换茵茵气泡2', '切换萌萌专属气泡', '切换绘绘的专属气泡', '切换小企鹅专属气泡', '切换小糖专属气泡', '切换安澜专属气泡', '切换沐沐的专属气泡', '切换沐沐的专属气泡2'], '十一个内置气泡');
    assert.deepEqual(board.state.bubbles.filter(b => b.on).map(b => b.id), ['luobo'], '只有萝卜专属气泡在用，别的内置气泡收纳着');
    for (const id of ['susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2']) await board.action({ action: 'delete_bubble', id });
    await assert.rejects(board.action({ action: 'delete_bubble', id: 'luobo' }), /萝卜专属气泡必须使用/);
    assert.deepEqual((await new DanmakuBoard(dir).init()).state.bubbles.map(b => b.id), ['luobo'], '删掉的内置气泡不会再冒出来，萝卜专属气泡删不掉');
    await assert.rejects(board.action({ action: 'save_bubble', bubble: { name: '没图' } }), /上传气泡图片/);
    await assert.rejects(board.action({ action: 'save_bubble', bubble: { name: '挤', image: IMAGE, box: { left: 60, right: 40 } } }), /文字区太小/);
    await assert.rejects(board.action({ action: 'save_bubble', bubble: { name: '撞口令', keyword: '切换萝卜专属气泡', image: IMAGE } }), /已经用了/);
    await board.action({ action: 'save_bubble', bubble: { name: '萝卜专属', keyword: '切换萝卜粉丝气泡', image: IMAGE } });
    await board.action({ action: 'save_bubble', bubble: { name: '舰长皮', image: IMAGE, who: 'guard' } });
    await assert.rejects(board.action({ action: 'save_bubble', bubble: { name: '萝卜专属', image: IMAGE } }), /已经用了/);
    const [, robo, captain] = board.state.bubbles;
    assert.equal(robo.on, true, '自己建的气泡默认在用');
    assert.equal(captain.keyword, '切换舰长皮');

    const viewer = { type: 'chat', uid: 9, platform: 'bilibili', user: '萝卜' };
    assert.equal(board.command({ ...viewer, text: '随便说说' }), null);
    assert.equal(board.command({ ...viewer, text: ' 切换萝卜粉丝气泡 ' }).bubble, robo.id);
    assert.equal(board.bubbleFor(viewer), robo.id);
    assert.match(board.command({ ...viewer, text: '切换舰长皮' }).text, /舰长及以上/);
    assert.equal(board.bubbleFor(viewer), robo.id);
    assert.equal(board.command({ ...viewer, guard: 3, text: '切换舰长皮' }).bubble, captain.id);
    assert.equal(board.bubbleFor({ ...viewer, guard: 3 }), captain.id);
    assert.equal(board.bubbleFor(viewer), '', '舰长过期后不再显示舰长专属气泡');
    assert.match(board.command({ ...viewer, text: '切换默认气泡' }).text, /默认/);
    assert.equal(board.bubbleFor(viewer), '');
    board.command({ type: 'chat', uid: 0, user: '游客', text: '切换萝卜粉丝气泡' });
    assert.equal(board.bubbleFor({ uid: 0, user: '游客' }), robo.id);
    await board.saving;

    const again = await new DanmakuBoard(dir).init();
    assert.equal(again.bubbleFor({ uid: 0, user: '游客' }), robo.id);
    assert.equal(again.snapshot().bubbles[1].users, 1);
    await again.action({ action: 'delete_bubble', id: robo.id });
    assert.equal(again.bubbleFor({ uid: 0, user: '游客' }), '');
    await again.action({ action: 'background', background: { image: 'https://evil.com/x.png', fit: 'custom', scale: 999 } });
    assert.equal(again.state.background.image, ''); assert.equal(again.state.background.scale, 400);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('诉诉专属气泡：老用户升级后补上并排在最前，两端固定、中段平铺的设置能存住', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [{ id: 'luobo', name: '萝卜专属气泡', keyword: '切换萝卜专属气泡', image: '/danmaku/bubbles/luobo.png' }], seeded: ['luobo'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2', 'luobo']);
    const susu = board.state.bubbles[0];
    assert.equal(susu.image, '/danmaku/bubbles/susu-v4.png'); assert.equal(susu.tile, true);
    assert.ok(susu.cap.left > susu.box.left && susu.cap.right > susu.box.right, '两端（人物、小兔子）比文字区宽，文字可以伸进两端空着的气泡');
    assert.ok(susu.cap.left + susu.cap.right < 95);
    await board.action({ action: 'bubble_on', id: 'susu', on: true });
    assert.equal(board.command({ type: 'chat', uid: 7, platform: 'douyin', user: '诉诉', text: '切换诉诉专属气泡' }).bubble, 'susu');
    await board.action({ action: 'save_bubble', bubble: { ...susu, font: 120 } });
    const again = await new DanmakuBoard(dir).init();
    assert.deepEqual(again.state.bubbles[0].cap, susu.cap); assert.equal(again.state.bubbles[0].tile, true); assert.equal(again.state.bubbles[0].font, 120);
    assert.equal(again.state.bubbles.length, 11, '删过或补过的内置气泡不会重复冒出来');
    await assert.rejects(board.action({ action: 'save_bubble', bubble: { name: '太宽', image: IMAGE, cap: { left: 60, right: 50 } } }), /两端太宽/);
    assert.ok(publicFile('/danmaku/bubbles/susu-v4.png'));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('茵茵专属气泡：老用户升级后补上，整张原样不伸缩，文字颜色 #51435f', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2', 'luobo']);
    const yinyin = board.state.bubbles[0];
    assert.equal(yinyin.image, '/danmaku/bubbles/yinyin.png'); assert.equal(yinyin.fixed, true); assert.equal(yinyin.tile, false);
    assert.equal(yinyin.color, '#51435f');
    await board.action({ action: 'bubble_on', id: 'yinyin', on: true });
    assert.equal(board.command({ type: 'chat', uid: 9, platform: 'douyin', user: '茵茵', text: '切换茵茵专属气泡' }).bubble, 'yinyin');
    await board.saving;
    await board.action({ action: 'save_bubble', bubble: { ...yinyin, color: '#123ABC' } });
    const again = await new DanmakuBoard(dir).init();
    assert.equal(again.state.bubbles[0].fixed, true); assert.equal(again.state.bubbles[0].color, '#123abc', '手填的色号存成小写');
    assert.ok(publicFile('/danmaku/bubbles/yinyin.png'));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('萌萌专属气泡：老用户升级后补上，两端人物固定、中间横格纸按字数平铺，文字只在两人中间', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu', 'yinyin', 'yinyin2'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2', 'luobo']);
    const bubble = board.state.bubbles[0];
    assert.equal(bubble.name, '萌萌专属气泡'); assert.equal(bubble.image, '/danmaku/bubbles/mengmeng.png'); assert.equal(bubble.fixed, false); assert.equal(bubble.tile, true);
    assert.ok(bubble.cap.left >= bubble.box.left && bubble.cap.right >= bubble.box.right && bubble.cap.left + bubble.cap.right < 98);
    await board.action({ action: 'bubble_on', id: 'mengmeng', on: true });
    assert.equal(board.command({ type: 'chat', uid: 9, platform: 'douyin', user: '萌萌', text: '切换萌萌专属气泡' }).bubble, 'mengmeng');
    await board.saving;
    assert.ok(publicFile('/danmaku/bubbles/mengmeng.png'));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('茵茵气泡2：老用户升级后补上，两端固定、中间蕾丝段按字数平铺伸缩', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu', 'yinyin'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2', 'luobo']);
    const bubble = board.state.bubbles[0];
    assert.equal(bubble.name, '茵茵气泡2'); assert.equal(bubble.image, '/danmaku/bubbles/yinyin2-v2.png'); assert.equal(bubble.fixed, false); assert.equal(bubble.tile, true);
    assert.ok(bubble.cap.left > bubble.box.left && bubble.cap.right > bubble.box.right, '文字可以伸进两端空着的蕾丝');
    await board.action({ action: 'bubble_on', id: 'yinyin2', on: true });
    assert.equal(board.command({ type: 'chat', uid: 9, platform: 'bilibili', user: '茵茵', text: '切换茵茵气泡2' }).bubble, 'yinyin2');
    await board.saving;
    assert.ok(publicFile('/danmaku/bubbles/yinyin2-v2.png'));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('诉诉专属气泡换了新图：老用户存的旧图自动换成新图和新切线，自己改过的口令和字号保留', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    const old = { id: 'susu', name: '诉诉专属气泡', keyword: '换诉诉', image: '/danmaku/bubbles/susu.png', ratio: 777 / 233, box: { left: 41, right: 24.5, top: 50, bottom: 13.5 }, cap: { left: 51.87, right: 39.9 }, tile: true, width: 600, font: 120, who: 'fans' };
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [old], users: { 'bilibili:1': 'susu' }, seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2'] }));
    const board = await new DanmakuBoard(dir).init();
    const susu = board.state.bubbles.find(b => b.id === 'susu');
    assert.equal(susu.image, '/danmaku/bubbles/susu-v4.png');
    assert.ok(Math.abs(susu.ratio - 577 / 163) < 0.001);
    assert.deepEqual(susu.cap, { left: 42.98, right: 45.93 });
    assert.equal(susu.keyword, '换诉诉'); assert.equal(susu.font, 120); assert.equal(susu.who, 'fans');
    assert.equal(board.bubbleFor({ uid: 1, platform: 'bilibili', medalLevel: 3 }), 'susu', '观众已经换上的气泡还在');
    // v3.8.4 的 susu-v2.png、v3.8.5 起的 susu-v3.png（骨头大的那版）也一样换成新图。
    for (const image of ['/danmaku/bubbles/susu-v2.png', '/danmaku/bubbles/susu-v3.png']) {
      await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [{ ...old, image, ratio: 622 / 200 }], seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2'] }));
      assert.equal((await new DanmakuBoard(dir).init()).state.bubbles[0].image, '/danmaku/bubbles/susu-v4.png', image);
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('绘绘的专属气泡：老用户升级后补上，能切换自动 / 短 / 长并存住，别的气泡没有切换', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['huihui', 'luobo']);
    const bubble = board.state.bubbles[0];
    assert.equal(bubble.name, '绘绘的专属气泡'); assert.equal(bubble.image, '/danmaku/bubbles/huihui.png'); assert.equal(bubble.fixed, false); assert.equal(bubble.tile, true); assert.equal(bubble.length, 'auto');
    assert.ok(bubble.cap.left > bubble.box.left && bubble.cap.right > bubble.box.right && bubble.cap.left + bubble.cap.right < 98);
    assert.ok(publicFile('/danmaku/bubbles/huihui.png'));
    await board.action({ action: 'bubble_on', id: 'huihui', on: true });
    assert.equal(board.command({ type: 'chat', uid: 9, platform: 'douyin', user: '绘绘', text: '切换绘绘的专属气泡' }).bubble, 'huihui');
    await board.saving;
    for (const length of ['short', 'long', 'auto', 'short']) {
      let pushed = null; board.once('state', state => { pushed = state; });
      await board.action({ action: 'bubble_length', id: 'huihui', length });
      assert.equal(pushed.bubbles[0].length, length, '切换后马上推给三个画面');
      assert.equal(pushed.bubbles[0].users, 1, '切换长短不影响正在用的观众');
    }
    await board.action({ action: 'save_bubble', bubble: { ...board.state.bubbles[0], font: 120 } });
    const again = await new DanmakuBoard(dir).init();
    assert.equal(again.state.bubbles[0].length, 'short', '重启后、编辑保存后都还在');
    await assert.rejects(again.action({ action: 'bubble_length', id: 'huihui', length: 'huge' }), /不能切换长短/);
    await assert.rejects(again.action({ action: 'bubble_length', id: 'nobody', length: 'long' }), /不能切换长短/);
    await again.action({ action: 'save_bubble', bubble: { id: 'mine', name: '普通', image: IMAGE } });
    assert.equal(again.state.bubbles[1].length, '');
    await assert.rejects(again.action({ action: 'bubble_length', id: 'mine', length: 'long' }), /不能切换长短/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('小企鹅专属气泡：老用户升级后补上，仓鼠和右端圆头固定、中间长条拉长，口令能切换', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['xiaoqie', 'luobo']);
    const bubble = board.state.bubbles[0];
    assert.equal(bubble.name, '小企鹅专属气泡'); assert.equal(bubble.image, '/danmaku/bubbles/xiaoqie.png');
    assert.equal(bubble.fixed, false); assert.equal(bubble.tile, false); assert.equal(bubble.length, '');
    assert.ok(bubble.cap.left > bubble.box.left && bubble.cap.right > bubble.box.right && bubble.cap.left + bubble.cap.right < 98);
    assert.ok(publicFile('/danmaku/bubbles/xiaoqie.png'));
    await board.action({ action: 'bubble_on', id: 'xiaoqie', on: true });
    assert.equal(board.command({ type: 'chat', uid: 10, platform: 'douyin', user: '小企鹅', text: '切换小企鹅专属气泡' }).bubble, 'xiaoqie');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('小糖专属气泡：老用户升级后补上，人物和右端蝴蝶结固定、中间长条拉长，能切换长短，口令能切换', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'anlan', 'angel-bunny', 'mumu2'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['xiaotang', 'luobo']);
    const bubble = board.state.bubbles[0];
    assert.equal(bubble.name, '小糖专属气泡'); assert.equal(bubble.image, '/danmaku/bubbles/xiaotang.png');
    assert.equal(bubble.fixed, false); assert.equal(bubble.tile, false); assert.equal(bubble.length, 'auto');
    assert.ok(bubble.cap.left >= bubble.box.left && bubble.cap.right > bubble.box.right && bubble.cap.left + bubble.cap.right < 98);
    assert.ok(publicFile('/danmaku/bubbles/xiaotang.png'));
    await board.action({ action: 'bubble_on', id: 'xiaotang', on: true });
    assert.equal(board.command({ type: 'chat', uid: 11, platform: 'bilibili', user: '小糖', text: '切换小糖专属气泡' }).bubble, 'xiaotang');
    await board.action({ action: 'bubble_length', id: 'xiaotang', length: 'long' });
    assert.equal((await new DanmakuBoard(dir).init()).state.bubbles[0].length, 'long');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('安澜专属气泡：老用户升级后补上，人物和右端牡丹固定、中间花布框拉长，能切换长短，口令能切换，和别的气泡一样高', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'angel-bunny', 'mumu2'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['anlan', 'luobo']);
    const bubble = board.state.bubbles[0];
    assert.equal(bubble.name, '安澜专属气泡'); assert.equal(bubble.image, '/danmaku/bubbles/anlan.png');
    assert.equal(bubble.fixed, false); assert.equal(bubble.tile, false); assert.equal(bubble.length, 'auto');
    assert.ok(bubble.cap.left >= bubble.box.left && bubble.cap.right > bubble.box.right && bubble.cap.left + bubble.cap.right < 98);
    // 气泡高度 = 一行字高 ÷ 文字区占的比例：和小糖、萝卜这些差不多，整只气泡看起来一样大。
    const share = b => (100 - b.box.top - b.box.bottom) / 100;
    const fresh = await new DanmakuBoard(path.join(dir, 'fresh')).init();
    for (const other of ['/danmaku/bubbles/xiaotang.png', '/danmaku/bubbles/luobo.png']) {
      const def = fresh.state.bubbles.find(b => b.image === other);
      assert.ok(Math.abs(share(bubble) - share(def)) < 0.03, other);
    }
    assert.ok(publicFile('/danmaku/bubbles/anlan.png'));
    await board.action({ action: 'bubble_on', id: 'anlan', on: true });
    assert.equal(board.command({ type: 'chat', uid: 12, platform: 'douyin', user: '安澜', text: '切换安澜专属气泡' }).bubble, 'anlan');
    await board.saving;
    await board.action({ action: 'bubble_length', id: 'anlan', length: 'short' });
    assert.equal((await new DanmakuBoard(dir).init()).state.bubbles[0].length, 'short');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('沐沐的专属气泡：老用户升级后补上；长短两张图整张原样显示、一样高，能切换长短，口令能切换；换图时短款跟着去掉', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['angel-bunny', 'mumu2', 'luobo']);
    const bubble = board.state.bubbles[0];
    assert.equal(bubble.name, '沐沐的专属气泡'); assert.equal(bubble.image, '/danmaku/bubbles/angel-bunny.png');
    assert.equal(bubble.fixed, true); assert.equal(bubble.length, 'auto'); assert.equal(bubble.color, '#7a3a52');
    assert.equal(bubble.short.image, '/danmaku/bubbles/angel-bunny-short.png');
    assert.ok(bubble.short.ratio < bubble.ratio, '短款比长款窄');
    assert.equal(bubble.short.box.top + bubble.short.box.bottom, bubble.box.top + bubble.box.bottom, '上下留白一样，两款一样高');
    for (const file of [bubble.image, bubble.short.image]) assert.ok(publicFile(file), file);
    await board.action({ action: 'bubble_on', id: 'angel-bunny', on: true });
    assert.equal(board.command({ type: 'chat', uid: 13, platform: 'bilibili', user: '沐沐', text: '切换沐沐的专属气泡' }).bubble, 'angel-bunny');
    await board.saving;
    await board.action({ action: 'bubble_length', id: 'angel-bunny', length: 'short' });
    const again = (await new DanmakuBoard(dir).init()).state.bubbles[0];
    assert.equal(again.length, 'short'); assert.deepEqual(again.short, bubble.short, '短款存盘后还在');
    // 短款只给整张原样显示的气泡；乱填的图片地址不收
    assert.equal(bubbleOf({ ...bubble, fixed: false }).short, undefined);
    assert.equal(bubbleOf({ ...bubble, short: { ...bubble.short, image: 'https://evil.example/x.png' } }).short, undefined);
    // 字靠左排；靠左也只给整张原样显示的气泡
    assert.equal(bubble.align, 'left');
    assert.equal(bubbleOf({ ...bubble, fixed: false }).align, undefined);
    assert.equal(bubbleOf({ ...bubble, align: 'middle' }).align, undefined);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('专属气泡可以选字体（本机字体），存盘后还在，乱填的字体名不收', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-danmaku-font-'));
  try {
    const board = await new DanmakuBoard(dir).init();
    assert.equal(board.state.bubbles[0].family, '', '内置气泡默认不换字体');
    const first = board.state.bubbles[0];
    await board.action({ action: 'save_bubble', bubble: { ...first, family: '  Microsoft   YaHei ' } });
    assert.equal(board.state.bubbles.find(b => b.id === first.id).family, 'Microsoft YaHei');
    await board.saving;
    assert.equal((await new DanmakuBoard(dir).init()).state.bubbles.find(b => b.id === first.id).family, 'Microsoft YaHei', '重启后记得');
    await assert.rejects(board.action({ action: 'save_bubble', bubble: { ...first, family: 'x"; } body { color: red' } }), /字体/);
    await board.action({ action: 'save_bubble', bubble: { ...first, family: '' } });
    assert.equal(board.state.bubbles.find(b => b.id === first.id).family, '');
    await board.saving;
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('沐沐的专属气泡2：老用户升级后补上，小女孩和右端蝴蝶结爱心固定、中间长条按字数拉长，能切换长短，两个沐沐的口令各换各的', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    await fs.writeFile(path.join(dir, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [], seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny'] }));
    const board = await new DanmakuBoard(dir).init();
    assert.deepEqual(board.state.bubbles.map(b => b.id), ['mumu2', 'luobo']);
    const bubble = board.state.bubbles[0];
    assert.equal(bubble.name, '沐沐的专属气泡2'); assert.equal(bubble.image, '/danmaku/bubbles/mumu2.png'); assert.equal(bubble.color, '#7a3a52');
    assert.equal(bubble.fixed, false); assert.equal(bubble.tile, false); assert.equal(bubble.length, 'auto');
    assert.ok(bubble.cap.left >= bubble.box.left && bubble.cap.right >= bubble.box.right && bubble.cap.left + bubble.cap.right < 98);
    assert.ok(publicFile('/danmaku/bubbles/mumu2.png'));
    await board.action({ action: 'bubble_on', id: 'mumu2', on: true });
    assert.equal(board.command({ type: 'chat', uid: 14, platform: 'bilibili', user: '沐沐', text: '切换沐沐的专属气泡2' }).bubble, 'mumu2');
    await board.action({ action: 'bubble_length', id: 'mumu2', length: 'short' });
    assert.equal((await new DanmakuBoard(dir).init()).state.bubbles[0].length, 'short');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
  const all = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    const board = await new DanmakuBoard(all).init();
    await board.action({ action: 'bubble_on', id: 'angel-bunny', on: true });
    assert.equal(board.command({ type: 'chat', uid: 15, platform: 'bilibili', user: '沐沐', text: '切换沐沐的专属气泡' }).bubble, 'angel-bunny');
    await board.action({ action: 'bubble_on', id: 'mumu2', on: true });
    assert.equal(board.command({ type: 'chat', uid: 15, platform: 'bilibili', user: '沐沐', text: '切换沐沐的专属气泡2' }).bubble, 'mumu2');
    await board.saving;
  } finally { await fs.rm(all, { recursive: true, force: true }); }
});

test('气泡收纳：新装只有萝卜专属气泡在用；收起来口令不管用、在用的观众先用默认气泡，再打开就恢复；萝卜专属气泡收不起来；老用户的气泡保持在用', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    const board = await new DanmakuBoard(dir).init();
    const snap = board.snapshot().bubbles;
    assert.equal(snap.find(b => b.id === 'luobo').locked, true); assert.equal(snap.find(b => b.id === 'susu').locked, false);
    const fan = { type: 'chat', uid: 21, platform: 'bilibili', user: '诉诉' };
    assert.equal(board.command({ ...fan, text: '切换诉诉专属气泡' }), null, '收纳着的气泡口令当普通弹幕');
    await board.action({ action: 'bubble_on', id: 'susu', on: true });
    assert.equal(board.command({ ...fan, text: '切换诉诉专属气泡' }).bubble, 'susu');
    await board.action({ action: 'bubble_on', id: 'susu', on: false });
    assert.equal(board.bubbleFor(fan), '', '收起来以后先用默认气泡');
    assert.equal((await new DanmakuBoard(dir).init()).state.bubbles.find(b => b.id === 'susu').on, false, '收纳存盘后还在');
    await board.action({ action: 'bubble_on', id: 'susu', on: true });
    assert.equal(board.bubbleFor(fan), 'susu', '再打开就恢复');
    // 编辑时没带开关：保持原样
    await board.action({ action: 'bubble_on', id: 'yinyin', on: true });
    const { on, ...yinyin } = board.state.bubbles.find(b => b.id === 'yinyin');
    await board.action({ action: 'save_bubble', bubble: { ...yinyin, font: 110 } });
    assert.equal(board.state.bubbles.find(b => b.id === 'yinyin').on, true);
    // 萝卜专属气泡：收不起来，存的数据里写了 false 也照样在用
    await assert.rejects(board.action({ action: 'bubble_on', id: 'luobo', on: false }), /萝卜专属气泡必须使用/);
    assert.equal(bubbleOf({ id: 'luobo', name: '萝卜专属气泡', image: '/danmaku/bubbles/luobo.png', on: false }).on, true);
    assert.equal(board.command({ type: 'chat', uid: 22, platform: 'bilibili', user: '萝卜', text: '切换萝卜专属气泡' }).bubble, 'luobo');
    await board.saving;
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
  const old = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-danmaku-'));
  try {
    // 老版本存的气泡没有开关：都保持在用，观众不受影响
    await fs.writeFile(path.join(old, 'danmaku.json'), JSON.stringify({ version: 1, bubbles: [{ id: 'susu', name: '诉诉专属气泡', keyword: '切换诉诉专属气泡', image: '/danmaku/bubbles/susu-v4.png' }], users: { 'bilibili:1': 'susu' }, seeded: ['luobo', 'susu', 'yinyin', 'yinyin2', 'mengmeng', 'huihui', 'xiaoqie', 'xiaotang', 'anlan', 'angel-bunny', 'mumu2'] }));
    const board = await new DanmakuBoard(old).init();
    assert.deepEqual(board.state.bubbles.map(b => [b.id, b.on]), [['susu', true], ['luobo', true]]);
    assert.equal(board.bubbleFor({ uid: 1, platform: 'bilibili' }), 'susu');
  } finally { await fs.rm(old, { recursive: true, force: true }); }
});
