// 一键外网扫码 · 服务器中转。主播的控制台主动连上来（/_tunnel），拿到一个房间号；
// 观众手机打开 https://域名/fuweng/play/?k=…&r=房间号，页面和消息经这里转给那台控制台，游戏还是在主播电脑上跑。
// 只转观众扫码要用的页面和连接（你画我猜、像素大富翁），控制台的其他接口不转；不存、不记消息内容。
// 控制台要交有效的激活码（带「像素大富翁」或「你画我猜」或全部功能）才给房间。
//
//   RELAY_BASE=https://play.example.com RELAY_PORT=3390 node relay.cjs
//   RELAY_HOST       监听地址，默认 127.0.0.1（前面放 nginx / Caddy 管 HTTPS）
//   RELAY_DATA       放房间号密钥的文件夹，默认 ./data（别删：删了所有主播的链接都会变）
//   RELAY_TRUST_PROXY=1  从 X-Real-IP 读观众的 IP（前面有 nginx 时才开）
//
// 隧道消息（JSON 文本）：
//   控制台 → {t:'hello',v:1,code}                 这里 → {t:'ready',room,base} / {t:'denied',reason,retry}
//   这里 → {t:'get',id,path}                      控制台 → {t:'file',id,status,type,cache,body(base64)}
//   这里 → {t:'open',id,path,query}               控制台 → {t:'ok',id} / {t:'no',id}
//   两边 {t:'msg',id,d}、{t:'close',id,code,reason}
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { WebSocketServer } = require('ws');
const lib = name => { try { return require(`./lib/${name}`); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; return require(`../lib/${name}`); } };
const L = lib('license.cjs');
const { LICENSE_PUBLIC_KEY, LICENSE_CLOUD_PUBLIC_KEY } = lib('license-key.cjs');
const { UPDATE_BASE_URL } = lib('updater.cjs');

const PAGES = new Set(['/draw/', '/fuweng/play/']);
const FILE = /^\/(?:draw-guess\/(?:player\.js|player\.css|ink\.js)|fuweng\/(?:play\.(?:js|css)|board\.json|assets\/[a-z0-9-]+\.webp))$/;
const SOCKETS = new Set(['/draw/socket', '/fuweng/socket']);
const ROOM = /^[0-9a-z]{10}$/;
const TYPES = /^(?:text\/(?:html|css|javascript)|application\/(?:json|javascript)|image\/webp)(?:;|$)/;
const DEFAULTS = { viewersPerRoom: 300, viewersPerIp: 80, tunnels: 500, cacheBytes: 8 << 20, fileMs: 20000, openMs: 10000, helloMs: 10000, pingMs: 25000, sweepMs: 60000, policyMs: 10 * 60000, messagesPerSecond: 60, messageBurst: 180, failuresPerIp: 20 };

