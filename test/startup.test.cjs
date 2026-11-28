const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { startServer } = require('../server.cjs');

const call = (runtime, url, body) => fetch(runtime.url + url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, ...(await r.json()) }));

test('开机启动：网页方式运行时只读、不能设置', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-startup-'));
  const runtime = await startServer({ dataDir: dir, seedDir: dir });
  try {
    const info = await call(runtime, '/api/startup');
    assert.equal(info.desktop, false); assert.equal(info.autostart_available, false);
    const denied = await call(runtime, '/api/startup', { autostart: true });
    assert.notEqual(denied.status, 200); assert.match(denied.error, /桌面版/);
  } finally { await runtime.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('开机启动：桌面版把开机自启动、挂在后台交给桌面端去设置', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xiaoluobo-startup-'));
  let state = { desktop: true, autostart_available: true, autostart: false, blocked: false, background: false };
  const calls = [];
  const startup = { get: () => state, set: async input => { calls.push(input); for (const key of ['autostart', 'background']) if (typeof input[key] === 'boolean') state = { ...state, [key]: input[key] }; return state; } };
  const runtime = await startServer({ dataDir: dir, seedDir: dir, startup });
  try {
    assert.equal((await call(runtime, '/api/startup')).autostart, false);
    let info = await call(runtime, '/api/startup', { autostart: true });
    assert.equal(info.autostart, true); assert.equal(info.background, false);
    info = await call(runtime, '/api/startup', { background: true });
    assert.equal(info.background, true);
    assert.deepEqual(calls, [{ autostart: true, background: undefined }, { autostart: undefined, background: true }]);
    const bad = await call(runtime, '/api/startup', { autostart: 'yes' });
    assert.notEqual(bad.status, 200); assert.equal(calls.length, 2, '格式不对不会去改系统设置');
  } finally { await runtime.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
