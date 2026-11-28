// 送礼截图：一次送礼的金额达到设定值，就等一小会儿（让礼物特效出来）把直播间画面截下来存到本地。
// 截图本身由桌面客户端提供（后台静音窗口打开B站直播间，截播放器那一块），网页版控制台只能设置、不能截。暂时只支持B站。
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readJson, atomicJson } = require('./storage.cjs');

const MAX_RECORDS = 30;
const DEFAULTS = { enabled: false, min_yuan: 100, delay_ms: 1000, folder: '' };

function normalizeConfig(input = {}, base = DEFAULTS) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('送礼截图设置无效');
  const next = { ...base, ...input };
  if (typeof next.enabled !== 'boolean') throw new Error('送礼截图开关无效');
  if (!Number.isFinite(next.min_yuan) || next.min_yuan < 0.1 || next.min_yuan > 1000000) throw new Error('截图金额需要 0.1～1000000 元');
  if (!Number.isInteger(next.delay_ms) || next.delay_ms < 0 || next.delay_ms > 10000) throw new Error('截图延迟需要 0～10 秒');
  if (typeof next.folder !== 'string' || next.folder.length > 500 || next.folder && !path.isAbsolute(next.folder)) throw new Error('保存文件夹无效');
  return { enabled: next.enabled, min_yuan: Math.round(next.min_yuan * 100) / 100, delay_ms: next.delay_ms, folder: next.folder };
}
// 文件名里不能有的字符、控制字符都换掉，太长的截断。
const safeName = text => String(text || '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 30) || '观众';
const pad = n => String(n).padStart(2, '0');
const yuanText = yuan => Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2).replace(/0$/, '');

class GiftSnapshot extends EventEmitter {
  constructor(dataDir, { capture = null, viewer = () => null, defaultFolder = path.join(dataDir, '送礼截图'), now = Date.now, timer = setTimeout, platform = () => 'bilibili', gifts = () => [] } = {}) {
    super();
    this.file = path.join(dataDir, 'gift-snapshot.json');
    Object.assign(this, { capture, viewer, defaultFolder, now, timer, platform, gifts });
    this.seen = new Map(); this.pending = null; this.queue = Promise.resolve();
  }
  async init() {
    const saved = await readJson(this.file, null);
    try { this.config = normalizeConfig(saved?.config || {}); } catch { this.config = normalizeConfig({}); }
    this.records = Array.isArray(saved?.records) ? saved.records.filter(r => r && typeof r === 'object').slice(0, MAX_RECORDS) : [];
    return this;
  }
  folder() { return this.config.folder || this.defaultFolder; }
  snapshot() { return { config: structuredClone(this.config), records: structuredClone(this.records), folder: this.folder(), available: !!this.capture, busy: !!this.pending, platform: this.platform(), viewer: this.viewer() }; }
  save() { return atomicJson(this.file, { config: this.config, records: this.records }); }
  changed() { this.emit('state', this.snapshot()); }
  async configure(input) {
    this.config = normalizeConfig(input, this.config);
    await this.save(); this.changed(); return this.snapshot();
  }

  // 这一份礼物值多少元：单价 × 数量（上舰按月数）。B站金瓜子 1000=1 元；抖音 1 抖币=0.1 元；醒目留言本身就是元。盲盒按盒子价。
  valueOf(event) {
    if (event.type === 'chat') return event.superChat ? Math.max(0, Number(event.price) || 0) : 0;
    if (event.type !== 'gift' || event.giftFree) return 0;
    const count = Number.isSafeInteger(event.count) && event.count > 0 ? event.count : 1;
    const ids = [event.giftId, ...(event.giftAliases || [])].filter(Boolean);
    const unit = Number(event.guardPrice) || Number(event.blindGiftPrice) || Number(event.giftPrice) || this.gifts().find(g => ids.includes(g.id))?.price || 0;
    const perYuan = this.platform() === 'douyin' ? 10 : 1000;
    return Math.max(0, unit) * count / perYuan;
  }
  duplicate(event) {
    if (!event.transactionId) return false;
    const key = `${event.uid}:${event.giftId}:${event.transactionId}`, now = this.now();
    for (const [id, at] of this.seen) { if (now - at <= 300000) break; this.seen.delete(id); }
    if (this.seen.has(key)) return true;
    this.seen.set(key, now); if (this.seen.size > 5000) this.seen.delete(this.seen.keys().next().value);
    return false;
  }
  // 直播事件入口：金额够了就安排一次截图。同一时间连着来的大礼并到同一张图里，不连拍一堆。
  receive(event) {
    if (!this.config.enabled || this.platform() !== 'bilibili' || !event || !['gift', 'chat'].includes(event.type) || this.duplicate(event)) return null;
    const yuan = this.valueOf(event);
    if (!(yuan >= this.config.min_yuan)) return null;
    const gift = { user: String(event.user || '观众').slice(0, 40), gift: event.type === 'chat' ? '醒目留言' : String(event.guardName || event.blindGiftName || event.giftName || '礼物').slice(0, 40), count: event.type === 'chat' ? 1 : (Number.isSafeInteger(event.count) && event.count > 0 ? event.count : 1), yuan: Math.round(yuan * 100) / 100 };
    if (this.pending) { this.pending.gifts.push(gift); return this.pending.done; }
    const shot = this.pending = { gifts: [gift], time: this.now() };
    shot.done = new Promise(resolve => this.timer(resolve, this.config.delay_ms)).then(() => this.take(shot.gifts, shot.time)).finally(() => { if (this.pending === shot) this.pending = null; this.changed(); });
    this.changed();
    return shot.done;
  }
  // 「截一张试试」：马上按当前设置截一张。
  test() { return this.take([{ user: '测试', gift: '截图测试', count: 1, yuan: 0 }], this.now(), true); }
  take(gifts, time, throwOnError = false) {
    const run = this.queue.then(async () => {
      const first = gifts[0], when = new Date(time), total = Math.round(gifts.reduce((sum, g) => sum + g.yuan, 0) * 100) / 100;
      const record = { time, user: first.user, gift: first.gift, count: first.count, yuan: total, more: gifts.length - 1 };
      try {
        if (!this.capture) throw new Error('截图需要用「小萝卜游戏控制台.exe」桌面版');
        if (this.platform() !== 'bilibili') throw new Error('抖音直播间暂时不支持送礼截图');
        const png = await this.capture();
        if (!Buffer.isBuffer(png) || !png.length) throw new Error('截到的画面是空的，请确认要截的窗口没有最小化');
        const day = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
        const name = `${pad(when.getHours())}${pad(when.getMinutes())}${pad(when.getSeconds())}_${safeName(first.user)}_${safeName(first.gift)}x${first.count}_${yuanText(total)}元${gifts.length > 1 ? `_等${gifts.length}份` : ''}`;
        const dir = path.join(this.folder(), day);
        await fs.mkdir(dir, { recursive: true });
        let file = path.join(dir, name + '.png');
        for (let i = 2; await fs.access(file).then(() => true, () => false); i++) file = path.join(dir, `${name}_${i}.png`);
        await fs.writeFile(file, png);
        record.file = file;
      } catch (error) {
        record.error = error.message;
        if (throwOnError) throw error;
      } finally {
        if (!throwOnError || record.file) { this.records.unshift(record); this.records.length = Math.min(this.records.length, MAX_RECORDS); await this.save().catch(() => {}); this.changed(); }
      }
      return record;
    });
    this.queue = run.catch(() => {});
    return run;
  }
  async close() { await this.pending?.done; await this.queue; }
}
module.exports = { GiftSnapshot, normalizeConfig, safeName, DEFAULTS };
