const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createFileSecrets } = require('../lib/file-secrets.cjs');
const { parseArgs } = require('../bot-server.cjs');

const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'xlb-bot-'));

test('服务器版登录凭证：加密保存后能读回来，文件里看不到明文', async () => {
  const dir = await tempDir();
  const store = createFileSecrets({ file: path.join(dir, 'a', 'credentials.enc'), keyFile: path.join(dir, '.secret-key') });
  await fs.mkdir(path.join(dir, 'a'));
  assert.deepEqual(await store.load(), {});
  await store.save({ cookie: 'SESSDATA=abc; bili_jct=xyz', aiKeys: { deepseek: 'sk-1' } });
  const raw = await fs.readFile(path.join(dir, 'a', 'credentials.enc'));
  assert.ok(!raw.toString('latin1').includes('SESSDATA'));
  // 换一个新实例（相当于重启）也能读
  const again = createFileSecrets({ file: path.join(dir, 'a', 'credentials.enc'), keyFile: path.join(dir, '.secret-key') });
  assert.deepEqual(await again.load(), { cookie: 'SESSDATA=abc; bili_jct=xyz', aiKeys: { deepseek: 'sk-1' } });
});

test('服务器版登录凭证：两个账号共用一把密钥，各存各的', async () => {
  const dir = await tempDir();
  const keyFile = path.join(dir, '.secret-key');
  const a = createFileSecrets({ file: path.join(dir, 'a.enc'), keyFile });
  const b = createFileSecrets({ file: path.join(dir, 'b.enc'), keyFile });
  await Promise.all([a.save({ cookie: 'A' }), b.save({ cookie: 'B' })]);
  assert.equal((await a.load()).cookie, 'A');
  assert.equal((await b.load()).cookie, 'B');
});

test('服务器版登录凭证：密钥不对时报错，不当成没登录', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'c.enc');
  await createFileSecrets({ file, keyFile: path.join(dir, 'k1') }).save({ cookie: 'C' });
  await assert.rejects(createFileSecrets({ file, keyFile: path.join(dir, 'k2') }).load(), /打不开/);
  assert.ok((await fs.stat(file)).size > 0);
});

test('服务器版启动参数', () => {
  const o = parseArgs(['--profile', 'bot1', '--port=3201', '--data-root', '/srv/x'], {});
  assert.equal(o.profile, 'bot1'); assert.equal(o.port, 3201);
  assert.equal(o.dataDir, path.join(path.resolve('/srv/x'), 'bot1'));
  assert.throws(() => parseArgs(['--profile', '../etc', '--port', '3201'], {}), /profile/);
  assert.throws(() => parseArgs(['--profile', 'bot1', '--port', '80'], {}), /port/);
  assert.equal(parseArgs([], { XLB_PROFILE: 'b2', XLB_PORT: '3202' }).port, 3202);
});
