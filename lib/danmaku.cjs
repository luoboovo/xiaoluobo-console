const path = require('node:path');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { readJson, atomicJson } = require('./storage.cjs');
const { fontName } = require('./fonts.cjs');

// 弹幕姬：画面设置、背景图和观众用弹幕切换的定制气泡。两个平台各存一份（danmaku.json）。
const THEMES = ['wechat', 'candy', 'night'];
const FITS = ['cover', 'contain', 'custom'];
const WHO = ['all', 'fans', 'guard'];
const LENGTHS = ['auto', 'short', 'long'];
const DEVICES = ['iphone', 'android', 'none'];
// 飘屏弹幕（/danmaku/float/）：飘法、飘在哪、描边颜色。
const FLOAT_MODES = ['mix', 'pop', 'left', 'up', 'stack'];
const FLOAT_AREAS = ['full', 'top', 'bottom', 'left', 'right', 'sides'];
const FLOAT_EDGES = ['rainbow', 'sakura', 'ice', 'gold', 'random', 'custom'];
const FLOAT_CORNERS = ['br', 'bl', 'tr', 'tl'];
const MAX_ROOMS = 50;
const ASSET = /^\/api\/feeding\/assets\/[a-f0-9]{64}\.(?:png|jpg|gif|webp|bmp)$/;
const BUILTIN = /^\/danmaku\/bubbles\/[a-z0-9-]+\.png$/;
const RESET_WORDS = ['切换默认气泡', '切换普通气泡'];
const MAX_BUBBLES = 20, MAX_USERS = 5000;
// 萝卜专属气泡：一直在用，不能收起来，也不能删（删过的老用户升级后补回来）
const LOCKED = 'luobo';

const num = (value, fallback, min, max, step = 1) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Number((Math.round(n / step) * step).toFixed(6))));  // toFixed 去掉 42.980000000000004 这种浮点尾巴
};
const text = (value, fallback, max) => { const s = String(value ?? '').trim().slice(0, max); return s || fallback; };
const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(String(value)) ? String(value).toLowerCase() : fallback;
const image = value => ASSET.test(String(value || '')) ? String(value) : '';
const bubbleImage = value => BUILTIN.test(String(value || '')) ? String(value) : image(value);

// device：手机外壳（iphone 带灵动岛 / android / none 不要外壳）；group：微信群名，空着就用直播间标题；badges：显示全部身份标签；scroll：允许鼠标往上翻看旧消息（默认关，始终停在最新一条）。
const DEFAULT_SETTINGS = { theme: 'wechat', bg: true, size: 15, max: 40, fade: 0, big: 50, enter: false, social: true, like: false, device: 'iphone', group: '', badges: true, scroll: false };
// stay：一条飘几秒；max：同时最多几条；glass：框里黑底的浓淡（%）；heart：右下角的小爱心。
// colors：描边选「自己配色」时用的几种颜色；fill：框里的底色；line / round：描边粗细、圆角（px）。
// charm：换掉小爱心的图片（主播自己的形象，空 = 小爱心）；charm_size：大小（%）；charm_at：挂在哪个角（br 右下 / bl 左下 / tr 右上 / tl 左上）。
const DEFAULT_FLOAT = { mode: 'mix', area: 'full', edge: 'rainbow', colors: ['#a35bff', '#ff6ab0', '#ff9a3d', '#27c4e8'], fill: '#12101c', line: 3, round: 11, size: 26, stay: 12, max: 20, glass: 35, family: '', heart: true, charm: '', charm_size: 100, charm_at: 'br', badges: true, gift: true, enter: false, social: false, like: false };
const DEFAULT_BACKGROUND = { image: '', fit: 'cover', x: 50, y: 50, scale: 100, opacity: 100, blur: 0 };

