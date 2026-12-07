const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { FontLibrary, scanFonts, fontName, fontMap } = require('../lib/fonts.cjs');
const { normalizeSettings, GiftWall } = require('../lib/gift-wall.cjs');
const { normalizePanelStyle, applyPanelStyle, normalizeCombo } = require('../public/overtime/shared.js');
const { normalizeLook } = require('../lib/overtime.cjs');
const { normalizeConfig: songConfig, SONG_FONTS } = require('../lib/song-request.cjs');
const { startServer } = require('../server.cjs');

const WIN_FONTS = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
const SAMPLE = ['arial.ttf', 'msyh.ttc', 'simsun.ttc'].map(name => path.join(WIN_FONTS, name)).find(file => fsSync.existsSync(file));

test('字体名：空 = 默认；去掉首尾空格；引号、分号、括号这些能拼出 CSS 的字符一律不收', () => {
  assert.equal(fontName(''), ''); assert.equal(fontName(undefined), ''); assert.equal(fontName('  微软雅黑  '), '微软雅黑');
  for (const bad of ['a"b', "a'b", 'a;b', 'a{b', 'a}b', 'a<b', 'a\\b', 'x'.repeat(81), 5, {}])
    assert.throws(() => fontName(bad), /字体/, JSON.stringify(bad));
  assert.deepEqual(fontMap({ clock: ' 黑体 ', junk: 'x' }, ['clock', 'done']), { clock: '黑体', done: '' }, '只留认识的几块，没填的是空');
  assert.throws(() => fontMap({ clock: 'a;b' }, ['clock']), /字体/);
});

test('扫描本机字体：只读字体文件的名字表，同一字体只出一次，带中文名；坏文件跳过', { skip: !SAMPLE && '这台电脑没有可用的示例字体' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-fonts-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.copyFile(SAMPLE, path.join(dir, path.basename(SAMPLE)));
  await fs.copyFile(SAMPLE, path.join(dir, 'copy-' + path.basename(SAMPLE)));
  await fs.writeFile(path.join(dir, 'broken.ttf'), Buffer.from('not a font at all'));
  const list = await scanFonts([dir, path.join(dir, 'missing')]);
  assert.ok(list.length >= 1);
  for (const font of list) { assert.match(font.id, /^[a-f0-9]{16}$/); assert.ok(font.family); assert.ok(font.name); }
  assert.equal(new Set(list.map(f => f.family.toLowerCase())).size, list.length, '复制两份也只算一个字体');
  const library = new FontLibrary({ dirs: [dir] });
  const publicList = await library.publicList();
  assert.deepEqual(Object.keys(publicList[0]).sort(), ['family', 'id', 'name'], '给页面的列表不带文件路径');
  assert.ok((await library.file(publicList[0].id)).path.startsWith(dir));
  assert.equal(await library.file('../../etc/passwd'), null); assert.equal(await library.file('0000000000000000'), null);
});

test('本机服务：/api/fonts 列出字体，/api/fonts/file/<id> 给字体文件，乱填的 id 是 404', { skip: !SAMPLE && '这台电脑没有可用的示例字体' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'luobo-fonts-api-'));
  const fontDir = path.join(dir, 'fonts'); await fs.mkdir(fontDir);
  await fs.copyFile(SAMPLE, path.join(fontDir, path.basename(SAMPLE)));
  const runtime = await startServer({ featuresOn: true, dataDir: dir, seedDir: dir, fontLibrary: new FontLibrary({ dirs: [fontDir] }) });
  t.after(async () => { await runtime.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const { fonts } = await (await fetch(runtime.url + '/api/fonts')).json();
  assert.ok(fonts.length >= 1); assert.equal(fonts[0].file, undefined);
  const file = await fetch(runtime.url + '/api/fonts/file/' + fonts[0].id);
  assert.equal(file.status, 200); assert.equal((await file.arrayBuffer()).byteLength, (await fs.stat(SAMPLE)).size);
  assert.equal((await fetch(runtime.url + '/api/fonts/file/ffffffffffffffff')).status, 404);
  assert.equal((await fetch(runtime.url + '/api/fonts/file/..%2f..%2fx')).status, 404);
  assert.equal((await fetch(runtime.url + '/gift-wall/frames/zongdu.png')).status, 200, '头像框图片能直接打开');
  assert.equal((await fetch(runtime.url + '/fonts.js')).status, 200);
});

test('礼物面板：标题行默认显示，可以关掉；字体名要合法', () => {
  assert.equal(normalizePanelStyle().show_title, true);
  assert.equal(normalizePanelStyle({ show_title: false }).show_title, false);
  assert.throws(() => normalizePanelStyle({ show_title: 'no' }));
  const attrs = {}, props = {};
  const element = { style: { setProperty: (k, v) => { props[k] = v; } }, dataset: attrs, setAttribute: (k, v) => { attrs[k] = v; } };
  applyPanelStyle(element, normalizePanelStyle({ show_title: false }));
  assert.ok(attrs.showTitle === 'false' || attrs['data-show-title'] === 'false', '关掉后页面上带标记，CSS 把标题行藏起来');
});

