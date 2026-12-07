const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { LiveRobot, normalizeConfig, FEATURES, DEFAULTS } = require('../lib/robot.cjs');
const { ROBOT_FEATURES } = require('../lib/license.cjs');

const flush = () => new Promise(resolve => setImmediate(resolve));
function fakeServices() {
  const services = new EventEmitter();
  Object.assign(services, { platform: 'bilibili', selfUid: 1, state: { account: { loggedIn: true, name: '萝卜机器人' }, live: { status: 'connected' } }, gifts: [], sent: [], sendChat: async (text, options) => { services.sent.push({ text, ...options }); } });
  return services;
}
async function makeRobot(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-ai-answer-'));
  const services = fakeServices(), asked = [];
  const fetchImpl = async (url, init) => { asked.push(JSON.parse(init.body).messages.at(-1).content); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '上船点右下角哦' } }] }) }; };
  const robot = await new LiveRobot(dir, { services, fetchImpl, random: () => 0, keyStore: { get: () => 'sk-x', set: async () => {} } }).init();
  t.after(async () => { await robot.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return { robot, services, asked };
}
const chat = (robot, text, uid = 2, extra = {}) => robot.receive({ type: 'chat', user: '观众' + uid, uid, text, ...extra });
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };

test('AI 应答：默认关着，是机器人的一个功能开关，授权功能列表里也有', () => {
  assert.equal(DEFAULTS.ai_answer.enabled, false);
  assert.ok(FEATURES.includes('ai_answer'));
  assert.ok(ROBOT_FEATURES.some(f => f.id === 'robot.ai_answer'));
  const config = normalizeConfig({});
  assert.deepEqual(config.ai_answer, { enabled: false, words: '', match: 'contains', user_cooldown_seconds: 10 });
  assert.throws(() => normalizeConfig({ ai_answer: { enabled: true, words: '  \n ' } }), /还没填关键词/);
  assert.throws(() => normalizeConfig({ ai_answer: { match: 'regex' } }), /匹配方式/);
});

test('AI 应答：弹幕包含关键词就用 AI 回复，不用 @，关掉就不回', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date('2026-12-07T12:00:00').getTime() });
  const { robot, services, asked } = await makeRobot(t);
  await robot.action({ action: 'configure', config: { enabled: true, interval_seconds: 1, ai_answer: { enabled: true, words: '怎么上船\nQQ群', user_cooldown_seconds: 0 } } });
  chat(robot, '主播怎么上船呀');
  await settle();
  assert.equal(asked.length, 1);
  assert.match(asked[0], /观众「观众2」说：主播怎么上船呀$/);
  for (let i = 0; i < 3; i++) { t.mock.timers.tick(1000); await flush(); }
  assert.deepEqual(services.sent.map(s => [s.text, s.replyMid]), [['上船点右下角哦', 2]]);
  assert.equal(robot.snapshot().log.find(e => e.text === '上船点右下角哦').kind, 'ai_answer');
  chat(robot, '有qq群吗', 3); await settle();
  assert.equal(asked.length, 2, '英文字母不分大小写');
  chat(robot, '今天天气不错', 4); await settle();
  assert.equal(asked.length, 2, '没说到关键词不回');
  await robot.action({ action: 'configure', config: { ai_answer: { enabled: false } } });
  chat(robot, '怎么上船', 5); await settle();
  assert.equal(asked.length, 2, '关掉就不回');
});

test('AI 应答：「一模一样才算」只认整条弹幕；每人间隔；和 @ 的 AI 聊天不重复回', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date('2026-12-07T12:00:00').getTime() });
  const { robot, asked } = await makeRobot(t);
  await robot.action({ action: 'configure', config: { enabled: true, interval_seconds: 1, ai: { enabled: true, user_cooldown_seconds: 0 }, ai_answer: { enabled: true, words: '你好', match: 'exact', user_cooldown_seconds: 30 } } });
  chat(robot, '主播你好'); await settle();
  assert.equal(asked.length, 0, '只是包含不算');
  chat(robot, ' 你好 '); await settle();
  assert.equal(asked.length, 1);
  t.mock.timers.tick(5000);
  chat(robot, '你好'); await settle();
  assert.equal(asked.length, 1, '30 秒内同一个人不再回');
  t.mock.timers.tick(30000);
  chat(robot, '@萝卜机器人 你好', 6); await settle();
  assert.equal(asked.length, 2, '@ 机器人时只由 AI 聊天回一次');
  await robot.action({ action: 'configure', config: { ai: { enabled: false } } });
  chat(robot, '@萝卜机器人 你好', 7); await settle();
  assert.equal(asked.length, 3, 'AI 聊天关着时，@ 机器人说关键词也由 AI 应答来回');
});

test('AI 应答：没授权时打不开', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-ai-answer-lic-'));
  const robot = await new LiveRobot(dir, { services: fakeServices(), allows: id => id !== 'robot.ai_answer' }).init();
  t.after(async () => { await robot.close(); await fs.rm(dir, { recursive: true, force: true }); });
  await assert.rejects(robot.action({ action: 'configure', config: { ai_answer: { enabled: true, words: '你好' } } }), /AI 应答.*授权/);
});