function settingsOf(input = {}) {
  const d = DEFAULT_SETTINGS;
  return {
    theme: THEMES.includes(input.theme) ? input.theme : d.theme,
    bg: typeof input.bg === 'boolean' ? input.bg : d.bg,
    size: num(input.size, d.size, 10, 32), max: num(input.max, d.max, 5, 200), fade: num(input.fade, d.fade, 0, 600), big: num(input.big, d.big, 1, 100000),
    enter: typeof input.enter === 'boolean' ? input.enter : d.enter,
    social: typeof input.social === 'boolean' ? input.social : d.social,
    like: typeof input.like === 'boolean' ? input.like : d.like,
    device: DEVICES.includes(input.device) ? input.device : d.device,
    group: String(input.group ?? '').trim().slice(0, 30),
    badges: typeof input.badges === 'boolean' ? input.badges : d.badges,
    scroll: typeof input.scroll === 'boolean' ? input.scroll : d.scroll
  };
}
function backgroundOf(input = {}) {
  const d = DEFAULT_BACKGROUND;
  return {
    image: image(input.image), fit: FITS.includes(input.fit) ? input.fit : d.fit,
    x: num(input.x, d.x, 0, 100), y: num(input.y, d.y, 0, 100), scale: num(input.scale, d.scale, 10, 400),
    opacity: num(input.opacity, d.opacity, 0, 100), blur: num(input.blur, d.blur, 0, 20)
  };
}
function floatOf(input = {}) {
  const d = DEFAULT_FLOAT, one = (list, key) => list.includes(input[key]) ? input[key] : d[key], flag = key => typeof input[key] === 'boolean' ? input[key] : d[key];
  const colors = (Array.isArray(input.colors) ? input.colors : []).map(c => color(c, '')).filter(Boolean).slice(0, 6);
  return {
    mode: one(FLOAT_MODES, 'mode'), area: one(FLOAT_AREAS, 'area'), edge: one(FLOAT_EDGES, 'edge'),
    colors: colors.length ? colors : [...d.colors], fill: color(input.fill, d.fill), line: num(input.line, d.line, 1, 12), round: num(input.round, d.round, 0, 40),
    charm: image(input.charm), charm_size: num(input.charm_size, d.charm_size, 50, 600, 5), charm_at: one(FLOAT_CORNERS, 'charm_at'),
    size: num(input.size, d.size, 12, 72), stay: num(input.stay, d.stay, 3, 60), max: num(input.max, d.max, 1, 60), glass: num(input.glass, d.glass, 0, 100),
    family: fontName(input.family, '飘屏字体'),
    heart: flag('heart'), badges: flag('badges'), gift: flag('gift'), enter: flag('enter'), social: flag('social'), like: flag('like')
  };
}
// 读存盘：字体名不认识时只丢掉字体，别的设置照用。
const savedFloat = input => { const raw = input && typeof input === 'object' ? input : {}; try { return floatOf(raw); } catch { return floatOf({ ...raw, family: '' }); } };
// 每个直播间自己的飘屏样子：{ 主播账号: { name, float } }，最多 MAX_ROOMS 个，按最近连过的排在后面。
function savedRooms(input) {
  const list = Object.entries(input && typeof input === 'object' && !Array.isArray(input) ? input : {}).filter(([key, room]) => key && room && typeof room === 'object');
  return Object.fromEntries(list.slice(-MAX_ROOMS).map(([key, room]) => [key.slice(0, 120), { name: String(room.name || '').slice(0, 60), float: savedFloat(room.float) }]));
}
// 一个定制气泡：整张气泡图 + 文字放在图里的哪一块（四边留白，按图片宽高的百分比）。
function bubbleOf(input = {}, id) {
  const name = text(input.name, '专属气泡', 12);
  const box = input.box || {};
  const left = num(box.left, 48, 0, 90, 0.5), right = num(box.right, 9, 0, 90, 0.5), top = num(box.top, 33, 0, 90, 0.5), bottom = num(box.bottom, 28, 0, 90, 0.5);
  if (left + right > 95 || top + bottom > 95) throw new Error('文字区太小了，请把四边留白调小一点');
  // cap：左右两端原样不动的宽度（默认就是文字区留白）；比文字区宽时，文字可以伸进两端里空着的气泡部分。
  const cap = { left: Math.max(left, num(input.cap?.left, left, 0, 90, 0.01)), right: Math.max(right, num(input.cap?.right, right, 0, 90, 0.01)) };
  if (cap.left + cap.right > 98) throw new Error('气泡两端太宽了，中间没地方伸缩');
  const bubbleId = /^[a-z0-9-]{1,40}$/.test(String(input.id || '')) ? String(input.id) : id || randomUUID();
  return {
    id: bubbleId,
    // on：在用（观众发口令能换上）；false = 收纳起来，口令不管用，已经换上的观众先用默认气泡，再打开就恢复。萝卜专属气泡一直在用。
    on: bubbleId === LOCKED || input.on !== false,
    name, keyword: text(input.keyword, `切换${name}`, 20),
    image: bubbleImage(input.image), ratio: num(input.ratio, 2, 0.2, 10, 0.0001),
    box: { left, right, top, bottom },
    cap,
    // tile：中段横向平铺而不是拉长（手绘虚线描边这种，拉长会变形）。
    tile: input.tile === true,
    // fixed：整张图原样显示、不横向伸缩（中间有装饰、花纹没法平铺的名牌框），大小跟着字号等比缩放，文字居中。
    fixed: input.fixed === true,
    // length：长短切换（auto 按字数伸缩 / short 短气泡（最多 8 个字宽，字少照样缩短） / long 一直用长气泡）；空着就是不带切换的气泡，按字数伸缩。
    length: LENGTHS.includes(input.length) ? input.length : '',
    width: num(input.width, 360, 120, 600), color: color(input.color, '#2b2b2b'), font: num(input.font, 100, 50, 200),
    // family：气泡里的字用哪个字体（控制台扫描到的本机字体，空 = 弹幕姬默认字体）。
    family: fontName(input.family, '气泡字体'),
    who: WHO.includes(input.who) ? input.who : 'all',
    // short：整张原样显示的气泡（fixed）可以再带一张短款图：字少（一行放得下）用短款，字多用长款；长短切换照常可选。
    ...(input.fixed === true && shortOf(input.short) ? { short: shortOf(input.short) } : {}),
    // align：整张原样显示的气泡默认文字居中；left = 靠左排（左边有人物、字从人物旁边开始写的那种）。
    ...(input.fixed === true && input.align === 'left' ? { align: 'left' } : {})
  };
}
function shortOf(input) {
  const image = bubbleImage(input?.image);
  if (!image) return null;
  const box = input.box || {};
  return { image, ratio: num(input.ratio, 2, 0.2, 10, 0.0001), box: { left: num(box.left, 30, 0, 90, 0.5), right: num(box.right, 20, 0, 90, 0.5), top: num(box.top, 33, 0, 90, 0.5), bottom: num(box.bottom, 28, 0, 90, 0.5) } };
}
// 内置气泡：第一次启动时放进列表，之后和自己建的一样可以改、可以删（删了不会再冒出来）。
// 气泡默认都在用，主播用不上的自己在控制台里收进收纳盒（萝卜专属气泡收不起来）。
const BUILTIN_BUBBLES = [
  { id: 'luobo', name: '萝卜专属气泡', keyword: '切换萝卜专属气泡', image: '/danmaku/bubbles/luobo.png', ratio: 1000 / 379, box: { left: 48.5, right: 19, top: 26, bottom: 22 }, width: 360, color: '#2b2b2b', font: 100, who: 'all' },
  // 诉诉专属气泡（scripts/build-susu-bubble.py 生成）：左端狗耳少年和头顶的兔耳小女孩、右端骨头蝴蝶结原样保留，中间虚线段平铺。
  { id: 'susu', name: '诉诉专属气泡', keyword: '切换诉诉专属气泡', image: '/danmaku/bubbles/susu-v4.png', ratio: 577 / 163, box: { left: 29, right: 33, top: 33, bottom: 15.5 }, cap: { left: 42.98, right: 45.93 }, tile: true, width: 600, color: '#3a3a3a', font: 100, who: 'all' },
  // 茵茵专属气泡（scripts/build-yinyin-bubble.py 生成）：对称名牌框，顶上皇冠、底下蝴蝶结居中，整张原样不伸缩。
  { id: 'yinyin', name: '茵茵专属气泡', keyword: '切换茵茵专属气泡', image: '/danmaku/bubbles/yinyin.png', ratio: 1992 / 662, box: { left: 16.5, right: 17, top: 37.5, bottom: 30.5 }, fixed: true, width: 600, color: '#51435f', font: 100, who: 'all' },
  // 茵茵气泡2（scripts/build-yinyin2-bubble.py 生成）：左端茵茵头像框、右端发夹和小猫原样保留，中间蕾丝段按字数平铺伸缩。
  { id: 'yinyin2', name: '茵茵气泡2', keyword: '切换茵茵气泡2', image: '/danmaku/bubbles/yinyin2-v2.png', ratio: 1370 / 552, box: { left: 54.2, right: 16.9, top: 28.5, bottom: 25.4 }, cap: { left: 56.35, right: 26.42 }, tile: true, width: 600, color: '#5a4878', font: 100, who: 'all' },
  // 萌萌专属气泡（scripts/build-mengmeng-bubble.py 生成）：爱心便签纸，左端黑发少年、右端猫耳少女原样保留，两人中间的横格纸按字数平铺，字越多两人分得越开。
  { id: 'mengmeng', name: '萌萌专属气泡', keyword: '切换萌萌专属气泡', image: '/danmaku/bubbles/mengmeng.png', ratio: 1742 / 1152, box: { left: 46, right: 47, top: 32.9, bottom: 30.6 }, cap: { left: 46.04, right: 47.07 }, tile: true, width: 600, color: '#4a4560', font: 100, who: 'all' },
  // 绘绘的专属气泡（scripts/build-huihui-bubble.py 生成）：左端抠出来的人物、右端蝴蝶结和爱心原样保留，中间天蓝花边按字数平铺，可以在控制台切换自动 / 短 / 长。
  { id: 'huihui', name: '绘绘的专属气泡', keyword: '切换绘绘的专属气泡', image: '/danmaku/bubbles/huihui.png', ratio: 518 / 272, box: { left: 52.5, right: 11, top: 20, bottom: 22 }, cap: { left: 59.46, right: 25.1 }, tile: true, length: 'auto', width: 600, color: '#3d4a78', font: 100, who: 'all' },
  // 小企鹅专属气泡（scripts/build-xiaoqie-bubble.py 生成）：左端骑小摩托的仓鼠贴纸、右端圆头和高光原样保留，中间奶油色长条按字数拉长。
  { id: 'xiaoqie', name: '小企鹅专属气泡', keyword: '切换小企鹅专属气泡', image: '/danmaku/bubbles/xiaoqie.png', ratio: 1894 / 650, box: { left: 33.47, right: 5.28, top: 30, bottom: 17.69 }, cap: { left: 35.06, right: 13.73 }, width: 600, color: '#6b4f3a', font: 100, who: 'all' },
  // 小糖专属气泡（scripts/build-xiaotang-bubble.py 生成）：左端骑紫色九尾狐的眼镜少女、右端蝴蝶结和绣球花原样保留，中间淡紫长条按字数拉长，可以在控制台切换自动 / 短 / 长。
  { id: 'xiaotang', name: '小糖专属气泡', keyword: '切换小糖专属气泡', image: '/danmaku/bubbles/xiaotang.png', ratio: 2000 / 660, box: { left: 42.5, right: 25.25, top: 30.61, bottom: 16.06 }, cap: { left: 42.5, right: 31 }, length: 'auto', width: 600, color: '#5b3a8c', font: 100, who: 'all' },
  // 安澜专属气泡（scripts/build-anlan-bubble.py 生成）：左端戴雷锋帽、穿红花棉袄甩手绢的眼镜少女和左下牡丹、右端花枝和大牡丹原样保留，中间粉色花布框按字数拉长，可以在控制台切换自动 / 短 / 长。
  { id: 'anlan', name: '安澜专属气泡', keyword: '切换安澜专属气泡', image: '/danmaku/bubbles/anlan.png', ratio: 1666 / 692, box: { left: 53.42, right: 6.48, top: 33.82, bottom: 14.88 }, cap: { left: 53.3, right: 43.94 }, length: 'auto', width: 600, color: '#7a2638', font: 100, who: 'all' },
  // 沐沐的专属气泡（scripts/build-angel-bunny-bubble.py 生成）：左边抱蝴蝶结的天使兔、正中兔耳光环大蝴蝶结的粉色名牌框，
  // 中间有装饰不能拉长，所以长短两张图整张原样显示、一样高：字少用短款，字多用长款，再放不下就缩小字号换行；字靠左排。
  { id: 'angel-bunny', name: '沐沐的专属气泡', keyword: '切换沐沐的专属气泡', image: '/danmaku/bubbles/angel-bunny.png', ratio: 937 / 400, box: { left: 23.5, right: 22.5, top: 44, bottom: 32 }, fixed: true, short: { image: '/danmaku/bubbles/angel-bunny-short.png', ratio: 696 / 400, box: { left: 31, right: 25, top: 44, bottom: 32 } }, align: 'left', length: 'auto', width: 600, color: '#7a3a52', font: 100, who: 'all' },
  // 沐沐的专属气泡2（scripts/build-mumu2-bubble.py 生成）：左端坐着的金发天使小女孩和头顶小抖动线条、右端蝴蝶结和两颗爱心原样保留，
  // 中间浅粉长条按字数拉长，可以在控制台切换自动 / 短 / 长。
  { id: 'mumu2', name: '沐沐的专属气泡2', keyword: '切换沐沐的专属气泡2', image: '/danmaku/bubbles/mumu2.png', ratio: 1338 / 530, box: { left: 30.34, right: 19.58, top: 41.32, bottom: 17.17 }, cap: { left: 40.06, right: 22.57 }, length: 'auto', width: 600, color: '#7a3a52', font: 100, who: 'all' }
];
// 换过图的内置气泡：老图片地址 → 内置气泡 id。存着老图的气泡换成新图和新的切线位置（名字、口令、字号这些自己改过的保留）。
const RETIRED_IMAGES = { '/danmaku/bubbles/susu.png': 'susu', '/danmaku/bubbles/susu-v2.png': 'susu', '/danmaku/bubbles/susu-v3.png': 'susu' };
function upgradeBuiltinImage(bubble) {
  const def = BUILTIN_BUBBLES.find(b => b.id === RETIRED_IMAGES[bubble.image]);
  return def ? bubbleOf({ ...bubble, image: def.image, ratio: def.ratio, box: def.box, cap: def.cap, tile: def.tile, fixed: def.fixed, short: def.short, align: def.align }, bubble.id) : bubble;
}
function addBuiltins(state) {
  const seeded = new Set(state.seeded);
  // 倒着放到最前面：全新安装时顺序和列表一致，老用户新加的内置气泡排在最前。
  for (const item of [...BUILTIN_BUBBLES].reverse()) {
    if (seeded.has(item.id)) continue;
    seeded.add(item.id);
    const clash = state.bubbles.some(b => b.id === item.id || b.name === item.name || b.keyword === item.keyword);
    if (!clash && state.bubbles.length < MAX_BUBBLES) state.bubbles.unshift(bubbleOf(item, item.id));
  }
  // 萝卜专属气泡必须在：删过的补回列表最后
  if (!state.bubbles.some(b => b.id === LOCKED)) {
    const item = BUILTIN_BUBBLES.find(b => b.id === LOCKED);
    if (!state.bubbles.some(b => b.name === item.name || b.keyword === item.keyword)) state.bubbles.push(bubbleOf(item, item.id));
  }
  state.seeded = [...seeded];
  return state;
}
const userKey = event => {
  const uid = String(event.uid ?? '');
  if (uid && uid !== '0') return `${event.platform || ''}:${uid}`;
  return event.user ? `name:${String(event.user).slice(0, 100)}` : '';
};
const allowed = (bubble, event) => bubble.who === 'all' || (bubble.who === 'guard' ? event.guard > 0 : event.guard > 0 || event.medalLevel > 0 || event.fansLevel > 0);
const WHO_TEXT = { fans: '粉丝牌 / 粉丝团', guard: '舰长及以上' };

