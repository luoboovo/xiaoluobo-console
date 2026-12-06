// 授权助手电脑版 ⇄ 手机版同步（lib/license-sync.cjs）+ 手机版的兑换码（license-core.js 的 redeem）和电脑版一样。
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const S = require('../lib/license-sync.cjs');
const R = require('../lib/redeem.cjs');
const L = require('../lib/license.cjs');
const XLBCore = require('../tools/license/android/web/license-core.js');

const seedOf = () => crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(16);
const SEED = seedOf();
const rec = (id, over = {}) => ({ id, customer: id, machine: 'XLB-0000-0000-0000-0000', features: ['robot'], expires: null, issued: '2026-12-06', code: `XLB1.${id}.sig`, revoked: false, created: 1000, ...over });
const batch = (id, over = {}) => ({ app: R.BATCH_APP, v: 1, id, features: ['gift_wall'], days: 30, expires: null, customer: '', created: 2000, disabled: false, resets: {}, hashes: ['a'.repeat(64)], codes: [`${id}-AAAAA-BBBBB-CCCCC`], ...over });

test('同步：加密后能解开，换一把私钥解不开，内容看不出来', async () => {
  const data = S.merge({ records: [rec('lic_aaaaaa')], batches: [batch('ABCDE')] }, {});
  const doc = await S.seal(data, SEED);
  assert.equal(doc.app, S.APP);
  assert.ok(!Buffer.from(doc.data, 'base64').toString('latin1').includes('lic_aaaaaa'));
  assert.deepEqual(await S.open(doc, SEED), S.clean(data));
  await assert.rejects(S.open(doc, seedOf()), /解不开/);
  await assert.rejects(S.open({ ...doc, data: doc.data.slice(0, -8) + 'AAAAAAA=' }, SEED), /解不开/);
  await assert.rejects(S.open({ app: 'x' }, SEED), /格式不对/);
});

test('同步：合并时新改的赢，删掉的不回来，解绑和停用名单两边都留', () => {
  const phone = { records: [rec('lic_aaaaaa', { revoked: true, changed: 5000 }), rec('lic_bbbbbb')], batches: [batch('ABCDE', { resets: { ['1'.repeat(32)]: 10 } })], redeemRevoked: ['rd-1'], draft: { paid: ['robot'], updated: 9 } };
  const pc = { records: [rec('lic_aaaaaa'), rec('lic_cccccc', { created: 3000 })], batches: [batch('ABCDE', { disabled: true, changed: 4000, resets: { ['2'.repeat(32)]: 20 } }), batch('FGHJK', { created: 1 })], redeemRevoked: ['rd-2'], deleted: { lic_bbbbbb: 2000 }, draft: { paid: [], updated: 5 }, redeem: { app: 'xiaoluobo-redeem', url: 'https://x', updated: 1 } };
  const merged = S.merge(phone, pc);
  assert.deepEqual(merged.records.map(r => r.id), ['lic_cccccc', 'lic_aaaaaa']);
  assert.equal(merged.records.find(r => r.id === 'lic_aaaaaa').revoked, true);
  const b = merged.batches.find(x => x.id === 'ABCDE');
  assert.equal(b.disabled, true);
  assert.deepEqual(b.resets, { ['1'.repeat(32)]: 10, ['2'.repeat(32)]: 20 });
  assert.deepEqual(b.codes, ['ABCDE-AAAAA-BBBBB-CCCCC']);
  assert.deepEqual(merged.batches.map(x => x.id), ['ABCDE', 'FGHJK']);
  assert.deepEqual(merged.redeemRevoked, ['rd-1', 'rd-2']);
  assert.deepEqual(merged.draft, { paid: ['robot'], updated: 9 });
  assert.equal(merged.redeem.url, 'https://x');
  assert.deepEqual(S.merge(pc, phone), merged, '谁先谁后结果一样');
  assert.deepEqual(S.merge(merged, merged), merged);
});

