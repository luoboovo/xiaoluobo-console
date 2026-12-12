const { WebSocketServer } = require('ws');

// 你画我猜的观众链接：观众手机打开 /draw/?k=访问码，经这里的 WebSocket 坐下、选词、画画、猜词。
// 本机控制台端口和「公网只读访问」端口都接这个地址（外面的观众走公网端口）；只认访问码，不给控制台的其他接口。
// 消息都是一行 JSON：观众 → {type:'claim'|'auth'|'leave'|'choose'|'refresh'|'guess'|'ink', ...}；
// 这里 → {type:'state', state} / {type:'ink', op} / {type:'claimed', seat, token, session} / {type:'error', message}。
const GUESS_GAP_MS = 800, REFRESH_GAP_MS = 600, MAX_CONNECTIONS = 300;

class DrawGuessHub {
  constructor({ game, diagnostics } = {}) {
    this.current = game; this.diagnostics = diagnostics;
    this.sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.conns = new Set(); this.bound = null;
    this.onState = () => this.pushState();
    this.onInk = (op, seat) => { const frame = JSON.stringify({ type: 'ink', op }); for (const conn of this.conns) if (conn.seat !== seat || !conn.token || !this.isDrawer(conn)) this.send(conn, frame); };
    this.attach();
  }
  get game() { return this.current(); }
  // 切换平台（B站/抖音各一套游戏）后换绑新游戏，旧连接全部断开让页面重连。
  attach() {
    const game = this.game;
    if (this.bound === game) return;
    if (this.bound) { this.bound.off('state', this.onState); this.bound.off('ink', this.onInk); }
    this.bound = game; game.on('state', this.onState); game.on('ink', this.onInk);
    for (const conn of this.conns) conn.ws.terminate();
    this.conns.clear(); this.syncPresence();
  }
  isDrawer(conn) { const t = this.bound.state.turn, me = this.bound.bySeat(conn.seat); return !!(t && me && t.drawer_id === me.id && me.claim === conn.token); }
  key() { return this.bound.state.key; }
  accepts(url) { const k = url.searchParams.get('k'); return typeof k === 'string' && k.length > 0 && k === this.key(); }
  handleUpgrade(req, socket, head, url) {
    if (!this.accepts(url) || this.conns.size >= MAX_CONNECTIONS) { socket.destroy(); return; }
    this.sockets.handleUpgrade(req, socket, head, ws => this.setup(ws));
  }
  // 一键外网扫码来的观众（lib/relay-client.cjs）：能进就返回接手连接的函数。
  remote(url) { return this.accepts(url) && this.conns.size < MAX_CONNECTIONS ? ws => this.setup(ws) : null; }
  send(conn, frame) { if (conn.ws.readyState === 1 && conn.ws.bufferedAmount < 1024 * 1024) conn.ws.send(frame); }
  stateFor(conn) {
    const view = this.bound.playerView(conn.seat, conn.token);
    if (conn.seat && !view.me) { conn.seat = null; conn.token = null; }
    return JSON.stringify({ type: 'state', state: view });
  }
  pushState() {
    const before = this.presenceStamp();
    for (const conn of this.conns) this.send(conn, this.stateFor(conn));
    if (this.presenceStamp() !== before) this.syncPresence();
  }
  presenceStamp() { return [...this.conns].map(conn => conn.seat || 0).sort((a, b) => a - b).join(','); }
  syncPresence() {
    const counts = new Map();
    for (const conn of this.conns) if (conn.seat) counts.set(conn.seat, (counts.get(conn.seat) || 0) + 1);
    this.bound.setPresence(counts);
  }
  setup(ws) {
    const conn = { ws, seat: null, token: null, lastGuess: 0 };
    this.conns.add(conn);
    this.send(conn, this.stateFor(conn));
    this.send(conn, JSON.stringify({ type: 'ink', op: this.bound.inkSnapshot() }));
    ws.on('message', raw => this.message(conn, raw).catch(error => this.send(conn, JSON.stringify({ type: 'error', message: error.message }))));
    const gone = () => { if (!this.conns.delete(conn)) return; this.syncPresence(); };
    ws.on('close', gone); ws.on('error', () => { gone(); ws.terminate(); });
  }
  bind(conn, seat, token) {
    conn.seat = seat; conn.token = token;
    this.syncPresence();
    this.send(conn, this.stateFor(conn));
  }
  async message(conn, raw) {
    let input; try { input = JSON.parse(String(raw)); } catch { throw new Error('消息格式无效'); }
    if (!input || typeof input !== 'object') throw new Error('消息格式无效');
    const game = this.bound;
    switch (input.type) {
      case 'ping': return this.send(conn, '{"type":"pong"}');
      // 页面刷新后用存着的号码和凭证自动坐回去；凭证不对就当没坐下。
      case 'auth': {
        // 主播画板只带凭证（不知道主播是几号），按凭证找座位
        const me = Number.isInteger(input.seat) ? game.bySeat(input.seat) : typeof input.token === 'string' && input.token ? game.state.players.find(p => p.claim === input.token) : null;
        if (me && typeof input.token === 'string' && me.claim && me.claim === input.token) return this.bind(conn, me.seat, input.token);
        return this.send(conn, JSON.stringify({ type: 'auth-failed' }));
      }
      case 'claim': {
        const result = await game.playerAction({ action: 'claim', seat: input.seat, token: typeof input.token === 'string' ? input.token : '' });
        this.send(conn, JSON.stringify({ type: 'claimed', seat: result.seat, token: result.token, session: game.state.session }));
        return this.bind(conn, result.seat, result.token);
      }
      case 'leave': {
        if (conn.seat) await game.playerAction({ action: 'leave', seat: conn.seat, token: conn.token });
        conn.seat = null; conn.token = null; this.syncPresence();
        return this.send(conn, this.stateFor(conn));
      }
      case 'choose': return void await game.playerAction({ action: 'choose', seat: conn.seat, token: conn.token, topic: String(input.topic || ''), index: input.index });
      case 'refresh': {
        const now = Date.now();
        if (now - (conn.lastRefresh || 0) < REFRESH_GAP_MS) return;
        conn.lastRefresh = now;
        return void await game.playerAction({ action: 'refresh', seat: conn.seat, token: conn.token, topic: String(input.topic || '') });
      }
      case 'guess': {
        const now = Date.now();
        if (now - conn.lastGuess < GUESS_GAP_MS) throw new Error('猜得太快了，稍等一下');
        conn.lastGuess = now;
        const result = await game.playerAction({ action: 'guess', seat: conn.seat, token: conn.token, text: typeof input.text === 'string' ? input.text : '' });
        return this.send(conn, JSON.stringify({ type: 'guess-result', correct: !!result?.correct, points: result?.points || 0 }));
      }
      case 'ink': {
        // 画笔很快：错误只回一次提示，不每笔都弹。
        try { game.ink(conn.seat, conn.token, input.op); }
        catch (error) { if (now() - (conn.inkErrorAt || 0) > 3000) { conn.inkErrorAt = now(); throw error; } }
        return;
      }
      default: throw new Error('未知操作');
    }
  }
  close() { for (const conn of this.conns) conn.ws.terminate(); this.conns.clear(); this.sockets.close(); }
}
const now = () => Date.now();

module.exports = { DrawGuessHub };
