const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { OvertimeMachine } = require('../lib/overtime.cjs');
const { atomicJson } = require('../lib/services.cjs');
const { startServer } = require('../server.cjs');

// 盲盒：心动盲盒开出加班花。盲盒本身和开出的礼物算两个礼物，各按自己的规则结算。
const config = { initial_text:'60', time_unit:'分钟', clear_lock_default_unlocked:true, gift_rules:[
  { gift_name:'加班花', gift_id:1, operation:'add', value:30 },
  { gift_name:'心动盲盒', gift_id:32251, operation:'add', value:10 },
  { gift_name:'至尊盲盒', gift_id:0, operation:'subtract', value:5 }
] };
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'luobo-overtime-blind-'));
  t.after(() => fs.rm(dir,{ recursive:true, force:true }));
  await atomicJson(path.join(dir,'seed','overtime.json'), config);
  return { dir };
}

test('盲盒算两个礼物：盲盒和开出的礼物各自结算，去重分开，只配了一边也认', async t => {
  const { dir } = await fixture(t);
  const machine = await new OvertimeMachine(dir,{ seedDir:path.join(dir,'seed'), clock:() => 0 }).init();
  await machine.action({ action:'start' });
  const box = { type:'gift', uid:7, user:'开盒的', giftId:1, giftName:'加班花', count:2, blindGiftId:32251, blindGiftName:'心动盲盒', transactionId:'t1' };
  await machine.receive(box);
  // 60 分钟 + 加班花 30×2 + 心动盲盒 10×2
  assert.equal(machine.remaining(),(60n + 60n + 20n) * 60n);
  assert.deepEqual(machine.state.history.map(item => item.gift_name).sort(),['加班花','心动盲盒']);
  assert.equal(machine.state.people.length,1); assert.equal(machine.state.people[0].added,String(80n * 60n));
  // 同一笔再推一次不重复算
  await machine.receive(box); assert.equal(machine.remaining(),140n * 60n);
  // 开出的礼物没配规则：只算盲盒（按别名也认）
  await machine.receive({ ...box, giftId:99, giftName:'小花花', count:1, blindGiftId:5, blindGiftAliases:[32251], transactionId:'t2' });
  assert.equal(machine.remaining(),150n * 60n);
  // 按名字配的盲盒规则，抖音没 ID 也认
  await machine.receive({ ...box, giftId:99, giftName:'小花花', count:1, blindGiftId:0, blindGiftName:'至尊盲盒', transactionId:'t3' });
  assert.equal(machine.remaining(),145n * 60n);
  // 普通礼物不受影响
  await machine.receive({ type:'gift', uid:8, user:'普通', giftId:1, giftName:'加班花', count:1, transactionId:'t4' });
  assert.equal(machine.remaining(),175n * 60n);
  assert.equal(machine.state.history.length,5);
});

test('直播连接：B站盲盒礼物消息里的盲盒 ID 传到加班机，礼物库按名字补 ID', async t => {
  const { dir } = await fixture(t);
  await atomicJson(path.join(dir,'seed','gifts.json'),{ list:[{ id:1, name:'加班花', price:100, icon:'' },{ id:32251, name:'心动盲盒', price:1500, icon:'' }], updatedAt:null });
  const runtime = await startServer({ featuresOn:true, dataDir:path.join(dir,'runtime'), seedDir:path.join(dir,'seed') });
  try {
    const post = input => fetch(runtime.url+'/api/overtime/action',{ method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(input) });
    assert.equal((await post({ action:'start' })).status,200);
    const remaining = async () => BigInt((await (await fetch(runtime.url+'/api/overtime/state')).json()).remaining);
    const settle = async expected => { for (let i = 0; i < 50 && await remaining() !== expected; i++) await new Promise(r => setTimeout(r,20)); assert.equal(await remaining(),expected); };
    runtime.services.liveMessage({ cmd:'SEND_GIFT', data:{ uname:'开盒的', uid:7, giftId:1, giftName:'加班花', num:1, tid:'live-1', blind_gift:{ original_gift_id:32251, original_gift_name:'心动盲盒', original_gift_price:1500 } } });
    await settle((60n + 30n + 10n) * 60n);
    // 抖音那样只带盲盒名字：到礼物库按名字找 ID
    runtime.services.addGift({ user:'开盒的', uid:7, giftId:1, giftName:'加班花', count:1, transactionId:'live-2', blindGiftName:'心动盲盒' });
    await settle(140n * 60n);
  } finally { await runtime.close(); }
});
