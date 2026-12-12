// 自助下单（爱发电）：商品列表、购买链接能用系统浏览器打开、公网端口看不到。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { SHOP, SHOP_HOME } = require('../lib/shop.cjs');
const { LICENSE_FEATURES } = require('../lib/license.cjs');
const { startServer } = require('../server.cjs');

test('自助下单：商品对得上授权功能，链接都是爱发电；控制台能读到，桌面端放行这些链接', async t => {
  assert.ok(SHOP.length);
  for (const item of SHOP) {
    assert.ok(item.features.length);
    for (const id of item.features) assert.ok(LICENSE_FEATURES.some(f => f.id === id), id);
    assert.match(item.url, /^https:\/\/(?:afdian\.com|ifdian\.net)\/item\/[0-9a-f]{32}$/);
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-shop-'));
  const app = await startServer({ dataDir: dir, seedDir: dir, licenseOnline: false, autoSyncGifts: false });
  t.after(async () => { await app.close(); await fs.rm(dir, { recursive: true, force: true }); });
  assert.equal(new Set(SHOP.map(item => item.id)).size, SHOP.length);
  assert.deepEqual(await fetch(app.url + '/api/shop').then(r => r.json()), { items: SHOP, home: SHOP_HOME });
  for (const url of [...SHOP.map(item => item.url), SHOP_HOME]) assert.ok(app.externalPages.has(url), url);
  for (const file of ['/shop-console.js', '/shop-console.css']) assert.equal((await fetch(app.url + file)).status, 200);
});
