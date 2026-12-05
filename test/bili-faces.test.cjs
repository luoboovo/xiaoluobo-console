const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ConsoleServices } = require('../lib/services.cjs');
const { interactV2 } = require('../lib/protocol.cjs');
const { field, varint } = require('../lib/douyin.cjs');

async function services(t, lookup) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-faces-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const asked = [];
  const requestImpl = async url => { asked.push(url); return { body: Buffer.from(JSON.stringify(await lookup(url))) }; };
  const s = new ConsoleServices({ dataDir: dir, seedDir: path.join(__dirname, '..', 'data'), requestImpl });
  const events = []; s.on('event', e => events.push(e));
  return { s, events, asked };
}
const face = n => `https://i0.hdslb.com/bfs/face/${n}.jpg`;
const guard = uid => ({ cmd: 'GUARD_BUY', data: { uid, username: '库洛只吃米', guard_level: 3, num: 1, price: 198000, gift_name: '舰长' } });

test('开通舰长不带头像：认识的人直接补上，不认识的问 B站再发；问不到也照样发', async t => {
  const { s, events, asked } = await services(t, url => url.includes('uid=8') ? { code: 0, data: { info: { face: 'http://i0.hdslb.com/bfs/face/8.jpg' } } } : { code: -400, message: 'bad' });
  // 发过弹幕的人：头像记住了，开通舰长马上带上，不用问
  s.liveMessage({ cmd: 'DANMU_MSG', info: [[0, 0, 0, 0, 0, 0, 0, '', 0, 0, 0, '', 0, '{}', '{}', { user: { base: { face: face(7) } } }], '来了', [7, '老观众', 0]] });
  s.liveMessage(guard(7));
  assert.equal(events.at(-1).text, '开通舰长');
  assert.equal(events.at(-1).face, face(7));
  assert.equal(asked.length, 0);
  // 不认识的：问 B站（http 改 https），问到了才发出去
  s.liveMessage(guard(8));
  assert.equal(events.at(-1).uid, 7, '还在问，先不发');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(events.at(-1).uid, 8);
  assert.equal(events.at(-1).face, face(8));
  assert.match(asked[0], /Master\/info\?uid=8$/);
  // 第二次开通：已经认识了
  s.liveMessage(guard(8)); assert.equal(events.at(-1).face, face(8)); assert.equal(asked.length, 1);
  // 问不到：不带头像照样发
  s.liveMessage(guard(9));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(events.at(-1).uid, 9); assert.equal('face' in events.at(-1), false);
});

test('开通舰长的横幅消息、进场消息里的头像也认；进场没带头像就用记住的', async t => {
  const { s, events, asked } = await services(t, () => ({ code: -1 }));
  s.liveMessage({ cmd: 'USER_TOAST_MSG_V2', data: { sender_uinfo: { uid: 5, base: { name: '甲', face: face(5) } } } });
  s.liveMessage(guard(5));
  assert.equal(events.at(-1).face, face(5)); assert.equal(asked.length, 0);
  s.liveMessage({ cmd: 'INTERACT_WORD', data: { uid: 6, uname: '乙', msg_type: 1, uinfo: { base: { face: face(6) } } } });
  assert.equal(events.at(-1).face, face(6));
  s.liveMessage({ cmd: 'INTERACT_WORD', data: { uid: 5, uname: '甲', msg_type: 2 } });
  assert.equal(events.at(-1).type, 'social'); assert.equal(events.at(-1).face, face(5), '关注消息没头像，用记住的');
  s.liveMessage({ cmd: 'INTERACT_WORD', data: { uid: 4, uname: '丙', msg_type: 1, uinfo: { base: { face: 'https://evil.example.com/a.jpg' } } } });
  assert.equal('face' in events.at(-1), false, '不是 B站图床的不要');
});

test('INTERACT_WORD_V2：字段 22 的观众信息里读头像', () => {
  const num = (key, value) => Buffer.concat([varint(key * 8), varint(value)]);
  const pb = Buffer.concat([num(1, 12), field(2, '丁'), num(5, 1), field(22, Buffer.concat([num(1, 12), field(2, Buffer.concat([field(1, '丁'), field(2, 'http://i0.hdslb.com/bfs/face/12.jpg')]))]))]);
  assert.deepEqual(interactV2(pb.toString('base64')), { uid: 12, user: '丁', type: 1, face: face(12) });
  assert.equal('face' in interactV2(Buffer.concat([num(1, 3), field(2, '戊'), num(5, 1)]).toString('base64')), false);
});
