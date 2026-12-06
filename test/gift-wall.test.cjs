const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { GiftWall, normalizeSettings, DEFAULTS } = require('../lib/gift-wall.cjs');
const { GiftSnapshot } = require('../lib/gift-snapshot.cjs');
const L = require('../lib/license.cjs');

const PNG = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]).toString('base64');
const GIFTS = [{ id: 31036, name: '小花花', price: 100, icon: 'https://i0.hdslb.com/bfs/live/flower.png' }, { id: 31164, name: '粉丝团灯牌', price: 1000, icon: '' }];
async function wall(t, extra = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gift-wall-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  const clock = { t: 1_700_000_000_000 };
  const valueOf = event => GiftSnapshot.prototype.valueOf.call({ platform: () => 'bilibili', gifts: () => GIFTS }, event);
  const w = await new GiftWall(dir, { gifts: () => GIFTS, valueOf, now: () => clock.t, defaultFolder: path.join(dir, 'pics'), ...extra }).init();
  return { w, dir, clock };
}
const gift = (over = {}) => ({ type: 'gift', user: '萝卜头', uid: 7, face: 'https://i0.hdslb.com/bfs/face/a.jpg', giftId: 31036, giftName: '小花花', count: 1, giftPrice: 100, guard: 3, transactionId: crypto.randomUUID(), ...over });

test('礼物墙：礼物变成记录，算出金额、头像、礼物图、大航海', async t => {
  const { w } = await wall(t);
  const sent = [];
  w.on('gift', rec => sent.push(rec));
  const rec = w.receive(gift({ count: 10 }));
  assert.equal(rec.user, '萝卜头'); assert.equal(rec.gift, '小花花'); assert.equal(rec.count, 10);
  assert.equal(rec.yuan, 1); assert.equal(rec.guard, 3); assert.equal(rec.action, '投喂');
  assert.equal(rec.face, 'https://i0.hdslb.com/bfs/face/a.jpg');
  assert.equal(rec.iconUrl, 'https://i0.hdslb.com/bfs/live/flower.png');
  assert.deepEqual(sent[0].add, { count: 10, yuan: 1 });
  // 弹幕、重复的同一笔礼物不算
  assert.equal(w.receive({ type: 'chat', text: 'hi' }), null);
  const again = gift(); w.receive(again); assert.equal(w.receive(again), null);
  // 上舰：没有礼物图，用表情；动作是「开通了」
  const guard = w.receive({ type: 'gift', user: '晚风', uid: 9, guardName: '提督', guard: 2, guardPrice: 1998000, count: 1 });
  assert.equal(guard.action, '开通了'); assert.equal(guard.yuan, 1998); assert.equal(guard.icon, '🛳️'); assert.equal(guard.iconUrl, undefined);
  // 盲盒：记下盒子名字
  const blind = w.receive(gift({ uid: 11, user: '小企鹅', blindGiftName: '心动盲盒', blindGiftPrice: 15000 }));
  assert.equal(blind.blind, '心动盲盒'); assert.equal(blind.yuan, 15);
});

test('礼物墙：5 秒内连刷合并成一条，id 不变、数量和金额累加，特效只按新送的那一下', async t => {
  const { w, clock } = await wall(t);
  const sent = [];
  w.on('gift', rec => sent.push(rec));
  const first = w.receive(gift({ count: 1 }));
  clock.t += 3000;
  const second = w.receive(gift({ count: 2 }));
  assert.equal(second.id, first.id); assert.equal(second.count, 3); assert.equal(second.yuan, 0.3);
  assert.deepEqual(sent[1].add, { count: 2, yuan: 0.2 });
  assert.equal(w.records.length, 1);
  clock.t += 6000;
  const third = w.receive(gift());
  assert.notEqual(third.id, first.id); assert.equal(w.records.length, 2);
  // 别人送同一个礼物不合并
  assert.notEqual(w.receive(gift({ uid: 99, user: '别人' })).id, third.id);
});

test('礼物墙：卡片图按日期存，同一条同一个数量只存一次，连刷后换成新图', async t => {
  const { w, dir, clock } = await wall(t);
  const rec = w.receive(gift());
  const one = await w.saveImage({ id: rec.id, count: 1, png: PNG });
  assert.ok(one.file.startsWith(path.join(dir, 'pics')));
  assert.match(path.basename(one.file), /_萝卜头_小花花x1_0\.1元\.png$/);
  assert.equal((await w.saveImage({ id: rec.id, count: 1, png: PNG })).skipped, 'saved');
  // 数量不对（已经连刷了）不存
  clock.t += 1000; w.receive(gift());
  assert.equal((await w.saveImage({ id: rec.id, count: 1, png: PNG })).skipped, 'stale');
  const two = await w.saveImage({ id: rec.id, count: 2, png: PNG });
  await assert.rejects(fs.access(one.file));
  await fs.access(two.file);
  assert.equal((await w.saveImage({ id: rec.id, count: 3, png: PNG })).skipped, 'stale');
  // 不是 PNG 不收
  const other = w.receive(gift({ uid: 2, user: '别人' }));
  await assert.rejects(w.saveImage({ id: other.id, count: 1, png: 'data:image/png;base64,AAAA' }), /无效/);
  // 关掉自动存图就不存
  await w.configure({ record: { save: false } });
  assert.equal((await w.saveImage({ id: other.id, count: 1, png: PNG })).skipped, 'off');
});

