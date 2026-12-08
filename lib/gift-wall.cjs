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
const { fontName } = require('./fonts.cjs');

const MAX_RECORDS = 30, COMBO_MS = 5000, MAX_IMAGE = 3 * 1024 * 1024, MAX_LONG_IMAGE = 30 * 1024 * 1024;
// 历史记录：按天一个文件，留一年；长截图一次最多选 31 天、5000 份礼物
const HISTORY_DAYS = 366, MAX_RANGE_DAYS = 31, MAX_HISTORY_RECORDS = 5000, MAX_DAY_RECORDS = 20000;
const FX_KINDS = ['rise', 'pile', 'fireworks'];
const HISTORY_FIELDS = ['id', 'time', 'user', 'face', 'guard', 'fans', 'wealth', 'gift', 'blind', 'action', 'count', 'yuan', 'icon', 'iconUrl', 'demo'];
const DEFAULTS = {
  record: {
    showAvatar: true, max: 9, save: true,
    // 卡片上三块字各用什么字体（空 = 默认的微软雅黑 / 粗体数字）
    fonts: { name: '', line: '', count: '' },
    // 头像框（总督 / 提督 / 舰长三张图）：on 打开；fx 上升特效里的头像也套上框；
    // by 按什么给框：guard 大航海身份（B站）、fans 粉丝团 / 粉丝牌等级、wealth 财富 / 荣耀等级、yuan 这次送了多少元；
    // <by>_1 / _2 / _3：到多少给总督框 / 提督框 / 舰长框（guard 不用填）
    frame: { on: false, fx: true, by: 'guard', fans_1: 20, fans_2: 15, fans_3: 10, wealth_1: 40, wealth_2: 30, wealth_3: 20, yuan_1: 1000, yuan_2: 200, yuan_3: 50 }
  },
  fx: {
    // 上升抖动：speed 上升速度、sway 左右摇摆、jelly 果冻弹跳、twitch 抽动频率（0 = 不抽）、size 礼物大小、fade 往上渐隐（0 = 不淡，越大越早淡），都是倍数
    // amount：每份礼物飘几个（送得多还会再多飘一些）
    // avatar：礼物旁边带不带送礼人的小头像
    rise: { on: true, min: 0, amount: 3, speed: 1, sway: 1, jelly: 1, twitch: 1, size: 1, fade: 1, avatar: true },
    pile: { on: true, min: 10 },
    fireworks: { on: true, min: 100, amount: 1 },
    // 专属规则：先看「指定礼物」，再看「价格范围」，命中了就只放勾选的特效；都没命中按上面的起送金额
    custom: []
  },
  folder: ''
};
const LIMITS = {
  'record.max': [1, 30, true], 'fx.rise.min': [0, 1000000], 'fx.rise.amount': [1, 10, true], 'fx.rise.speed': [0.3, 3], 'fx.rise.sway': [0, 2.5], 'fx.rise.jelly': [0.3, 3], 'fx.rise.twitch': [0, 3], 'fx.rise.size': [0.5, 2], 'fx.rise.fade': [0, 3],
  'record.frame.fans_1': [1, 100, true], 'record.frame.fans_2': [1, 100, true], 'record.frame.fans_3': [1, 100, true],
  'record.frame.wealth_1': [1, 1000, true], 'record.frame.wealth_2': [1, 1000, true], 'record.frame.wealth_3': [1, 1000, true],
  'record.frame.yuan_1': [0, 1000000], 'record.frame.yuan_2': [0, 1000000], 'record.frame.yuan_3': [0, 1000000],
  'fx.pile.min': [0, 1000000], 'fx.fireworks.min': [0, 1000000], 'fx.fireworks.amount': [0.5, 3]
};
const FRAME_BY = ['guard', 'fans', 'wealth', 'yuan'];
// 大航海没有礼物图，用表情代替
const GUARD_ICONS = { 1: '👑', 2: '🛳️', 3: '⚓' };