test('同步：电脑和手机各改各的，来回同步一次后两边一模一样', async () => {
  let cloud = null, uploads = 0;
  const device = initial => {
    let data = initial;
    return {
      get: () => data,
      sync: () => S.syncOnce({ seed: SEED, readLocal: () => data, writeLocal: next => { data = next; },
        fetchRemote: async () => cloud && JSON.parse(cloud), putRemote: async body => { cloud = body; uploads++; } }),
    };
  };
  const pc = device({ records: [rec('lic_pc0001')], batches: [batch('PCPCP')], redeemRevoked: [], deleted: {}, draft: null, redeem: null });
  const phone = device({ records: [rec('lic_ph0001', { created: 1500 })], batches: [], redeemRevoked: ['rd-x'], deleted: {}, draft: null, redeem: null });
  const first = await pc.sync();
  assert.equal(first.pushed, true);
  const second = await phone.sync();
  assert.equal(second.pulled, true); assert.equal(second.pushed, true);
  const third = await pc.sync();
  assert.equal(third.pulled, true); assert.equal(third.pushed, false);
  assert.deepEqual(pc.get(), phone.get());
  assert.deepEqual(pc.get().records.map(r => r.id), ['lic_ph0001', 'lic_pc0001']);
  assert.equal(uploads, 2);
  const again = await phone.sync();
  assert.equal(again.pulled, false); assert.equal(again.pushed, false);
  // 腾讯云上的是乱码
  assert.ok(!cloud.includes('lic_pc0001'));
});

test('手机版兑换码：和电脑版 lib/redeem.cjs 算出来一样，生成的批次电脑版和云函数认', async () => {
  const core = XLBCore({ features: L.LICENSE_FEATURES, publicKey: require('../lib/license-key.cjs').LICENSE_PUBLIC_KEY });
  const P = core.redeem;
  for (const text of ['0hmmz wmx6j 3eof3 cg1vb', 'ABCDE-FGHJK-MNPQR-STVWX', 'lilio-00000-11111-22222']) {
    assert.equal(P.normalizeCode(text), R.normalizeCode(text));
    assert.equal(await P.hashCode(P.normalizeCode(text)), R.hashCode(R.normalizeCode(text)));
  }
  assert.throws(() => P.normalizeCode('short'), /格式不对/);
  const { batch: made, codes } = await P.makeBatch({ features: ['gift_wall'], days: 30, count: 5, customer: '闲鱼月卡', now: Date.parse('2026-12-06T12:00:00+08:00') });
  assert.deepEqual(R.cleanBatch(made), made);
  assert.deepEqual(P.cleanBatch(made), R.cleanBatch(made));
  assert.equal(codes.length, 5);
  assert.deepEqual(codes.map(c => R.hashCode(R.normalizeCode(c))), made.hashes);
  assert.ok(codes.every(c => c.startsWith(made.id)));
  // 云函数用电脑版的逻辑兑换手机生成的码
  const used = new Map();
  const store = { getBatch: async id => (id === made.id ? made : null), getUsed: async key => used.get(key) || null, putUsed: async (key, record) => { used.set(key, record); } };
  const priv = crypto.generateKeyPairSync('ed25519').privateKey;
  const result = await R.redeem({ code: codes[0], machine: 'XLB-1A2B-3C4D-5E6F-7A8B', store, privateKey: priv, now: Date.parse('2026-12-06T12:00:00+08:00') });
  assert.equal(result.expires, '2027-01-05');
  assert.equal(result.customer, '闲鱼月卡');
  await assert.rejects(P.makeBatch({ features: ['gift_wall'], expires: '2020-01-01', count: 1 }), /早于今天/);
  await assert.rejects(P.makeBatch({ features: ['gift_wall'], count: 0 }), /1～1000/);
  for (const doc of [{ app: 'xiaoluobo-redeem', url: 'https://a.tencentscf.com/', updated: 3 }]) assert.deepEqual(P.cleanConfig(doc), R.cleanConfig(doc));
  assert.throws(() => P.cleanConfig({ app: 'xiaoluobo-redeem', url: 'http://a' }), /无效/);
  assert.equal(P.batchKey('ABCDE'), R.batchKey('ABCDE'));
});
