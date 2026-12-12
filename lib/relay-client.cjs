// 一键外网扫码 · 控制台这头：主动连上小萝卜的中转服务器（relay/relay.cjs），观众扫码就能从外网进来，主播不用装内网穿透。
// 只回应观众扫码要用的页面（openFile）和游戏连接（openSocket），控制台的其他接口从这条路进不来。
const path = require('node:path');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { atomicJson, readJson } = require('./storage.cjs');

// 中转服务器的地址；服务器部署好、域名定下来后填上。空着时控制台不显示「外网扫码」。
const RELAY_URL = 'https://play.luobo-console.top';
const IDLE_MS = 70000, MAX_VIEWERS = 300;

// 一个观众的连接，长得像 ws，直接交给各游戏的 hub 用。
class ViewerSocket extends EventEmitter {
  constructor(link, id) { super(); this.link = link; this.id = id; this.readyState = 1; }
  get bufferedAmount() { return this.link.bufferedAmount; }
  send(data) { if (this.readyState === 1) this.link.say({ t: 'msg', id: this.id, d: String(data) }); }
  close(code, reason) { if (this.readyState !== 1) return; this.link.say({ t: 'close', id: this.id, code, reason }); this.gone(code); }
  terminate() { this.close(); }
  gone(code = 1006) { if (this.readyState === 3) return; this.readyState = 3; this.link.viewers.delete(this.id); this.emit('close', code); }
}