test('礼物墙：设置只收认识的、范围内的值', async t => {
  const { w } = await wall(t);
  const s = await w.configure({ record: { showAvatar: false, max: 5 }, fx: { rise: { speed: 2.5, twitch: 0 }, fireworks: { min: 520 } } });
  assert.equal(s.settings.record.showAvatar, false); assert.equal(s.settings.record.max, 5);
  assert.equal(s.settings.fx.rise.speed, 2.5); assert.equal(s.settings.fx.rise.twitch, 0); assert.equal(s.settings.fx.rise.sway, 1);
  assert.equal(s.settings.fx.fireworks.min, 520);
  await assert.rejects(w.configure({ fx: { rise: { speed: 9 } } }), /超出范围/);
  await assert.rejects(w.configure({ record: { max: 2.5 } }), /超出范围/);
  await assert.rejects(w.configure({ record: { showAvatar: 'yes' } }), /无效/);
  await assert.rejects(w.configure({ folder: 'relative/path' }), /文件夹无效/);
  assert.deepEqual(normalizeSettings({}), DEFAULTS);
  // 重启后设置和记录还在
  w.receive(gift());
  await w.save();
  const again = await new GiftWall(path.dirname(w.file)).init();
  assert.equal(again.settings.fx.rise.speed, 2.5); assert.equal(again.records.length, 1);
});

test('礼物墙：默认上锁，激活码带了 gift_wall（或全部功能）才能用；收费清单是空的也锁', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), priv = privateKey.export({ format: 'pem', type: 'pkcs8' });
  const machine = L.formatMachine('gift-wall-test');
  const store = { data: null, load: async () => store.data, save: async d => { store.data = d; } };
  const m = await new L.LicenseManager({ publicKey: pub, machine, store, defaultPolicy: L.signPolicy({ app: 'xiaoluobo-license-policy', paid: [], revoked: [], updated: 1 }, priv), fetchImpl: async () => ({ status: 404, ok: false, headers: { get: () => null } }) }).init();
  assert.equal(m.allows('gift_wall'), false);
  assert.equal(m.allows('noodle'), true);
  assert.ok(m.snapshot().paid.includes('gift_wall'));
  assert.ok(m.snapshot().locked.includes('gift_wall'));
  assert.ok(L.LICENSE_FEATURES.some(f => f.id === 'gift_wall'));
  const sign = features => L.signLicense({ id: 'lic_' + crypto.randomBytes(4).toString('hex'), customer: '客户', machine, features, expires: null, issued: '2026-12-06' }, priv);
  await m.activate(sign(['robot']));
  assert.equal(m.allows('gift_wall'), false);
  await m.activate(sign(['gift_wall']));
  assert.equal(m.allows('gift_wall'), true);
  await m.activate(sign(['*']));
  assert.equal(m.allows('gift_wall'), true);
});

test('礼物墙：试试用礼物库里的礼物——名字、单价、礼物图都按礼物库；找不到就报错', async t => {
  const { w } = await wall(t, { iconOf: g => `/api/gifts/${g.id}/image` });
  const rec = w.demo({ giftId: 31036, count: 10, user: '萝卜头' });
  assert.equal(rec.gift, '小花花'); assert.equal(rec.yuan, 1); assert.equal(rec.iconUrl, '/api/gifts/31036/image'); assert.equal(rec.icon, undefined); assert.equal(rec.demo, true);
  const box = w.demo({ giftId: 31036, blind: '心动盲盒', user: '小企鹅' });
  assert.equal(box.blind, '心动盲盒'); assert.equal(box.gift, '小花花');
  assert.throws(() => w.demo({ giftId: 999 }), /礼物库里没有/);
  assert.deepEqual(w.demoGift({ giftId: 31036 }), { gift: '小花花', yuan: 0.1, iconUrl: '/api/gifts/31036/image' });
  // 开通舰长没有礼物图，用表情
  const guard = w.demo({ gift: '舰长', icon: '⚓', yuan: 138, guard: 3, guardBuy: true });
  assert.equal(guard.icon, '⚓'); assert.equal(guard.action, '开通了'); assert.equal(guard.yuan, 138);
  // 真礼物也用礼物库的图
  assert.equal(w.receive(gift()).iconUrl, '/api/gifts/31036/image');
});
