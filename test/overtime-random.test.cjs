const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { OvertimeMachine, normalizeConfig, rollTogether } = require('../lib/overtime.cjs');

const both = { gift_name:'命运骰', gift_id:10, operation:'random_both', value:-30, value_max:30 };
const config = { initial_text:'100000', time_unit:'分钟', clear_lock_default_unlocked:true, gift_rules:[both] };
const seq = list => { let i = 0; return () => list[Math.min(i++, list.length - 1)]; };

test('随机加减「先判断加减」：先抽方向，再按这个方向每份各抽', () => {
  assert.equal(normalizeConfig(config).random_mode, 'each', '默认不改老规矩：每份单独抽');
  assert.throws(() => normalizeConfig({ ...config, random_mode:'odd' }), /计算方式无效/);
  assert.equal(rollTogether(both, 10, seq([.9999, 0])), 10n, '先抽到加，10 份都在 1～30 里抽');
  assert.equal(rollTogether(both, 10, seq([0, .9999])), -10n, '先抽到减，10 份都在 -30～-1 里抽');
  assert.equal(rollTogether(both, 10, seq([30 / 61])), 0n, '方向抽到 0 就不变');
  assert.equal(rollTogether({ ...both, value:5, value_max:9 }, 2, seq([0])), 10n, '全是正数的范围照常加');
});

test('随机加减「先判断加减」：一笔礼物不会又加又减，有时整笔加、有时整笔减', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-overtime-random-'));
  t.after(() => fs.rm(dir, { recursive:true, force:true }));
  const machine = await new OvertimeMachine(dir, { seedDir:dir, clock:() => 0 }).init();
  await machine.action({ action:'configure', config:{ ...config, random_mode:'together' } });
  assert.equal(machine.state.config.random_mode, 'together');
  await machine.action({ action:'start' });
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const start = BigInt(machine.snapshot().remaining);
    await machine.receive({ type:'gift', giftId:10, uid:1, user:'观众', count:10 });
    const change = BigInt(machine.snapshot().remaining) - start;
    const { added, reduced } = machine.state.history[0];
    assert.ok(added === '0' || reduced === '0', '一笔里不会又加又减');
    // 减到 0 就停（倒计时不会变负），那一笔只减了剩下的那点，不算
    if (change && machine.snapshot().remaining !== '0') assert.ok(change * (change > 0n ? 1n : -1n) >= 600n && change * (change > 0n ? 1n : -1n) <= 18000n, `一起变了 ${change} 秒`);
    seen.add(change > 0n ? '+' : change < 0n ? '-' : '0');
  }
  assert.ok(seen.has('+') && seen.has('-'), JSON.stringify([...seen]));
  const reload = await new OvertimeMachine(dir, { seedDir:dir }).init();
  assert.equal(reload.state.config.random_mode, 'together', '重启后记得');
});