class RelayClient extends EventEmitter {
  // license()：{ok, code, reason}，没激活时给出原因；openFile(pathname) → {status,type,body}|null；openSocket(pathname, url, ws) → 接没接
  // needed()：现在有没有游戏要用扫码。主播没手动开关过（choice 是 null）时，要用就自动连、不用就断开。
  constructor(dataDir, { url = RELAY_URL, license, needed = () => false, openFile, openSocket, log = () => {}, retryMs = 1500 }) {
    super();
    Object.assign(this, { file: path.join(dataDir, 'relay.json'), url, license, needed, openFile, openSocket, log, retryMs });
    this.choice = null; this.need = false; this.status = 'off'; this.error = ''; this.base = ''; this.room = '';
    this.ws = null; this.viewers = new Map(); this.timer = null; this.tries = 0; this.closed = false;
  }
  get available() { return !!this.url; }
  // 老版本默认关、要手动点；新版本默认自动，所以只认新版本存下的手动开关（v: 2）。
  async init() { const saved = await readJson(this.file, {}); if (saved?.v === 2 && typeof saved.enabled === 'boolean') this.choice = saved.enabled; return this; }
  get enabled() { return this.choice ?? this.need; }
  start() { this.need = !!this.needed(); this.relicense(); }
  // 游戏开关、参加方式变了：要不要连重新看一遍，没变就什么都不做。
  sync() { const need = !!this.needed(); if (need === this.need) return; this.need = need; this.relicense(); }
  snapshot() { return { available: this.available, locked: !this.license().ok, enabled: this.enabled, auto: this.choice === null, status: this.status, error: this.error, online: this.status === 'online', viewers: this.viewers.size }; }
  link(suffix) { return this.status === 'online' ? `${this.base}${suffix}&r=${this.room}` : ''; }
  set(status, error = '') { if (this.status === status && this.error === error) return; this.status = status; this.error = error; this.emit('change', this.snapshot()); }
  async setEnabled(on) {
    if (on && !this.available) throw new Error('这个版本还没有开放外网扫码');
    if (on) { const check = this.license(); if (!check.ok) throw new Error(check.reason); }
    const previous = this.choice; this.choice = on === true;
    try { await atomicJson(this.file, { v: 2, enabled: this.choice }); } catch (error) { this.choice = previous; throw error; }
    this.drop();
    if (this.enabled) this.connect(); else this.set('off');
    return this.snapshot();
  }
  // 激活、续期、到期后重新判断一次。
  relicense() {
    if (this.closed || !this.available) return;
    if (!this.enabled) { this.drop(); return this.set('off'); }
    const check = this.license();
    // 自动模式下没授权不算出错，页面上照样是「去激活」
    if (!check.ok) { this.drop(); this.set(this.choice === null ? 'off' : 'denied', this.choice === null ? '' : check.reason); }
    else if (check.code !== this.usedCode || !this.ws && !this.timer) { this.drop(); this.connect(); }
  }
  drop() {
    clearTimeout(this.timer); this.timer = null; clearTimeout(this.idle);
    const ws = this.ws; this.ws = null;
    for (const viewer of [...this.viewers.values()]) viewer.gone();
    if (ws) { ws.removeAllListeners(); ws.on('error', () => {}); ws.terminate(); }
  }
  get bufferedAmount() { return this.ws?.bufferedAmount || 0; }
  say(message) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message)); }
  connect() {
    if (this.closed || !this.available) return;
    const check = this.license();
    if (!check.ok) return this.set('denied', check.reason);
    this.usedCode = check.code;
    if (this.status !== 'offline') this.set('connecting');
    const ws = this.ws = new WebSocket(`${this.url.replace(/^http/, 'ws')}/_tunnel`, { handshakeTimeout: 15000, maxPayload: 1 << 20, perMessageDeflate: { threshold: 1024 } });
    const alive = () => { clearTimeout(this.idle); this.idle = setTimeout(() => ws.terminate(), IDLE_MS); this.idle.unref?.(); };
    ws.on('open', () => { alive(); this.say({ t: 'hello', v: 1, code: check.code }); });
    ws.on('ping', alive);
    ws.on('message', raw => { alive(); let m; try { m = JSON.parse(String(raw)); } catch { return; } this.receive(m).catch(error => this.log('warn', 'relay.message_failed', { error })); });
    ws.on('error', error => { this.lastError = error.message; });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.drop();
      if (this.status === 'denied') return;
      this.log('info', 'relay.disconnected', { error: this.lastError });
      this.set('offline', '连不上外网扫码服务器，正在自动重连');
      const wait = Math.min(30000, this.retryMs * 2 ** this.tries++) * (0.8 + Math.random() * 0.4);
      this.timer = setTimeout(() => { this.timer = null; this.connect(); }, wait); this.timer.unref?.();
    });
  }
  async receive(m) {
    if (m.t === 'ready') { this.base = new URL(m.base).origin; this.room = String(m.room); this.tries = 0; this.lastError = ''; this.log('info', 'relay.online', {}); return this.set('online'); }
    if (m.t === 'denied') { this.set('denied', String(m.reason || '服务器拒绝了').slice(0, 100)); return this.drop(); }
    if (m.t === 'get') {
      let file = null; try { file = await this.openFile(String(m.path)); } catch {}
      return this.say(file ? { t: 'file', id: m.id, status: 200, type: file.type, body: Buffer.from(file.body).toString('base64') } : { t: 'file', id: m.id, status: 404 });
    }
    if (m.t === 'open') {
      if (this.viewers.size >= MAX_VIEWERS) return this.say({ t: 'no', id: m.id });
      const viewer = new ViewerSocket(this, m.id);
      const url = new URL(`http://player${String(m.path)}?${String(m.query || '')}`);
      // 先回 ok 再交给游戏：游戏一接上就会发第一份状态，服务器要先把手机那头接好。
      const accept = this.openSocket(url);
      if (!accept) return this.say({ t: 'no', id: m.id });
      this.viewers.set(m.id, viewer); this.say({ t: 'ok', id: m.id });
      return accept(viewer);
    }
    const viewer = this.viewers.get(m.id);
    if (m.t === 'msg') viewer?.emit('message', String(m.d));
    else if (m.t === 'close') viewer?.gone();
  }
  close() { this.closed = true; this.drop(); }
}

module.exports = { RelayClient, RELAY_URL };