// 设置：只收认识的字段，类型不对就报错；没给的沿用原来的
function normalizeSettings(input = {}, base = DEFAULTS, prefix = '') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('礼物墙设置无效');
  const out = {};
  for (const [key, def] of Object.entries(base)) {
    const name = prefix + key, value = input[key];
    if (Array.isArray(def)) { out[key] = value === undefined ? structuredClone(def) : normalizeCustom(value); continue; }
    if (def && typeof def === 'object') { out[key] = normalizeSettings(value === undefined ? def : value, def, name + '.'); continue; }
    if (value === undefined) { out[key] = def; continue; }
    if (typeof def === 'boolean') { if (typeof value !== 'boolean') throw new Error('礼物墙开关设置无效'); out[key] = value; }
    else if (typeof def === 'number') {
      const [min, max, int] = LIMITS[name];
      if (!Number.isFinite(value) || value < min || value > max || int && !Number.isInteger(value)) throw new Error(`礼物墙设置超出范围（${name}）`);
      out[key] = Math.round(value * 100) / 100;
    } else if (name.startsWith('record.fonts.')) out[key] = fontName(value, '礼物墙字体');
    else if (name === 'record.frame.by') {
      if (!FRAME_BY.includes(value)) throw new Error('头像框按什么给的设置无效');
      out[key] = value;
    } else {
      if (typeof value !== 'string' || value.length > 500 || value && !path.isAbsolute(value)) throw new Error('保存文件夹无效');
      out[key] = value;
    }
  }
  return out;
}
// 专属特效规则：{ type:'gift', gift:'小花花', fx:[…] } 或 { type:'range', min:元, max:元（0 = 不限）, fx:[…] }；fx 为空 = 不放特效
function normalizeCustom(list) {
  if (!Array.isArray(list) || list.length > 30) throw new Error('专属特效规则无效（最多 30 条）');
  return list.map(rule => {
    if (!rule || typeof rule !== 'object' || !['gift', 'range'].includes(rule.type)) throw new Error('专属特效规则无效');
    if (!Array.isArray(rule.fx) || rule.fx.some(k => !FX_KINDS.includes(k))) throw new Error('专属规则的特效无效');
    const fx = FX_KINDS.filter(k => rule.fx.includes(k));
    if (rule.type === 'gift') {
      if (rule.gift !== undefined && typeof rule.gift !== 'string') throw new Error('专属规则的礼物名无效');
      return { type: 'gift', gift: String(rule.gift || '').trim().slice(0, 40), fx };
    }
    const min = rule.min ?? 0, max = rule.max ?? 0;
    if (![min, max].every(v => Number.isFinite(v) && v >= 0 && v <= 1000000)) throw new Error('专属规则的价格超出范围');
    if (max > 0 && max <= min) throw new Error('价格范围不对：最高要比最低大（最高填 0 表示不限）');
    return { type: 'range', min: Math.round(min * 100) / 100, max: Math.round(max * 100) / 100, fx };
  });
}
const dayOf = time => { const d = new Date(time); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const pad = n => String(n).padStart(2, '0');
const level = (value, max) => { const n = Number(value); return Number.isInteger(n) && n > 0 && n <= max ? n : 0; };
const yuanText = yuan => Number.isInteger(yuan) ? String(yuan) : String(Math.round(yuan * 100) / 100);

class GiftWall extends EventEmitter {
  // platform()：当前平台；gifts()：礼物库（找礼物图和单价）；valueOf(event)：这份礼物值多少元（和送礼截图同一套算法）
  // iconOf(gift)：礼物图地址（控制台里是礼物库自己存的那张图，没网也能显示）
  constructor(dataDir, { platform = () => 'bilibili', gifts = () => [], valueOf = () => 0, iconOf = gift => safeFace(String(gift?.icon || '')), defaultFolder = path.join(dataDir, '礼物记录图片'), now = Date.now } = {}) {
    super();
    this.file = path.join(dataDir, 'gift-wall.json');
    Object.assign(this, { platform, gifts, valueOf, iconOf, defaultFolder, now });
    this.seen = new Map(); this.savedKeys = new Set(); this.queue = Promise.resolve();
    // 历史：最近用到的几天放内存里，改了 0.8 秒后写盘
    this.historyDir = path.join(dataDir, 'gift-wall-history'); this.days = new Map(); this.dirtyDays = new Set(); this.flushTimer = null; this.historyQueue = Promise.resolve();
  }
  async init() {
    const saved = await readJson(this.file, null);
    try { this.settings = normalizeSettings(saved?.settings || {}); } catch { this.settings = normalizeSettings({}); }
    this.records = Array.isArray(saved?.records) ? saved.records.filter(r => r && typeof r === 'object' && typeof r.id === 'string').slice(0, MAX_RECORDS) : [];
    for (const r of this.records) if (r.file) this.savedKeys.add(`${r.id}:${r.count}`);
    await this.pruneHistory().catch(() => {});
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
      // 粉丝团等级（抖音）/ 粉丝牌等级（B站）、财富 / 荣耀等级：头像框可以按这两个给
      fans: level(event.fansLevel || event.medalLevel, 100), wealth: level(event.wealthLevel, 1000),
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
      if (rec.fans) same.fans = rec.fans;
      if (rec.wealth) same.wealth = rec.wealth;
      delete same.file;
      out = same;
    } else {
      out = { id: randomUUID(), time: now, last: now, ...rec };
      this.records.unshift(out); this.records.length = Math.min(this.records.length, MAX_RECORDS);
    }
    this.save(); this.remember(out);
    // add：这一次新送的部分（连刷时特效只按这一下放，记录卡片按累计的 count / yuan 画）
    // fx：这一下放哪几种特效（专属规则 > 起送金额），特效画面照着放
    this.emit('gift', { ...out, add: { count: rec.count, yuan }, fx: this.effectsFor(out, yuan) });
    return out;
  }
  effectsFor(rec, yuan) {
    const fx = this.settings.fx, custom = fx.custom || [];
    const byGift = custom.find(r => r.type === 'gift' && r.gift && (r.gift === rec.gift || r.gift === rec.blind));
    if (byGift) return [...byGift.fx];
    const byRange = custom.find(r => r.type === 'range' && yuan >= r.min && (!r.max || yuan < r.max));
    if (byRange) return [...byRange.fx];
    return FX_KINDS.filter(k => fx[k].on && yuan >= fx[k].min);
  }

  // —— 历史（长截图用）：清屏只清画面，历史一直留着 ——
  loadDay(day) {
    if (!this.days.has(day)) this.days.set(day, readJson(path.join(this.historyDir, day + '.json'), null).then(doc => new Map((Array.isArray(doc?.records) ? doc.records : []).filter(r => r && typeof r.id === 'string').map(r => [r.id, r]))));
    return this.days.get(day);
  }
  remember(rec) {
    const entry = {}; for (const k of HISTORY_FIELDS) if (rec[k] !== undefined && rec[k] !== '') entry[k] = rec[k];
    const day = dayOf(rec.time);
    this.historyQueue = this.historyQueue.then(async () => {
      const map = await this.loadDay(day);
      if (map.size >= MAX_DAY_RECORDS && !map.has(entry.id)) return;
      map.set(entry.id, entry); this.dirtyDays.add(day);
      if (!this.flushTimer) { this.flushTimer = setTimeout(() => this.flushHistory(), 800); this.flushTimer.unref?.(); }
    }).catch(() => {});
  }
  flushHistory() {
    clearTimeout(this.flushTimer); this.flushTimer = null;
    this.historyQueue = this.historyQueue.then(async () => {
      for (const day of [...this.dirtyDays]) {
        this.dirtyDays.delete(day);
        const map = await this.loadDay(day);
        await fs.mkdir(this.historyDir, { recursive: true });
        await atomicJson(path.join(this.historyDir, day + '.json'), { version: 1, day, records: [...map.values()] });
      }
      // 内存里只留今天和还没写完的
      const today = dayOf(this.now());
      for (const day of [...this.days.keys()]) if (day !== today && !this.dirtyDays.has(day)) this.days.delete(day);
    }).catch(() => {});
    return this.historyQueue;
  }
  async pruneHistory() {
    const oldest = dayOf(this.now() - HISTORY_DAYS * 86400000);
    for (const name of await fs.readdir(this.historyDir).catch(() => [])) {
      const day = name.replace(/\.json$/, '');
      if (DAY_RE.test(day) && day < oldest) await fs.rm(path.join(this.historyDir, name), { force: true });
    }
  }
  // from / to：YYYY-MM-DD（含两头）；demo：要不要带「试试」送的
  async history({ from, to, demo = false } = {}) {
    if (!DAY_RE.test(String(from)) || !DAY_RE.test(String(to)) || from > to) throw new Error('日期无效');
    const start = new Date(from + 'T00:00:00'), end = new Date(to + 'T00:00:00');
    const span = Math.round((end - start) / 86400000) + 1;
    if (!(span >= 1) || span > MAX_RANGE_DAYS) throw new Error(`一次最多选 ${MAX_RANGE_DAYS} 天`);
    await this.flushHistory();
    const records = [], days = [];
    for (let i = 0; i < span; i++) {
      const day = dayOf(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i).getTime());
      const list = [...(await this.loadDay(day)).values()].filter(r => demo || !r.demo).sort((a, b) => a.time - b.time);
      if (list.length) days.push({ day, count: list.length, yuan: Math.round(list.reduce((s, r) => s + (r.yuan || 0), 0) * 100) / 100 });
      records.push(...list);
      if (records.length > MAX_HISTORY_RECORDS) throw new Error(`选的这几天礼物太多了（超过 ${MAX_HISTORY_RECORDS} 份），少选几天试试`);
    }
    await this.flushHistory();
    return { from, to, records, days, total: { count: records.length, yuan: Math.round(records.reduce((s, r) => s + (r.yuan || 0), 0) * 100) / 100 } };
  }
  longFolder() { return path.join(this.folder(), '长截图'); }
  // 长截图：控制台画好一张一张传回来（礼物多时分成好几张）
  async saveLongImage({ from, to, part = 1, total = 1, png } = {}) {
    if (!DAY_RE.test(String(from)) || !DAY_RE.test(String(to))) throw new Error('日期无效');
    if (![part, total].every(Number.isSafeInteger) || part < 1 || total < 1 || part > total || total > 200) throw new Error('长截图张数无效');
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(png || ''));
    const image = match ? Buffer.from(match[1], 'base64') : null;
    if (!image || image.length < 100 || image.length > MAX_LONG_IMAGE || image.readUInt32BE(0) !== 0x89504e47) throw new Error('长截图图片无效');
    const dir = this.longFolder(), base = `礼物长图_${from === to ? from : from + '至' + to}${total > 1 ? `_第${part}张共${total}张` : ''}`;
    await fs.mkdir(dir, { recursive: true });
    let file = path.join(dir, base + '.png');
    for (let n = 2; await fs.access(file).then(() => true, () => false); n++) file = path.join(dir, `${base}_${n}.png`);
    await fs.writeFile(file, image);
    return { ok: true, file };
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
      // 只记还在列表里的，免得开播一整天越记越多
      if (this.savedKeys.size > 200) this.savedKeys = new Set(this.records.filter(r => r.file).map(r => `${r.id}:${r.count}`));
      await this.save(); this.changed();
      return { ok: true, file };
    });
    this.queue = run.catch(() => {});
    return run;
  }
}

module.exports = { GiftWall, normalizeSettings, DEFAULTS, FX_KINDS };
