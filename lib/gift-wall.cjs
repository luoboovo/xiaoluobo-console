// 礼物墙：「礼物记录」画面（一条礼物一张卡片，越贵越华丽，自动存图）+「礼物特效」画面（上升抖动、堆满屏、放烟花）。
// 服务器这里只管：认出礼物、算值多少钱、连刷合并、把记录推给两个画面、设置、把画好的卡片图存到电脑上。
// 卡片和特效都在浏览器里画（public/gift-wall/）；卡片图由控制台页面画好传回来，这里按「记录编号 + 数量」去重后写文件。
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readJson, atomicJson } = require('./storage.cjs');
const { safeFace } = require('./avatar.cjs');
const { safeName } = require('./gift-snapshot.cjs');

const MAX_RECORDS = 30, COMBO_MS = 5000, MAX_IMAGE = 3 * 1024 * 1024;
const DEFAULTS = {
  record: { showAvatar: true, max: 9, save: true },
  fx: {
    // 上升抖动：speed 上升速度、sway 左右摇摆、jelly 果冻弹跳、twitch 抽动频率（0 = 不抽）、size 礼物大小，都是倍数
    rise: { on: true, min: 0, speed: 1, sway: 1, jelly: 1, twitch: 1, size: 1 },
    pile: { on: true, min: 10 },
    fireworks: { on: true, min: 100, amount: 1 }
  },
  folder: ''
};
const LIMITS = {
  'record.max': [1, 30, true], 'fx.rise.min': [0, 1000000], 'fx.rise.speed': [0.3, 3], 'fx.rise.sway': [0, 2.5], 'fx.rise.jelly': [0.3, 3], 'fx.rise.twitch': [0, 3], 'fx.rise.size': [0.5, 2],
  'fx.pile.min': [0, 1000000], 'fx.fireworks.min': [0, 1000000], 'fx.fireworks.amount': [0.5, 3]
};
// 大航海没有礼物图，用表情代替
const GUARD_ICONS = { 1: '👑', 2: '🛳️', 3: '⚓' };

// 设置：只收认识的字段，类型不对就报错；没给的沿用原来的
function normalizeSettings(input = {}, base = DEFAULTS, prefix = '') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('礼物墙设置无效');
  const out = {};
  for (const [key, def] of Object.entries(base)) {
    const name = prefix + key, value = input[key];
    if (def && typeof def === 'object') { out[key] = normalizeSettings(value === undefined ? def : value, def, name + '.'); continue; }
    if (value === undefined) { out[key] = def; continue; }
    if (typeof def === 'boolean') { if (typeof value !== 'boolean') throw new Error('礼物墙开关设置无效'); out[key] = value; }
    else if (typeof def === 'number') {
      const [min, max, int] = LIMITS[name];
      if (!Number.isFinite(value) || value < min || value > max || int && !Number.isInteger(value)) throw new Error(`礼物墙设置超出范围（${name}）`);
      out[key] = Math.round(value * 100) / 100;
    } else {
      if (typeof value !== 'string' || value.length > 500 || value && !path.isAbsolute(value)) throw new Error('保存文件夹无效');
      out[key] = value;
    }
  }
  return out;
}
const pad = n => String(n).padStart(2, '0');
const yuanText = yuan => Number.isInteger(yuan) ? String(yuan) : String(Math.round(yuan * 100) / 100);

