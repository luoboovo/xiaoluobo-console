const { WebSocketServer } = require('ws');

// 像素大富翁的扫码玩家：手机打开 /fuweng/play/?k=访问码，经这里的 WebSocket 加入、选棋子、摇骰子、做选择。
// 本机控制台端口和「公网只读访问」端口都接（外面的观众走公网端口，内网穿透也转到那个端口）；只认访问码，不给控制台的其他接口。
// 主播端：控制台打开 /fuweng/play/#host=凭证，连 /fuweng/socket?h=凭证；只在本机端口认，换新扫码链接也不断。
// 手机 → {type:'claim'(点号码入座)|'join'(主播端)|'piece'|'rename'|'roll'|'answer'|'leave'|'auth'|'ping', ...}；
// 这里 → {type:'state', state} / {type:'joined', token} / {type:'cue', cue} / {type:'error', message} / {type:'auth-failed'}。
const MAX_CONNECTIONS = 300, ACTION_GAP_MS = 250;
const PHONE_CUES = new Set(['turn', 'roll', 'result', 'turn-end', 'finish']);

class FuwengHub {
  // allowed：「像素大富翁」解锁了没有（没解锁时手机、主播端都不能操作，跟弹幕一样）
  constructor({ game, allowed = () => true } = {}) {
    this.current = game; this.allowed = allowed;
    this.sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
    this.conns = new Set(); this.bound = null; this.timer = null;
    // 状态变化很密（每一步都会推）：合并到 120 毫秒推一次
    this.onState = () => { if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.pushState(); }, 120); };
    this.onCue = cue => { if (!PHONE_CUES.has(cue.type)) return; const frame = JSON.stringify({ type: 'cue', cue }); for (const conn of this.conns) this.send(conn, frame); };
    this.onKey = () => { for (const conn of this.conns) if (!conn.host) conn.ws.close(4001, 'key'); };
    this.attach();
  }
  get game() { return this.current(); }
  // 切换平台（B站/抖音各一套游戏）后换绑新游戏，旧连接全部断开让页面重连
  attach() {
    const game = this.game;
    if (this.bound === game) return;
    if (this.bound) { this.bound.off('state', this.onState); this.bound.off('cue', this.onCue); this.bound.off('key', this.onKey); }
    this.bound = game; game.on('state', this.onState); game.on('cue', this.onCue); game.on('key', this.onKey);
    for (const conn of this.conns) conn.ws.terminate();
    this.conns.clear();
  }
  handleUpgrade(req, socket, head, url, { readonly = false } = {}) {
    const hostToken = url.searchParams.get('h'), host = !readonly && !!hostToken && this.bound.checkHost(hostToken);
    if (!host && !this.bound.checkKey(url.searchParams.get('k')) || this.conns.size >= MAX_CONNECTIONS) { socket.destroy(); return; }
    this.sockets.handleUpgrade(req, socket, head, ws => this.setup(ws, host ? hostToken : null));
  }
  // 一键外网扫码来的观众（lib/relay-client.cjs）：只认访问码，主播端不能从这里进。
  remote(url) { return this.bound.checkKey(url.searchParams.get('k')) && this.conns.size < MAX_CONNECTIONS ? ws => this.setup(ws, null) : null; }
  send(conn, frame) { if (conn.ws.readyState === 1 && conn.ws.bufferedAmount < 1024 * 1024) conn.ws.send(frame); }
  stateFor(conn) { return JSON.stringify({ type: 'state', state: this.bound.playerView(conn.token) }); }
  pushState() { for (const conn of this.conns) this.send(conn, this.stateFor(conn)); }
  setup(ws, hostToken) {
    const conn = { ws, token: hostToken, host: !!hostToken, last: 0 };
    this.conns.add(conn);
    this.send(conn, this.stateFor(conn));
    ws.on('message', raw => this.message(conn, raw).catch(error => this.send(conn, JSON.stringify({ type: 'error', message: error.message }))));
    const gone = () => { this.conns.delete(conn); };
    ws.on('close', gone); ws.on('error', () => { gone(); ws.terminate(); });
  }
  async message(conn, raw) {
    let input; try { input = JSON.parse(String(raw)); } catch { throw new Error('消息格式无效'); }
    if (!input || typeof input !== 'object') throw new Error('消息格式无效');
    if (input.type === 'ping') return this.send(conn, '{"type":"pong"}');
    // 页面刷新后用存着的凭证认回自己；凭证不对就当没加入
    if (input.type === 'auth' && conn.host) return this.send(conn, this.stateFor(conn));
    if (input.type === 'auth') {
      if (this.bound.byToken(input.token)) { conn.token = input.token; return this.send(conn, this.stateFor(conn)); }
      return this.send(conn, JSON.stringify({ type: 'auth-failed' }));
    }
    if (!this.allowed()) throw new Error(conn.host ? '「像素大富翁」还没解锁：到 配置 → 授权 里激活' : '主播的「像素大富翁」还没解锁，暂时不能玩');
    const now = Date.now();
    if (now - conn.last < ACTION_GAP_MS) throw new Error('点得太快了，稍等一下');
    conn.last = now;
    const result = await this.bound.playerAction({ ...input, host: conn.host, token: input.type === 'claim' ? conn.token || input.token : conn.token });
    if (result.token) { conn.token = result.token; this.send(conn, JSON.stringify({ type: 'joined', token: result.token })); }
    if (input.type === 'leave' && !conn.host) conn.token = null;
    this.send(conn, this.stateFor(conn));
  }
  close() { clearTimeout(this.timer); for (const conn of this.conns) conn.ws.terminate(); this.conns.clear(); this.sockets.close(); }
}

module.exports = { FuwengHub };
