// 授权助手安卓版（tools/license/android/web/license-core.js）签出来的东西要和电脑版逐字节一样。
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const L = require('../lib/license.cjs');
const { cosAuthorization } = require('../lib/cos.cjs');
const { LICENSE_PUBLIC_KEY } = require('../lib/license-key.cjs');
const XLBCore = require('../tools/license/android/web/license-core.js');

const keys = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), priv: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
};
const K = keys();
const core = XLBCore({ features: L.LICENSE_FEATURES, publicKey: K.pub });
const MACHINE = L.formatMachine('android-test');
const lic = (over = {}) => ({ id: 'lic_abcdef1', customer: '测试客户 🥕', machine: MACHINE, features: ['robot', 'robot.ai'], expires: '2027-02-10', issued: '2027-01-10', ...over });

test('安卓版：私钥认得出来，公钥指纹和电脑版一样', async () => {
  const info = await core.keyInfo(K.priv);
  assert.equal(info.publicKey, K.pub);
  assert.equal(info.match, true);
  const desktop = crypto.createHash('sha256').update(K.pub).digest('hex').slice(0, 12).toUpperCase().match(/.{4}/g).join('-');
  assert.equal(info.fingerprint, desktop);
  assert.equal(await XLBCore({ features: L.LICENSE_FEATURES, publicKey: LICENSE_PUBLIC_KEY }).keyInfo(K.priv).then(i => i.match), false);
  await assert.rejects(core.keyInfo('not a key'), /不是私钥/);
});

test('安卓版：激活码和电脑版逐字节一样，控制台能验过', async () => {
  const { seed } = await core.keyInfo(K.priv);
  for (const data of [lic(), lic({ features: ['*'], expires: null }), lic({ id: 'Zz-_09abcdefgh', customer: '' })]) {
    const code = await core.signLicense(data, seed);
    assert.equal(code, L.signLicense(data, K.priv));
    assert.deepEqual(L.verifyLicense(code, K.pub), L.cleanLicense(data));
    assert.deepEqual(await core.verifyLicense(code), L.cleanLicense(data));
  }
  const good = L.signLicense(lic(), K.priv);
  const parts = good.split('.');
  const tampered = [parts[0], Buffer.from(JSON.stringify({ ...lic(), expires: null, v: 1 })).toString('base64url'), parts[2]].join('.');
  await assert.rejects(core.verifyLicense(tampered), /被改过/);
  await assert.rejects(core.verifyLicense(L.signLicense(lic(), keys().priv)), /被改过/);
  await assert.rejects(core.verifyLicense('XLB1.abc'), /格式不对/);
  const known = new Set(L.LICENSE_FEATURES.map(f => f.id));
  assert.throws(() => core.cleanLicense(lic({ features: ['nope'] }), known), /不认识/);
  const future = lic({ features: ['robot', 'new_game'] });
  assert.equal(await core.signLicense(future, seed, new Set([...known, 'new_game'])), L.signLicense(future, K.priv));
  assert.deepEqual(await core.verifyLicense(L.signLicense(future, K.priv)), L.cleanLicense(future));
  assert.throws(() => core.cleanLicense(lic({ features: ['Bad Id'] })), /不认识/);
  assert.throws(() => core.cleanLicense(lic({ machine: 'x' })), /机器码格式/);
});

test('安卓版：收费清单签名和电脑版一样', async () => {
  const { seed } = await core.keyInfo(K.priv);
  const policy = { app: 'xiaoluobo-license-policy', paid: ['robot', 'mower', 'bogus'], revoked: ['lic_abcdef1'], updated: 1765000000000 };
  const doc = await core.signPolicy(policy, seed);
  assert.deepEqual(doc, L.signPolicy(policy, K.priv));
  assert.deepEqual(L.verifyPolicy(doc, K.pub), await core.verifyPolicy(doc));
  await assert.rejects(core.verifyPolicy({ ...doc, payload: doc.payload.replace('mower', 'dance') }), /签名不对/);
});

test('安卓版：线上功能列表验签、合并和电脑版一样', async () => {
  const list = { app: 'xiaoluobo-license-features', version: '4.3.0', updated: 7, features: [{ id: 'new_game', name: '新玩法', group: '玩法' }, { id: 'robot', name: '机器人', hint: '新说明', group: '直播机器人' }, { id: 'x y', name: '坏', group: '玩法' }] };
  const doc = L.signFeatureList(list, K.priv);
  const mine = await core.verifyFeatureList(doc);
  assert.deepEqual(mine, L.verifyFeatureList(doc, K.pub));
  assert.deepEqual(core.cleanFeatureList(list), L.cleanFeatureList(list));
  assert.deepEqual(core.mergeFeatures(mine.features), L.mergeFeatures(mine.features));
  await assert.rejects(core.verifyFeatureList(L.signFeatureList(list, keys().priv)), /签名不对/);
  const { seed } = await core.keyInfo(K.priv);
  const known = new Set(core.mergeFeatures(mine.features).map(f => f.id));
  const policy = { app: 'xiaoluobo-license-policy', paid: ['robot', 'new_game'], revoked: [], updated: 9 };
  const signed = await core.signPolicy(policy, seed, known);
  assert.deepEqual(signed, L.signPolicy(policy, K.priv, known));
  assert.deepEqual((await core.verifyPolicy(signed, known)).paid, ['robot', 'new_game']);
  assert.deepEqual((await core.verifyPolicy(signed)).paid, ['robot']);
});

test('安卓版：腾讯云上传签名和电脑版一样', async () => {
  const input = { secretId: 'AKIDtest1234567890', secretKey: 'secret/with+chars', method: 'PUT', pathname: '/license-policy.json',
    headers: { host: 'xiaoluobo-update-1300851355.cos.ap-shanghai.myqcloud.com', 'content-length': '321', 'content-type': 'application/json' }, now: 1765000000 };
  assert.equal(await core.cosAuthorization(input), cosAuthorization(input));
  const head = { ...input, method: 'HEAD', pathname: '/__key_check__', headers: { host: input.headers.host } };
  assert.equal(await core.cosAuthorization(head), cosAuthorization(head));
});

test('安卓版：日期和编号', () => {
  assert.equal(core.today(Date.parse('2027-01-10T23:30:00+08:00')), L.today(Date.parse('2027-01-10T23:30:00+08:00')));
  assert.match(core.newLicenseId(), /^[A-Za-z0-9_-]{12}$/);
});