class GiftWall extends EventEmitter {
  // platform()：当前平台；gifts()：礼物库（找礼物图和单价）；valueOf(event)：这份礼物值多少元（和送礼截图同一套算法）
  // iconOf(gift)：礼物图地址（控制台里是礼物库自己存的那张图，没网也能显示）
  constructor(dataDir, { platform = () => 'bilibili', gifts = () => [], valueOf = () => 0, iconOf = gift => safeFace(String(gift?.icon || '')), defaultFolder = path.join(dataDir, '礼物记录图片'), now = Date.now } = {}) {
    super();
    this.file = path.join(dataDir, 'gift-wall.json');
    Object.assign(this, { platform, gifts, valueOf, iconOf, defaultFolder, now });
    this.seen = new Map(); this.savedKeys = new Set(); this.queue = Promise.resolve();
  }
  async init() {
    const saved = await readJson(this.file, null);
    try { this.settings = normalizeSettings(saved?.settings || {}); } catch { this.settings = normalizeSettings({}); }
    this.records = Array.isArray(saved?.records) ? saved.records.filter(r => r && typeof r === 'object' && typeof r.id === 'string').slice(0, MAX_RECORDS) : [];
    for (const r of this.records) if (r.file) this.savedKeys.add(`${r.id}:${r.count}`);
    return this;
  }
  folder() { return this.settings.folder || this.defaultFolder; }
  snapshot() { return { settings: structuredClone(this.settings), records: this.records.map(r => ({ ...r })), folder: this.folder() }; }
  save() { this.saving = Promise.resolve(this.saving).then(() => atomicJson(this.file, { version: 1, settings: this.settings, records: this.records })).catch(() => {}); return this.saving; }
  changed() { this.emit('state', this.snapshot()); }
  async configure(input) {
    this.settings = normalizeSettings(input, this.settings);
    await this.save(); this.changed(); return this.snapshot();
  }
  duplicate(event) {
    if (!event.transactionId) return false;
    const key = `${event.uid}:${event.giftId}:${event.transactionId}`, now = this.now();
    for (const [id, at] of this.seen) { if (now - at <= 300000) break; this.seen.delete(id); }
    if (this.seen.has(key)) return true;
    this.seen.set(key, now); if (this.seen.size > 5000) this.seen.delete(this.seen.keys().next().value);
    return false;
  }
  // 直播间礼物 → 一条记录。同一个人 5 秒内连刷同一个礼物，合并到上一条（编号不变、数量累加）。
  receive(event) {
    if (!event || event.type !== 'gift' || this.duplicate(event)) return null;
    const count = Number.isSafeInteger(event.count) && event.count > 0 ? event.count : 1;
    const guardBuy = !!event.guardName;
    const ids = [event.giftId, ...(event.giftAliases || [])].filter(Boolean);
    const stored = ids.length ? this.gifts().find(g => ids.includes(g.id)) : this.gifts().find(g => g.name === event.giftName);
    const yuan = Math.round(this.valueOf(event) * 100) / 100;
    const rec = {
      user: String(event.user || '观众').slice(0, 40), uid: String(event.uid || ''),
      face: safeFace(String(event.face || '')), guard: [1, 2, 3].includes(Number(event.guard)) ? Number(event.guard) : 0,
      gift: String(guardBuy ? event.guardName : event.giftName || stored?.name || '礼物').slice(0, 40),
      action: guardBuy ? '开通了' : '投喂', count, yuan
    };
    if (event.blindGiftName) rec.blind = String(event.blindGiftName).slice(0, 40);
    const icon = guardBuy || !stored?.icon ? '' : this.iconOf(stored);
    if (icon) rec.iconUrl = icon; else rec.icon = guardBuy ? GUARD_ICONS[rec.guard] || '⚓' : '🎁';
    return this.add(rec, yuan);
  }
  add(rec, yuan = rec.yuan) {
    const now = this.now(), who = rec.uid && rec.uid !== '0' ? rec.uid : 'name:' + rec.user;
    const same = this.records.find(r => (r.uid && r.uid !== '0' ? r.uid : 'name:' + r.user) === who && r.gift === rec.gift && (r.blind || '') === (rec.blind || '') && !!r.demo === !!rec.demo && now - r.last < COMBO_MS);
    let out;
    if (same) {
      same.count += rec.count; same.yuan = Math.round((same.yuan + yuan) * 100) / 100; same.last = now;
      if (rec.guard) same.guard = rec.guard;
      delete same.file;
      out = same;
    } else {
      out = { id: randomUUID(), time: now, last: now, ...rec };
      this.records.unshift(out); this.records.length = Math.min(this.records.length, MAX_RECORDS);
    }
    this.save();
    // add：这一次新送的部分（连刷时特效只按这一下放，记录卡片按累计的 count / yuan 画）
    this.emit('gift', { ...out, add: { count: rec.count, yuan } });
    return out;
  }
  // 控制台「送一个试试」：假观众送礼，走和真礼物一样的路（记录 + 特效 + 存图）
  // giftId：用礼物库里的礼物（名字、单价、礼物图都按当前平台的礼物库）；没有 giftId 的是开通大航海这种（表情图标 + 价格）
  demoGift(input = {}) {
    if (input.giftId != null) {
      const id = Number(input.giftId), stored = this.gifts().find(g => g.id === id);
      if (!stored) throw new Error('礼物库里没有这个礼物，请先到礼物库刷新');
      const icon = stored.icon ? this.iconOf(stored) : '';
      return { gift: String(stored.name).slice(0, 40), yuan: Math.round(this.valueOf({ type: 'gift', giftId: id, count: 1 }) * 1000) / 1000, ...(icon ? { iconUrl: icon } : { icon: '🎁' }) };
    }
    const yuan = Number(input.yuan);
    if (!Number.isFinite(yuan) || yuan < 0 || yuan > 1000000) throw new Error('礼物价格无效');
    return { gift: String(input.gift || '小心心').slice(0, 40), yuan, icon: String(input.icon || '🎁').slice(0, 8) };
  }
  demo(input = {}) {
    const count = Number.isSafeInteger(input.count) && input.count > 0 && input.count <= 9999 ? input.count : 1;
    const { yuan, ...gift } = this.demoGift(input);
    const rec = { user: String(input.user || '测试观众').slice(0, 40), uid: '', face: '', guard: [1, 2, 3].includes(input.guard) ? input.guard : 0, ...gift, action: input.guardBuy ? '开通了' : '投喂', count, yuan: Math.round(yuan * count * 100) / 100, demo: true };
    if (input.blind) rec.blind = String(input.blind).slice(0, 40);
    return this.add(rec);
  }
  clear() { this.records = []; this.savedKeys.clear(); this.save(); this.changed(); this.emit('clear'); }
  // 卡片图：控制台页面画好传 PNG（data:image/png;base64,…）。同一条记录同一个数量只存一次；连刷后数量变了再存一张新的、删掉旧的。
  saveImage({ id, count, png } = {}) {
    const run = this.queue.then(async () => {
      if (!this.settings.record.save) return { ok: true, skipped: 'off' };
      const rec = this.records.find(r => r.id === id);
      if (!rec) return { ok: true, skipped: 'gone' };
      if (rec.count !== count) return { ok: true, skipped: 'stale' };
      const key = `${id}:${count}`;
      if (this.savedKeys.has(key)) return { ok: true, skipped: 'saved', file: rec.file };
      const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(png || ''));
      const image = match ? Buffer.from(match[1], 'base64') : null;
      if (!image || image.length < 100 || image.length > MAX_IMAGE || image.readUInt32BE(0) !== 0x89504e47) throw new Error('卡片图片无效');
      const when = new Date(rec.time), day = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
      const dir = path.join(this.folder(), day);
      const base = `${pad(when.getHours())}${pad(when.getMinutes())}${pad(when.getSeconds())}_${safeName(rec.user)}_${safeName(rec.blind ? rec.blind + '爆出' + rec.gift : rec.gift)}x${rec.count}_${yuanText(rec.yuan)}元${rec.demo ? '_测试' : ''}`;
      await fs.mkdir(dir, { recursive: true });
      let file = path.join(dir, base + '.png');
      for (let n = 2; await fs.access(file).then(() => true, () => false); n++) file = path.join(dir, `${base}_${n}.png`);
      await fs.writeFile(file, image);
      // 连刷：之前那张数量少的图删掉，只留最终的
      if (rec.oldFile && rec.oldFile !== file) await fs.rm(rec.oldFile, { force: true }).catch(() => {});
      this.savedKeys.add(key); rec.file = file; rec.oldFile = file;
      await this.save(); this.changed();
      return { ok: true, file };
    });
    this.queue = run.catch(() => {});
    return run;
  }
}

module.exports = { GiftWall, normalizeSettings, DEFAULTS };