class DanmakuBoard extends EventEmitter {
  constructor(dir) {
    super();
    this.file = path.join(dir, 'danmaku.json');
    this.state = { settings: settingsOf(), float: floatOf(), room: '', rooms: {}, background: backgroundOf(), bubbles: [], users: {}, seeded: [] };
  }
  async init() {
    const saved = await readJson(this.file, null);
    if (saved && typeof saved === 'object') {
      const bubbles = [];
      for (const item of Array.isArray(saved.bubbles) ? saved.bubbles.slice(0, MAX_BUBBLES) : []) { try { if (item?.image) bubbles.push(upgradeBuiltinImage(bubbleOf(item, item.id))); } catch {} }
      const ids = new Set(bubbles.map(b => b.id)), users = {};
      for (const [key, id] of Object.entries(saved.users && typeof saved.users === 'object' ? saved.users : {})) if (ids.has(id) && Object.keys(users).length < MAX_USERS) users[key] = id;
      const seeded = Array.isArray(saved.seeded) ? saved.seeded.filter(id => typeof id === 'string').slice(0, 50) : [];
      const rooms = savedRooms(saved.rooms), room = rooms[saved.room] ? saved.room : '';
      this.state = { settings: settingsOf(saved.settings), float: savedFloat(saved.float), room, rooms, background: backgroundOf(saved.background), bubbles, users, seeded };
    }
    addBuiltins(this.state);
    return this;
  }
  // 画面拿到的状态：观众名单不发，每条消息由服务端标好用哪个气泡。
  snapshot() {
    const { settings, float, room, rooms, background, bubbles, users } = this.state;
    const builtin = new Set(BUILTIN_BUBBLES.map(b => b.id));
    const used = {};
    for (const id of Object.values(users)) used[id] = (used[id] || 0) + 1;
    return { settings, float, float_room: room ? { id: room, name: rooms[room].name } : null, background, bubbles: bubbles.map(b => ({ ...b, users: used[b.id] || 0, builtin: builtin.has(b.id), locked: b.id === LOCKED })) };
  }
  // 连上一个直播间：换成这个直播间自己存的飘屏样子；头一次连的先沿用现在的样子，之后各改各的。
  // 断开以后还算在上一个直播间名下，这时改的样子也存给它。
  useRoom(id, name = '') {
    // 加个前缀：纯数字当键会被按大小重排，就分不清哪个是最近连过的了。
    id = id ? `u:${String(id).slice(0, 110)}` : ''; name = String(name || '').slice(0, 60);
    const { rooms } = this.state;
    if (!id || id === this.state.room && (!name || name === rooms[id].name)) return false;
    const entry = { name: name || rooms[id]?.name || '', float: rooms[id]?.float || this.state.float };
    const others = Object.entries(rooms).filter(([key]) => key !== id).slice(-(MAX_ROOMS - 1));
    this.state = { ...this.state, room: id, rooms: { ...Object.fromEntries(others), [id]: entry }, float: entry.float };
    this.queueSave();
    return true;
  }
  queueSave() {
    this.saving = (this.saving || Promise.resolve()).then(() => this.save()).catch(error => this.emit('error-message', error.message));
    return this.saving;
  }
  async save() {
    await atomicJson(this.file, { version: 1, ...this.state });
    this.emit('state', this.snapshot());
  }
  async action(input = {}) {
    const next = structuredClone(this.state);
    if (input.action === 'settings') next.settings = settingsOf({ ...next.settings, ...input.settings });
    else if (input.action === 'float') {
      next.float = floatOf({ ...next.float, ...input.float });
      if (next.room) next.rooms[next.room].float = next.float;
    }
    else if (input.action === 'background') next.background = backgroundOf({ ...next.background, ...input.background });
    else if (input.action === 'save_bubble') {
      const bubble = bubbleOf(input.bubble || {});
      if (!bubble.image) throw new Error('请先上传气泡图片');
      const index = next.bubbles.findIndex(b => b.id === bubble.id);
      if (index >= 0 && typeof input.bubble?.on !== 'boolean') bubble.on = next.bubbles[index].on; // 编辑时没带开关就保持原样
      if (index < 0 && next.bubbles.length >= MAX_BUBBLES) throw new Error(`最多 ${MAX_BUBBLES} 个定制气泡`);
      const clash = next.bubbles.find(b => b.id !== bubble.id && (b.keyword === bubble.keyword || b.name === bubble.name));
      if (clash) throw new Error(`「${clash.name}」已经用了这个名字或口令`);
      if (RESET_WORDS.includes(bubble.keyword)) throw new Error('这个口令留给「换回默认气泡」了');
      if (index < 0) next.bubbles.push(bubble); else next.bubbles[index] = bubble;
    } else if (input.action === 'bubble_length') {
      const bubble = next.bubbles.find(b => b.id === input.id);
      if (!bubble?.length || !LENGTHS.includes(input.length)) throw new Error('这个气泡不能切换长短');
      bubble.length = input.length;
    } else if (input.action === 'bubble_on') {
      const bubble = next.bubbles.find(b => b.id === input.id);
      if (!bubble) throw new Error('找不到这个气泡');
      if (bubble.id === LOCKED && input.on === false) throw new Error('萝卜专属气泡必须使用，不能收起来');
      bubble.on = bubble.id === LOCKED || input.on !== false;
    } else if (input.action === 'delete_bubble') {
      if (input.id === LOCKED) throw new Error('萝卜专属气泡必须使用，不能删除');
      next.bubbles = next.bubbles.filter(b => b.id !== input.id);
      for (const [key, id] of Object.entries(next.users)) if (id === input.id) delete next.users[key];
    } else if (input.action === 'clear_users') {
      next.users = input.id ? Object.fromEntries(Object.entries(next.users).filter(([, id]) => id !== input.id)) : {};
    } else throw new Error('弹幕姬操作无效');
    this.state = next;
    await this.save();
    return this.snapshot();
  }
  // 观众发「切换萝卜专属气泡」就换上；发「切换默认气泡」换回。返回要在画面上提示的话，不是口令返回 null。
  // 同步改状态（这条消息马上就要推给画面），存盘在后台排队。
  command(event) {
    if (event.type !== 'chat' || event.superChat) return null;
    const said = String(event.text || '').trim(), key = userKey(event);
    if (!key) return null;
    if (RESET_WORDS.includes(said)) {
      if (!this.state.users[key]) return { text: '现在用的就是默认气泡' };
      delete this.state.users[key]; this.queueSave();
      return { text: '换回了默认气泡' };
    }
    // 收纳起来的气泡口令不管用（就当普通弹幕）
    const bubble = this.state.bubbles.find(b => b.keyword === said && b.on);
    if (!bubble) return null;
    if (!allowed(bubble, event)) return { text: `还不能用「${bubble.name}」，${WHO_TEXT[bubble.who]}才能用` };
    if (this.state.users[key] !== bubble.id) {
      if (!this.state.users[key] && Object.keys(this.state.users).length >= MAX_USERS) return { text: '定制气泡的人数满了，请主播清理一下' };
      this.state.users[key] = bubble.id; this.queueSave();
    }
    return { text: `换上了「${bubble.name}」气泡`, bubble: bubble.id };
  }
  // 这位观众现在用哪个定制气泡（没有或没资格了返回空）。
  bubbleFor(event) {
    const id = this.state.users[userKey(event)];
    const bubble = id && this.state.bubbles.find(b => b.id === id);
    return bubble && bubble.on && allowed(bubble, event) ? bubble.id : '';
  }
}

module.exports = { DanmakuBoard, BUILTIN_BUBBLES, settingsOf, floatOf, backgroundOf, bubbleOf, RESET_WORDS };
