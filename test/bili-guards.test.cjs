const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ConsoleServices } = require('../lib/services.cjs');

// B站送礼（尤其新版 SEND_GIFT_V2）常常不带大航海身份：用弹幕、进场特效、大航海名单记下的身份补上。
async function fixture(t, pages = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-guards-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  const asked = [];
  const requestImpl = async url => {
    asked.push(url);
    const page = Number(new URL(url).searchParams.get('page'));
    return { body: Buffer.from(JSON.stringify({ code: 0, data: pages[page] || { info: { page: 1 }, list: [], top3: [] } })), headers: {} };
  };
  const services = await new ConsoleServices({ dataDir: dir, seedDir: dir, requestImpl }).init();
  services.state.live = { status: 'connected', roomId: 100, anchorUid: 200 };
  const gifts = [];
  services.on('event', event => { if (event.type === 'gift') gifts.push(event); });
  const gift = (uid, extra = {}) => services.liveMessage({ cmd: 'SEND_GIFT', data: { uname: '观众' + uid, uid, giftId: 1, giftName: '小花花', num: 1, price: 100, guard_level: 0, tid: 't' + Math.random(), ...extra } });
  return { services, gifts, gift, asked };
}

test('弹幕带的大航海身份记下来，之后送礼没带身份也用上；弹幕说不是了就改回来', async t => {
  const { services, gifts, gift } = await fixture(t);
  services.guardsLoadedAt = Date.now();
  services.liveMessage({ cmd: 'DANMU_MSG', info: [[], '晚上好', [7, '萝卜绘饭'], [], [], [], [], 2] });
  gift(7);
  assert.equal(gifts.at(-1).guard, 2, '提督送礼套提督');
  gift(8);
  assert.equal(gifts.at(-1).guard, undefined, '不认识的人还是普通观众');
  gift(7, { guard_level: 3 });
  assert.equal(gifts.at(-1).guard, 3, '送礼消息自己带了身份就用自己的');
  services.liveMessage({ cmd: 'DANMU_MSG', info: [[], '掉船了', [7, '萝卜绘饭'], [], [], [], [], 0] });
  gift(7);
  assert.equal(gifts.at(-1).guard, undefined, '弹幕说已经不是大航海了');
  services.liveMessage({ cmd: 'ENTRY_EFFECT', data: { uid: 9, privilege_type: 1 } });
  gift(9);
  assert.equal(gifts.at(-1).guard, 1, '总督进场特效也记下');
});

test('连上直播间读一遍大航海名单（翻页），之后送礼按名单给身份；同一身份反复出现不重复记', async t => {
  const { services, gifts, gift, asked } = await fixture(t, {
    1: { info: { page: 2 }, top3: [{ uid: 11, guard_level: 1 }], list: [{ uid: 12, guard_level: 2 }] },
    2: { info: { page: 2 }, list: [{ uid: 13, guard_level: 3 }, { uid: 0, guard_level: 3 }, { uid: 14, guard_level: 9 }] },
  });
  assert.equal(await services.loadGuards(), 3);
  assert.equal(asked.length, 2); assert.match(asked[0], /guardTab\/topList\?roomid=100&page=1&ruid=200/);
  for (const uid of [11, 12, 13]) gift(uid);
  assert.deepEqual(gifts.map(g => g.guard), [1, 2, 3]);
  const before = [...services.guards.keys()];
  for (let i = 0; i < 50; i++) services.rememberGuard(11, 1);
  assert.deepEqual([...services.guards.keys()], before, '身份没变就不动小本子');
  gift(99);
  assert.equal(asked.length, 2, '刚读过名单，不认识的人送礼也不马上重读');
  services.guardsLoadedAt = Date.now() - 11 * 60_000;
  gift(99); await new Promise(r => setTimeout(r, 20));
  assert.equal(asked.length, 4, '超过 10 分钟，遇到不认识的人送礼才再读一遍');
});