test('加班机外观、合体模式、点歌台：每块字体默认空（跟皮肤），能单独设置，非法名字拒绝', () => {
  assert.deepEqual(normalizeLook().fonts, { clock: '', done: '', fx: '' });
  assert.equal(normalizeLook({ fonts: { clock: '楷体' } }).fonts.clock, '楷体');
  assert.throws(() => normalizeLook({ fonts: { clock: 'x;y' } }), /字体/);
  assert.deepEqual(normalizeCombo().fonts, { title: '', name: '', effect: '', float: '' });
  assert.equal(normalizeCombo({ texts: [{ text: '字', x: 0, y: 0, w: 50, h: 5, font: '黑体' }] }).texts[0].font, '黑体');
  const song = songConfig();
  assert.deepEqual(Object.keys(song.fonts).sort(), Object.keys(SONG_FONTS).sort());
  assert.ok(Object.values(song.fonts).every(v => v === ''));
  const changed = songConfig({ fonts: { title: '幼圆' } }, song);
  assert.equal(changed.fonts.title, '幼圆');
  assert.equal(songConfig({ fonts: { now: '黑体' } }, changed).fonts.title, '幼圆', '改一块不影响别的块');
  assert.throws(() => songConfig({ fonts: { title: '"x' } }), /字体/);
});

test('礼物墙设置：头像框默认关、按大航海；特效头像默认带；字体可选；乱填拒绝', () => {
  const s = normalizeSettings();
  assert.equal(s.record.frame.on, false); assert.equal(s.record.frame.by, 'guard'); assert.equal(s.record.frame.fx, true);
  assert.equal(s.fx.rise.avatar, true);
  assert.deepEqual(s.record.fonts, { name: '', line: '', count: '' });
  const next = normalizeSettings({ ...s, record: { ...s.record, frame: { ...s.record.frame, on: true, by: 'fans', fans_1: 25 }, fonts: { ...s.record.fonts, name: '楷体' } }, fx: { ...s.fx, rise: { ...s.fx.rise, avatar: false } } });
  assert.equal(next.record.frame.by, 'fans'); assert.equal(next.record.frame.fans_1, 25); assert.equal(next.record.fonts.name, '楷体'); assert.equal(next.fx.rise.avatar, false);
  for (const bad of [{ frame: { ...s.record.frame, by: 'vip' } }, { frame: { ...s.record.frame, fans_1: 0 } }, { frame: { ...s.record.frame, wealth_2: 5000 } }, { fonts: { ...s.record.fonts, count: 'a}b' } }])
    assert.throws(() => normalizeSettings({ ...s, record: { ...s.record, ...bad } }), undefined, JSON.stringify(bad));
});

test('礼物墙记录带上粉丝团 / 粉丝牌等级和财富等级（给头像框用），连送时更新', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gift-wall-frame-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));
  const gifts = [{ id: 1, name: '小花花', price: 100, icon: '' }];
  const w = await new GiftWall(dir, { gifts: () => gifts, valueOf: () => 1, now: () => 1_700_000_000_000, defaultFolder: path.join(dir, 'pics') }).init();
  const rec = w.receive({ type: 'gift', user: '萝卜头', uid: 7, giftId: 1, giftName: '小花花', count: 1, fansLevel: 18, wealthLevel: 33, transactionId: 'a' });
  assert.equal(rec.fans, 18); assert.equal(rec.wealth, 33);
  const bili = w.receive({ type: 'gift', user: '萝卜', uid: 8, giftId: 1, giftName: '小花花', count: 1, medalLevel: 21, transactionId: 'b' });
  assert.equal(bili.fans, 21, 'B站粉丝牌等级也算');
  const silly = w.receive({ type: 'gift', user: '怪', uid: 9, giftId: 1, giftName: '小花花', count: 1, fansLevel: 99999, wealthLevel: -3, transactionId: 'c' });
  assert.ok(!silly.fans || silly.fans <= 100); assert.ok(!silly.wealth);
});

test('头像框：按大航海 / 粉丝团等级 / 财富等级 / 金额给框，没开就不套', () => {
  const window = {};
  class Image { set src(v) { this._src = v; setTimeout(() => this.onerror && this.onerror(), 0); } }
  vm.runInNewContext(fsSync.readFileSync(path.join(__dirname, '../public/gift-wall/frames.js'), 'utf8'), { window, Image, Promise, setTimeout });
  const { level } = window.GiftFrames;
  const frame = normalizeSettings().record.frame;
  assert.equal(level({ guard: 1 }, frame), 0, '默认没开');
  const on = { ...frame, on: true };
  assert.deepEqual([1, 2, 3, 0, undefined].map(guard => level({ guard }, on)), [1, 2, 3, 0, 0]);
  const fans = { ...on, by: 'fans' };
  assert.deepEqual([25, 20, 15, 10, 9, 0].map(n => level({ fans: n }, fans)), [1, 1, 2, 3, 0, 0]);
  const yuan = { ...on, by: 'yuan' };
  assert.deepEqual([5000, 200, 50, 49.9].map(n => level({ yuan: n }, yuan)), [1, 2, 3, 0]);
  assert.equal(level({ wealth: 30 }, { ...on, by: 'wealth' }), 2);
});

test('礼物特效：头像框设置放在 avatarFrame，不能盖掉每帧绘画的 frame()（盖掉特效就停了）', () => {
  const page = fsSync.readFileSync(path.join(__dirname, '../public/gift-wall/effects-page.js'), 'utf8');
  const fx = fsSync.readFileSync(path.join(__dirname, '../public/gift-wall/effects.js'), 'utf8');
  assert.doesNotMatch(page, /fx\.frame\s*=/);
  assert.match(page, /fx\.avatarFrame\s*=/);
  assert.match(fx, /\n {4}frame\(now\) \{/, '特效每帧的 frame() 还在');
  assert.doesNotMatch(fx, /this\.frame(?!\()/, '别处不要把 this.frame 当设置用');
});