const notice = (title, text) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><h2>${title}</h2><p>${text}</p></body></html>`;

function createRelay({ base, secret, trustProxy = false, licenseKeys = [LICENSE_PUBLIC_KEY, LICENSE_CLOUD_PUBLIC_KEY], policyKey = LICENSE_PUBLIC_KEY, fetchPolicy = null, now = Date.now, log = () => {}, limits = {} }) {
  const max = { ...DEFAULTS, ...limits };
  const origin = new URL(base).origin, host = new URL(base).host, secure = origin.startsWith('https:');
  const rooms = new Map(), perIp = new Map(), failures = new Map();
  let revoked = new Set(), nextId = 1, waiting = 0;
  const tunnels = new WebSocketServer({ noServer: true, maxPayload: 4 << 20, perMessageDeflate: { threshold: 1024 } });
  const viewers = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: { threshold: 1024, serverNoContextTakeover: true, clientNoContextTakeover: true, concurrencyLimit: 4 } });

  // 同一台电脑每次都是同一个房间号，主播的链接和二维码不会变；从机器码算出来，但反推不回去。
  const roomOf = machine => [...crypto.createHmac('sha256', secret).update(machine).digest()].slice(0, 10).map(b => '0123456789abcdefghjkmnpqrstvwxyz'[b & 31]).join('');
  const ipOf = req => trustProxy && req.headers['x-real-ip'] ? String(req.headers['x-real-ip']).trim() : req.socket.remoteAddress || '';
  const cookieRoom = req => /(?:^|;\s*)xlb_room=([0-9a-z]{10})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
  const roomFrom = (req, url) => { const asked = url.searchParams.get('r') || cookieRoom(req); return ROOM.test(asked) ? rooms.get(asked) : undefined; };

  function checkLicense(code) {
    const data = L.verifyLicense(code, licenseKeys);
    if (revoked.has(data.id)) throw new Error('这个授权已经停用');
    if (data.expires && now() > L.expiresAt(data.expires)) throw new Error(`授权已在 ${data.expires} 到期`);
    if (data.features[0] !== '*' && !data.features.includes(L.SCAN_FEATURE)) throw new Error('你的激活码里没有「一键外网扫码」');
    return data;
  }

  // —— 主播的控制台 ——
  const send = (ws, message) => { if (ws.readyState === 1) ws.send(JSON.stringify(message)); };
  function closeRoom(room, code = 1012, reason = 'host-offline') {
    if (rooms.get(room.code) === room) rooms.delete(room.code);
    for (const entry of room.viewers.values()) { clearTimeout(entry.timer); if (entry.ws) entry.ws.close(code, reason); else entry.fail(); }
    for (const entry of room.files.values()) entry.done(null);
    room.viewers.clear(); room.files.clear(); room.cache.clear();
  }
  function acceptTunnel(ws, ip) {
    let room = null; waiting++;
    const settled = () => { if (timer) { clearTimeout(timer); timer = null; waiting--; } };
    let timer = setTimeout(() => ws.terminate(), max.helloMs);
    ws.alive = true; ws.on('pong', () => { ws.alive = true; });
    const ping = setInterval(() => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); }, max.pingMs);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => { settled(); clearInterval(ping); if (room) { closeRoom(room); log('offline', { room: room.code, seconds: Math.round((now() - room.since) / 1000) }); } });
    ws.on('message', raw => {
      let m; try { m = JSON.parse(String(raw)); } catch { return ws.terminate(); }
      if (!m || typeof m !== 'object') return ws.terminate();
      if (!room) {
        if (m.t !== 'hello') return ws.terminate();
        settled();
        let data;
        try { if (m.v !== 1) throw new Error('控制台版本太旧，请更新'); data = checkLicense(m.code); }
        catch (error) {
          failures.set(ip, (failures.get(ip) || 0) + 1);
          send(ws, { t: 'denied', reason: error.message, retry: false }); return ws.close(4003, 'denied');
        }
        const code = roomOf(data.machine), old = rooms.get(code);
        // 同一个激活码又连上来：新的顶掉旧的（重启控制台、断网重连时旧连接可能还没断干净）。
        if (old) { send(old.ws, { t: 'denied', reason: '另一个控制台用同一个激活码开了外网扫码', retry: false }); closeRoom(old); old.ws.close(4002, 'replaced'); }
        room = { code, license: data, ws, since: now(), viewers: new Map(), files: new Map(), cache: new Map(), cacheBytes: 0 };
        rooms.set(code, room);
        log('online', { room: code });
        return send(ws, { t: 'ready', room: code, base: origin });
      }
      if (rooms.get(room.code) !== room) return;
      if (m.t === 'file') return room.files.get(m.id)?.done(m);
      const viewer = room.viewers.get(m.id);
      if (!viewer) return;
      if (m.t === 'ok') viewer.open?.();
      else if (m.t === 'no') viewer.fail();
      else if (m.t === 'msg' && typeof m.d === 'string' && viewer.ws) {
        // 手机网太慢、积压太多：断开让它重连，别把服务器内存撑满。
        if (viewer.ws.bufferedAmount > 2 << 20) viewer.ws.terminate(); else viewer.ws.send(m.d);
      } else if (m.t === 'close') viewer.ws?.close(m.code >= 4000 && m.code < 5000 ? m.code : 1000, String(m.reason || '').slice(0, 40));
    });
  }

  // —— 观众的页面文件：第一次向控制台要，之后用记着的（控制台重连后重新要）——
  function fetchFile(room, pathname) {
    const cached = room.cache.get(pathname);
    if (cached) return cached;
    const work = new Promise(resolve => {
      const id = nextId++;
      const done = m => {
        clearTimeout(timer); room.files.delete(id);
        if (!m || m.status !== 200 || typeof m.body !== 'string' || !TYPES.test(m.type || '')) return resolve(null);
        const body = Buffer.from(m.body, 'base64');
        resolve({ type: m.type, body, etag: `"${crypto.createHash('sha1').update(body).digest('base64url')}"`, gzip: m.type.startsWith('image/') ? null : zlib.gzipSync(body) });
      };
      const timer = setTimeout(() => done(null), max.fileMs);
      room.files.set(id, { done });
      send(room.ws, { t: 'get', id, path: pathname });
    });
    room.cache.set(pathname, work);
    work.then(file => {
      if (file && room.cacheBytes + file.body.length <= max.cacheBytes) room.cacheBytes += file.body.length;
      else room.cache.delete(pathname);
    });
    return work;
  }
  async function handle(req, res) {
    const reply = (status, type, body, headers = {}) => { res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...headers }); res.end(req.method === 'HEAD' ? undefined : body); };
    const page = (status, title, text) => reply(status, 'text/html; charset=utf-8', notice(title, text), { 'Cache-Control': 'no-store' });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', `default-src 'self'; img-src 'self' data: https://*.hdslb.com https://hdslb.com https://*.biliimg.com https://biliimg.com https://*.douyinpic.com https://*.byteimg.com; style-src 'self'; script-src 'self'; connect-src 'self' ${origin.replace(/^http/, 'ws')}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
    if (!['GET', 'HEAD'].includes(req.method)) return page(405, '不支持', '这里只能扫码打开。');
    let url; try { url = new URL(req.url, origin); } catch { return page(400, '地址不对', '请重新扫码。'); }
    if (url.pathname === '/healthz') return reply(200, 'application/json', JSON.stringify({ ok: true, service: 'xiaoluobo-relay' }), { 'Cache-Control': 'no-store' });
    const isPage = PAGES.has(url.pathname);
    if (!isPage && !FILE.test(url.pathname)) return page(404, '小萝卜扫码', '请扫主播直播画面上的二维码进来。');
    const room = roomFrom(req, url);
    if (!room) return page(isPage ? 503 : 404, '主播还没开外网扫码', '可能主播还没开播，或者刚刚断开了。等一下再重新扫码就好。');
    const file = await fetchFile(room, url.pathname);
    if (!file) return page(502, '没打开', '和主播电脑的连接不太稳，刷新一下试试。');
    const headers = { ETag: file.etag, 'Cache-Control': file.type.startsWith('image/') ? 'public, max-age=86400' : 'no-cache', Vary: 'Accept-Encoding' };
    // 页面里的脚本和图片地址不带房间号，靠 Cookie 认。
    if (isPage) headers['Set-Cookie'] = `xlb_room=${room.code}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure ? '; Secure' : ''}`;
    if (req.headers['if-none-match'] === file.etag) { res.writeHead(304, headers); return res.end(); }
    if (file.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) return reply(200, file.type, file.gzip, { ...headers, 'Content-Encoding': 'gzip' });
    return reply(200, file.type, file.body, headers);
  }

  // —— 观众的连接 ——
  function acceptViewer(req, socket, head, url) {
    const room = roomFrom(req, url), ip = ipOf(req), mine = perIp.get(ip) || 0;
    if (!room || room.viewers.size >= max.viewersPerRoom || mine >= max.viewersPerIp) return socket.destroy();
    const id = nextId++, entry = { ws: null };
    let released = false;
    const release = () => {
      if (released) return; released = true;
      clearTimeout(entry.timer); room.viewers.delete(id);
      const left = (perIp.get(ip) || 1) - 1; if (left > 0) perIp.set(ip, left); else perIp.delete(ip);
    };
    perIp.set(ip, mine + 1); room.viewers.set(id, entry);
    entry.fail = () => { release(); socket.destroy(); };
    entry.timer = setTimeout(() => { send(room.ws, { t: 'close', id }); entry.fail(); }, max.openMs);
    // 等控制台回话时手机先断了
    const early = () => { if (!entry.ws) { release(); send(room.ws, { t: 'close', id }); } };
    socket.on('error', early); socket.on('close', early);
    entry.open = () => {
      entry.open = null; clearTimeout(entry.timer);
      viewers.handleUpgrade(req, socket, head, ws => {
        entry.ws = ws; ws.alive = true;
        let tokens = max.messageBurst, last = Date.now();
        ws.on('pong', () => { ws.alive = true; });
        ws.on('message', (raw, binary) => {
          const at = Date.now(); tokens = Math.min(max.messageBurst, tokens + (at - last) / 1000 * max.messagesPerSecond); last = at;
          if (binary || --tokens < 0) return ws.terminate();
          ws.alive = true; send(room.ws, { t: 'msg', id, d: String(raw) });
        });
        ws.on('error', () => ws.terminate());
        ws.on('close', () => { release(); send(room.ws, { t: 'close', id }); });
      });
    };
    const query = new URLSearchParams(url.search); query.delete('r');
    send(room.ws, { t: 'open', id, path: url.pathname, query: query.toString() });
  }

  const server = http.createServer((req, res) => handle(req, res).catch(error => { log('error', { message: error.message }); if (!res.headersSent) res.writeHead(500); res.end(); }));
  server.requestTimeout = 30000; server.headersTimeout = 15000;
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    let url; try { url = new URL(req.url, origin); } catch { return socket.destroy(); }
    if (url.pathname === '/_tunnel') {
      const ip = ipOf(req);
      // 浏览器连接都带 Origin，控制台不带：网页不能冒充控制台。
      if (req.headers.origin || (failures.get(ip) || 0) >= max.failuresPerIp || rooms.size + waiting >= max.tunnels) return socket.destroy();
      return tunnels.handleUpgrade(req, socket, head, ws => acceptTunnel(ws, ip));
    }
    if (!SOCKETS.has(url.pathname)) return socket.destroy();
    // 别的网站不能借用观众浏览器里的 Cookie 来连。
    if (req.headers.origin) { let from = ''; try { from = new URL(req.headers.origin).host; } catch {} if (from !== host) return socket.destroy(); }
    acceptViewer(req, socket, head, url);
  });

  // —— 定时：检查到期和停用、清掉断网的手机 ——
  function sweep() {
    for (const room of [...rooms.values()]) {
      const { id, expires } = room.license;
      if (revoked.has(id) || expires && now() > L.expiresAt(expires)) { send(room.ws, { t: 'denied', reason: revoked.has(id) ? '这个授权已经停用' : `授权已在 ${expires} 到期`, retry: false }); closeRoom(room); room.ws.close(4003, 'denied'); continue; }
      for (const { ws } of room.viewers.values()) { if (!ws) continue; if (!ws.alive) ws.terminate(); else { ws.alive = false; ws.ping(); } }
    }
  }
  async function refreshPolicy() {
    if (!fetchPolicy) return;
    try { revoked = new Set(L.verifyPolicy(await fetchPolicy(), policyKey).revoked); sweep(); } catch (error) { log('policy-failed', { message: error.message }); }
  }
  const timers = [setInterval(sweep, max.sweepMs), setInterval(refreshPolicy, max.policyMs), setInterval(() => failures.clear(), 10 * 60000)];
  for (const timer of timers) timer.unref();

  return {
    server, rooms, refreshPolicy, sweep, roomOf,
    // 先开始服务，停用名单在后台读（网慢时不耽误启动）；读到后把已停用的断开。
    async listen(port, address = '127.0.0.1') { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, address, resolve); }); refreshPolicy(); return server.address().port; },
    async close() { for (const timer of timers) clearInterval(timer); for (const room of [...rooms.values()]) { closeRoom(room); room.ws.terminate(); } for (const ws of tunnels.clients) ws.terminate(); for (const ws of viewers.clients) ws.terminate(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}

function loadSecret(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'room-secret');
  try { const text = fs.readFileSync(file, 'utf8').trim(); if (text.length >= 32) return text; throw new Error(`${file} 内容不对`); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const text = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  return text;
}

async function startFromEnv(env = process.env, log = (event, data) => console.log(new Date().toISOString(), event, JSON.stringify(data))) {
  const base = env.RELAY_BASE || '', port = Number(env.RELAY_PORT || 3390);
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(base)) throw new Error('请设置 RELAY_BASE，例如 https://play.example.com');
  const relay = createRelay({
    base, secret: loadSecret(path.resolve(env.RELAY_DATA || path.join(__dirname, 'data'))), trustProxy: env.RELAY_TRUST_PROXY === '1', log,
    fetchPolicy: async () => { const response = await fetch(`${UPDATE_BASE_URL}/${L.POLICY_KEY}?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) }); if (!response.ok) throw new Error(`收费清单 ${response.status}`); return response.json(); },
  });
  const actual = await relay.listen(port, env.RELAY_HOST || '127.0.0.1');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => relay.close().finally(() => process.exit(0)));
  return actual;
}

if (require.main === module) startFromEnv().then(port => console.log(`小萝卜外网扫码中转已启动：${process.env.RELAY_BASE} ← 127.0.0.1:${port}`)).catch(error => { console.error(error.message); process.exit(1); });

module.exports = { createRelay, loadSecret, startFromEnv };
