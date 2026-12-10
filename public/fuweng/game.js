/* 像素大富翁 · 直播画面：规则在服务器上跑（lib/fuweng.cjs），这里收 'fuweng'（状态）和 'fuweng-cue'（每一步）来演 */
const W = 1920, H = 1080;
const $ = s => document.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
let T = { focus: 1100, roll: 1300, hop: 330, fork: 7000, result: 1900, dare: 8000, pan: 700, out: 900 };
const stage = $('#stage'), world = $('#world');

function fit() { const s = Math.min(innerWidth / W, innerHeight / H); stage.style.transform = `scale(${s})`; }
addEventListener('resize', fit); fit();

let board, K = 1, game;
const P = new Map();                 // id -> piece view {el, dot, x, y, tile, anim, color, piece}
const cam = { x: W / 2, y: H / 2, s: 1 };
let follow = null, tracking = false, signs = [];
const nx = i => board.nodes[i].x * K, ny = i => board.nodes[i].y * K;

// ---------------- camera ----------------
function clampCam(c) { const hw = W / (2 * c.s), hh = H / (2 * c.s); return { x: Math.min(Math.max(c.x, hw), W - hw), y: Math.min(Math.max(c.y, hh), H - hh), s: c.s }; }
function toScreen(x, y) { const c = clampCam(cam); return [x * c.s + W / 2 - c.x * c.s, y * c.s + H / 2 - c.y * c.s]; }
function camTo(x, y, s, dur) {
  const from = clampCam(cam), to = clampCam({ x, y, s });
  return new Promise(res => {
    const t0 = performance.now();
    (function step(now) {
      const t = Math.min(1, (now - t0) / dur), e = ease(t);
      cam.x = from.x + (to.x - from.x) * e; cam.y = from.y + (to.y - from.y) * e; cam.s = from.s + (to.s - from.s) * e;
      if (t < 1) requestAnimationFrame(step); else res();
    })(t0);
  });
}
function frame() {
  if (follow && tracking) { cam.x += (follow.x - cam.x) * .15; cam.y += (follow.y - 30 - cam.y) * .15; }
  const c = clampCam(cam), tx = W / 2 - c.x * c.s, ty = H / 2 - c.y * c.s;
  world.style.transform = `translate(${tx}px, ${ty}px) scale(${c.s})`;
  if (follow) {
    const [sx, sy] = toScreen(follow.x, follow.y - 30);
    stage.style.setProperty('--sx', sx + 'px'); stage.style.setProperty('--sy', sy + 'px');
    $('#dice').style.left = sx + 'px'; $('#dice').style.top = (sy - 128 * c.s) + 'px';
  }
  for (const s of signs) { const [x, y] = toScreen(s.wx, s.wy); s.el.style.left = x + 'px'; s.el.style.top = y + 'px'; }
  const v = $('#mini .view'), k = 288 / W;
  v.style.left = (c.x - W / (2 * c.s)) * k + 'px'; v.style.top = (c.y - H / (2 * c.s)) * k + 'px';
  v.style.width = (W / c.s) * k + 'px'; v.style.height = (H / c.s) * k + 'px';
  for (const p of P.values()) { p.dot.style.left = p.x * k + 'px'; p.dot.style.top = p.y * k + 'px'; }
  requestAnimationFrame(frame);
}

// ---------------- board decorations ----------------
const ICON = { portal: 'tile-portal', jam: 'tile-jam', bank: 'tile-bank', chance: 'tile-chance', treasure: 'tile-treasure', dare: 'dare-tile', subway: 'tile-subway' };
let mode = 'property', cells = {}, cellsSig = '';
function drawTiles() {
  $('#layer-tiles').innerHTML = '';
  for (const n of board.nodes) {
    if (n.type === 'start') {
      const f = document.createElement('div'); f.className = 'start-flag'; f.textContent = '起点 →';
      f.style.left = n.x * K + 'px'; f.style.top = (n.y * K - 14) + 'px'; $('#layer-tiles').appendChild(f);
    }
    let src, cls = 'ticon';
    if (mode === 'reward') { const cell = cells[n.id]; if (!cell) continue; src = cell.kind === 'reward' ? 'item-gift' : 'item-bomb'; cls += ' cell ' + cell.kind; }
    else { if (!ICON[n.type]) continue; src = ICON[n.type]; if (n.type === 'treasure' || n.type === 'dare') cls += ' big'; }
    const img = document.createElement('img'); img.className = cls;
    img.src = `/fuweng/assets/${src}.webp`; img.style.left = n.x * K + 'px'; img.style.top = n.y * K + 'px'; img.style.zIndex = Math.round(n.y * K) - 20;
    $('#layer-tiles').appendChild(img);
  }
}

// ---------------- pieces ----------------
function pieceView(p) {
  let v = P.get(p.id);
  if (v) return v;
  const el = document.createElement('div'); el.className = 'piece'; el.dataset.id = p.id;
  el.innerHTML = `<div class="body"><img src="/fuweng/assets/piece-${p.piece}.webp" alt=""></div><div class="ava"><img alt=""></div><div class="tag"></div>`;
  world.appendChild(el);
  const dot = document.createElement('div'); dot.className = 'dot'; $('#mini').appendChild(dot);
  v = { id: p.id, el, dot, x: nx(p.tile), y: ny(p.tile) + 10, tile: p.tile, anim: false };
  P.set(p.id, v); return v;
}
function place(v) { v.el.style.left = v.x + 'px'; v.el.style.top = v.y + 'px'; v.el.style.zIndex = Math.round(v.y) + 5; }
function spread() {
  const by = new Map();
  for (const v of P.values()) if (!v.anim) (by.get(v.tile) || by.set(v.tile, []).get(v.tile)).push(v);
  // 同一格好几个人：一个在中间，其余按向日葵螺旋往外排，越多越散，不会叠成一坨
  for (const [t, list] of by) list.forEach((v, i) => {
    const r = i ? 16 * Math.sqrt(i) : 0, a = i * 2.4;
    v.x = nx(t) + Math.cos(a) * r * 1.5; v.y = ny(t) + 10 + Math.sin(a) * r * .7; place(v);
  });
}
function hop(v, to, { teleport, ski } = {}) {
  const fx = v.x, fy = v.y, tx = nx(to), ty = ny(to) + 10, body = v.el.querySelector('.body');
  v.tile = to;
  if (teleport) {
    return (async () => {
      v.el.classList.add('fade'); await sleep(350);
      v.x = tx; v.y = ty; place(v); v.el.classList.remove('fade'); await sleep(350);
    })();
  }
  const dur = ski ? T.hop * 3 - 60 : T.hop - 30, arc = ski ? 0 : 34;
  return new Promise(res => {
    const t0 = performance.now();
    (function step(now) {
      const t = Math.min(1, (now - t0) / dur);
      v.x = fx + (tx - fx) * t; v.y = fy + (ty - fy) * t - Math.sin(Math.PI * t) * arc;
      const sq = t < .15 && !ski ? 1 - t * 1.2 : 1;
      body.style.transform = `translateX(-50%) scale(${1 / sq}, ${sq})` + (ski ? ' rotate(-12deg)' : '');
      place(v);
      if (t < 1) requestAnimationFrame(step);
      else { v.y = ty; place(v); body.animate([{ transform: 'translateX(-50%) scale(1.18,.8)' }, { transform: 'translateX(-50%) scale(1,1)' }], { duration: 180, easing: 'ease-out' }); res(); }
    })(t0);
  });
}

// ---------------- effects ----------------
function floatText(x, y, html, bad) {
  const d = document.createElement('div'); d.className = 'floattext' + (bad ? ' bad' : ''); d.innerHTML = html;
  d.style.left = x + 'px'; d.style.top = (y - 110) + 'px'; world.appendChild(d); setTimeout(() => d.remove(), 1900);
}
function ringAt(t) { const r = document.createElement('div'); r.className = 'ring'; r.style.left = nx(t) + 'px'; r.style.top = (ny(t) + 8) + 'px'; r.style.zIndex = Math.round(ny(t)); world.appendChild(r); setTimeout(() => r.remove(), 1200); }
let toastTimer;
function toast(html, ms = 1700) {
  const t = $('#toast'); t.innerHTML = html; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function setCoins(n, bump) { const c = $('#coins-chip span'); c.textContent = n.toLocaleString(); if (bump) { $('#coins-chip').classList.remove('bump'); void c.offsetWidth; $('#coins-chip').classList.add('bump'); } }
// 头像：有真实头像用真实的；没有就画一个「颜色圆 + 名字第一个字」
const avatarCache = new Map();
function avatarOf(p) {
  if (p.face) return '/api/avatar?url=' + encodeURIComponent(p.face);
  const key = p.name + '|' + p.color;
  if (avatarCache.has(key)) return avatarCache.get(key);
  const c = document.createElement('canvas'); c.width = c.height = 96; const g = c.getContext('2d');
  g.fillStyle = p.color || '#888'; g.beginPath(); g.arc(48, 48, 48, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff'; g.font = 'bold 52px "Microsoft YaHei"'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText([...(p.name || '?')][0], 48, 52);
  const url = c.toDataURL(); avatarCache.set(key, url); return url;
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------- state rendering ----------------
let lastOwners = {};
function renderState(s) {
  if (s.timing) T = s.timing;
  // 没人在走：上一回合的动画收尾（漏掉了 turn-end 也不会卡住）
  if (!s.turn) { for (const v of P.values()) v.anim = false; if (!s.card_open) hideCard(); $('#ask').hidden = true; }
  const ids = new Set(s.players.map(p => p.id));
  for (const [id, v] of P) if (!ids.has(id)) { v.el.remove(); v.dot.remove(); P.delete(id); }
  for (const p of s.players) {
    const v = pieceView(p);
    v.el.querySelector('.tag').textContent = label(p); v.el.style.setProperty('--c', p.color); v.dot.style.background = p.color;
    const ava = avatarOf(p), ai = v.el.querySelector('.ava img'); if (ai.getAttribute('src') !== ava) ai.src = ava;
    // 手机上换了棋子：换图
    const art = `/fuweng/assets/piece-${p.piece}.webp`, bi = v.el.querySelector('.body img'); if (bi.getAttribute('src') !== art) bi.src = art;
    if (!v.anim && v.tile !== p.tile) v.tile = p.tile;
    v.color = p.color;
  }
  spread();
  // land ownership
  const layer = $('#layer-own'), colorOf = Object.fromEntries(s.players.map(p => [p.id, p.color])), byId = Object.fromEntries(s.players.map(p => [p.id, p]));
  for (const [t, o] of Object.entries(s.owners)) {
    let el = layer.querySelector(`[data-t="${t}"]`);
    const before = lastOwners[t];
    if (!el) { el = document.createElement('div'); el.dataset.t = t; el.innerHTML = '<div class="plate"></div><img class="bld" alt=""><img class="oa" alt="">'; layer.appendChild(el); }
    if (!before || before.level !== o.level || before.owner !== o.owner) {
      el.className = `own l${o.level}`; el.querySelector('.bld').src = `/fuweng/assets/building-${o.level}.webp`;
      el.style.left = nx(+t) + 'px'; el.style.top = (ny(+t) - 6) + 'px'; el.style.zIndex = Math.round(ny(+t)) - 8;
      el.classList.add('pop');
    }
    el.querySelector('.plate').style.background = colorOf[o.owner] || '#888';
    const owner = byId[o.owner]; const oa = el.querySelector('.oa');
    if (owner) { const url = avatarOf(owner); if (oa.getAttribute('src') !== url) oa.src = url; oa.style.borderColor = owner.color; }
  }
  for (const el of [...layer.children]) if (!s.owners[el.dataset.t]) el.remove();
  lastOwners = JSON.parse(JSON.stringify(s.owners));
  // leaderboard + queue
  const reward = s.mode === 'reward';
  if (mode !== s.mode) { mode = s.mode; stage.dataset.mode = mode; drawTiles(); }
  if (reward && cellsSig !== JSON.stringify(s.cells)) { cellsSig = JSON.stringify(s.cells); cells = s.cells; drawTiles(); }
  $('#title').textContent = reward ? '像素奖励棋' : '像素大富翁';
  $('#board-panel .ph').textContent = reward ? '🍀 幸运榜' : '💰 富豪榜';
  $('#rank').innerHTML = s.leaderboard.length ? s.leaderboard.slice(0, 8).map((p, i) =>
    `<li><span class="n">${['🥇', '🥈', '🥉'][i] || i + 1}</span><img class="ra" src="${esc(avatarOf(p))}" alt="" data-c="${esc(p.color)}"><span class="nm">${esc(label(p))}</span><span class="v">${reward ? `🎁${p.rewards} 💣${p.penalties}` : p.assets.toLocaleString()}</span></li>`).join('')
    : `<li class="empty">发「${esc(s.config.roll_keyword)}」上榜</li>`;
  for (const img of $('#rank').querySelectorAll('img[data-c]')) img.style.borderColor = img.dataset.c;
  $('#queue-list').textContent = s.queue.length ? s.queue.slice(0, 12).join('、') + (s.queue.length > 12 ? ` 等 ${s.queue.length} 人` : '') : `暂无，发「${s.config.roll_keyword}」排队`;
  renderJoin(s);
  $('#paused-note').hidden = !s.pending_mode && !s.pending_restart;
  $('#paused-note').textContent = s.pending_restart ? '这一位走完后重开' : s.pending_mode ? `这一位走完后切换到「${s.pending_mode === 'reward' ? '奖励玩法' : '大富翁'}」` : '';
}

// ---------------- engine events ----------------
const handlers = {};
const on = (type, fn) => { handlers[type] = fn; };
function bindEngine() {
  on('turn', async ({ player, pan }) => {
    hideCard(); $('#ask').hidden = true;
    const v = pieceView(player);
    follow = v; tracking = false;
    for (const q of P.values()) { q.el.classList.toggle('dim', q !== v); q.el.classList.toggle('active', q === v); q.dot.classList.toggle('me', q === v); }
    $('#banner img').src = `/fuweng/assets/piece-${player.piece}.webp`; $('#banner .who').textContent = player.name; $('#banner .sub').textContent = '的回合 · 掷骰子！';
    setCoins(player.coins);
    stage.classList.add('cine');
    await camTo(v.x, v.y - 30, 2.5, pan ? T.pan : T.focus);
  });
  on('roll', async n => {
    const dice = $('#dice'), img = dice.querySelector('img');
    dice.classList.add('show', 'spin');
    for (let i = 0; i < 9; i++) { img.src = `/fuweng/assets/dice-${1 + Math.floor(Math.random() * 6)}.webp`; await sleep(75); }
    img.src = `/fuweng/assets/dice-${n}.webp`; dice.classList.remove('spin'); dice.classList.add('land');
    $('#banner .sub').textContent = `掷出 ${n} 点！`;
    await sleep(T.roll - 700);
    dice.classList.remove('show', 'land');
  });
  on('hop', async ({ id, to, teleport, ski }) => {
    const v = P.get(id); if (!v) return;
    v.anim = true; if (v === follow) tracking = true;
    await hop(v, to, { teleport, ski });
  });
  on('fork', ({ at, options, ms, keywords, phone, host }) => {
    const fx = nx(at), fy = ny(at);
    signs = options.map((o, i) => {
      let dx = nx(o.to) - fx, dy = ny(o.to) - fy; const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
      const el = document.createElement('div'); el.className = 'sign';
      const arrow = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? '→' : '←') : (dy > 0 ? '↓' : '↑');
      el.innerHTML = `<span class="k">${keywords[i][0]}</span>${esc(o.label)}<span class="arrow">${arrow}</span>`;
      $('#fork').appendChild(el);
      return { el, wx: fx + dx * 62, wy: fy + dy * 62 - 40 };
    });
    const cd = document.createElement('div'); cd.className = 'countdown'; $('#fork').appendChild(cd);
    const end = performance.now() + ms, how = host ? '主播正在选路' : phone ? '在手机上选路' : '发 1 或 2 选路';
    (function tick() { if (!cd.isConnected) return; const left = Math.max(0, Math.ceil((end - performance.now()) / 1000)); cd.textContent = `岔路口！${how}　${left}`; if (left > 0) setTimeout(tick, 200); })();
    $('#banner .sub').textContent = '岔路口，选一条路！';
  });
  on('chosen', async ({ index, by }) => {
    signs.forEach((s, i) => s.el.classList.add(i === index ? 'win' : 'lose'));
    $('#fork .countdown').textContent = by === 'random' ? '没选，随机走' : '就走这条！';
    await sleep(420);
    $('#fork').innerHTML = ''; signs = [];
    $('#banner .sub').textContent = '继续前进！';
  });
  // 扫码玩家在手机上选买不买：画面上倒计时
  on('ask', ({ kind, price, ms, host }) => {
    $('#ask .t').textContent = kind === 'buy' ? `🏠 买下这块地？（${price}）` : `🏗️ 升级这块地？（${price}）`;
    $('#ask .sub').textContent = host ? '主播正在选…' : '在手机上选';
    const bar = $('#ask .timer i'); bar.style.transition = 'none'; bar.style.width = '100%'; void bar.offsetWidth;
    bar.style.transition = `width ${ms}ms linear`; bar.style.width = '0%';
    $('#ask').hidden = false; $('#banner .sub').textContent = '在手机上做决定…';
  });
  on('result', r => {
    $('#ask').hidden = true;
    const v = P.get(r.id), x = v ? v.x : 0, y = v ? v.y : 0;
    const coin = '<img src="/fuweng/assets/item-coin.webp" alt="">';
    if (typeof r.coins === 'number' && v === follow) setCoins(r.coins, true);
    switch (r.kind) {
      case 'start': floatText(x, y, `${coin}+${r.amount} 路过起点`); break;
      case 'buy': toast(`<img src="/fuweng/assets/building-1.webp" alt="">买下${esc(r.district)}的地 <span class="minus">-${r.amount}</span>`); ringAt(r.tile); break;
      case 'upgrade': toast(`<img src="/fuweng/assets/building-${r.level}.webp" alt="">盖到 ${r.level} 级${r.level === 3 ? '地标' : ''}！ <span class="minus">-${r.amount}</span>`); ringAt(r.tile); break;
      case 'home': floatText(x, y, r.level >= 3 ? '自己的地标 ✨' : '自己的地（钱不够升级）'); break;
      case 'poor': floatText(x, y, `买不起（要 ${r.amount}）`, true); break;
      case 'toll': toast(`💸 交过路费给 <b class="owner">${esc(r.owner)}</b> <span class="minus">-${r.amount}</span>${r.short ? '　钱不够了！' : ''}`, 2000); $('#toast .owner').style.color = P.get(r.ownerId)?.color || '#4a2300'; break;
      case 'bankrupt': toast('💥 破产了！带着本钱从起点重来', 2200); break;
      case 'dare': {
        $('#dare').className = ''; $('#dare .t').textContent = '大冒险！';
        $('#dare .name').textContent = `${r.name} 抽到了：`; $('#dare .c').textContent = r.dare;
        const bar = $('#dare .timer i'); bar.style.transition = 'none'; bar.style.width = '100%'; void bar.offsetWidth;
        bar.style.transition = `width ${r.ms}ms linear`; bar.style.width = '0%';
        showCard(); $('#banner .sub').textContent = '大冒险时间！'; break;
      }
      case 'reward': case 'penalty': {
        const good = r.kind === 'reward';
        $('#dare').className = good ? 'reward' : 'penalty';
        $('#dare .t').textContent = good ? '🎁 奖励！' : '💣 惩罚！';
        $('#dare .name').textContent = `${r.name} 踩到了：`; $('#dare .c').textContent = r.text;
        const bar = $('#dare .timer i'); bar.style.transition = 'none'; bar.style.width = '100%'; void bar.offsetWidth;
        bar.style.transition = `width ${r.ms}ms linear`; bar.style.width = '0%';
        showCard(); $('#banner .sub').textContent = good ? '运气不错！' : '哎呀，要受罚了！';
        ringAt(r.tile); break;
      }
      case 'start-free': floatText(x, y, '回到起点～'); break;
      case 'card-done': hideCard(); break;
      case 'chance': toast(`<img src="/fuweng/assets/tile-chance.webp" alt="">${esc(r.what)} <span class="${r.amount >= 0 ? 'plus' : 'minus'}">${r.amount >= 0 ? '+' : ''}${r.amount}</span>`); break;
      case 'bank': toast(`<img src="/fuweng/assets/tile-bank.webp" alt="">银行利息 <span class="plus">+${r.amount}</span>`); break;
      case 'treasure': toast(`<img src="/fuweng/assets/tile-treasure.webp" alt="">山顶宝箱！<span class="plus">+${r.amount}</span>　下次滑雪下山`, 2200); break;
      case 'portal': toast('<img src="/fuweng/assets/tile-portal.webp" alt="">传送门！嗖——'); break;
      case 'jam': toast(`<img src="/fuweng/assets/tile-jam.webp" alt="">堵车！${r.seconds} 秒内不能掷骰`); break;
      case 'jam-wait': if (v) floatText(x, y, `堵车中，还要 ${r.seconds} 秒`, true); break;
      case 'nothing': floatText(x, y, '路过～'); break;
      case 'skip': floatText(x, y, '不买，下次再说'); break;
      case 'skip-upgrade': floatText(x, y, '先不升级'); break;
    }
  });
  on('turn-end', async ({ player, more }) => {
    const v = P.get(player.id); if (v) v.anim = false;
    tracking = false;
    if (more) return;                      // next player: pan straight there
    stage.classList.remove('cine');
    for (const q of P.values()) { q.el.classList.remove('dim', 'active'); q.dot.classList.remove('me'); }
    await camTo(W / 2, H / 2, 1, T.out);
    follow = null; spread();
  });
}

// 名字前面带号码（扫码时点这个号码入座），主播带 👑
const label = p => (p.id === 'host' ? '👑' : p.seat ? p.seat + ' ' : '') + p.name;
// ---------------- 报名卡片、扫码二维码 ----------------
let qr = { image: '' }, qrAt = 0;
async function loadQr(force) {
  if (!force && Date.now() - qrAt < 60000) return;
  qrAt = Date.now();
  try { const response = await fetch('/api/fuweng/qr'); qr = response.ok ? await response.json() : { image: '' }; } catch { qr = { image: '' }; }
  if (game) renderJoin(game);
}
function renderJoin(s) {
  const c = s.config, scan = c.join_mode === 'scan', enrolling = s.phase === 'enrolling';
  if (scan) loadQr();
 $('#help').innerHTML = scan ? `发 <b class="kw">${esc(c.join_keyword)}</b> 报名　·　<b class="kw">扫码</b> 点自己的号码入座　·　手机上摇骰子、选路、选买不买`
    : `发 <b class="kw">${esc(c.join_keyword)}</b> 加入　·　开始后发 <b class="kw">${esc(c.roll_keyword)}</b> 掷骰子　·　岔路口发 <b class="kw">1</b> / <b class="kw">2</b> 选路`;
  $('#join-card').hidden = !enrolling;
  $('#join-qr').hidden = !(scan && qr.image); if (scan && qr.image && $('#join-qr').src !== qr.image) $('#join-qr').src = qr.image;
  $('#join-text').innerHTML = scan ? `① 发弹幕 <b>${esc(c.join_keyword)}</b> 报名<br>② 扫码点你的号码${qr.image ? '' : '<br><small>（主播还没打开扫码链接）</small>'}` : `发弹幕 <b>${esc(c.join_keyword)}</b> 加入`;
  $('#join-count').textContent = s.players.length ? `已经有 ${s.players.length} 人加入 · 等主播开始` : '等大家加入…';
  // 扫码时要认号码：报名卡片上列出「号码 名字」，已入座的打勾
  const list = $('#join-list'), shown = s.players.slice().sort((a, b) => (a.id === 'host') - (b.id === 'host') || a.seat - b.seat).slice(0, 24);
  list.hidden = !shown.length;
  list.innerHTML = shown.map(p => `<li class="${p.claimed && p.id !== 'host' ? 'on' : ''}">${esc(label(p))}${p.claimed && p.id !== 'host' && scan ? ' 📱' : ''}</li>`).join('') + (s.players.length > 24 ? `<li>…还有 ${s.players.length - 24} 人</li>` : '');
  const mini = $('#mini-qr'); mini.hidden = !(scan && !enrolling && qr.image);
  if (!mini.hidden && mini.querySelector('img').src !== qr.image) mini.querySelector('img').src = qr.image;
}

// 卡片：弹出要等下一帧（好播动画），页面在后台时那一帧会推迟；用编号防止「收起」之后旧的「弹出」又补上来
let cardSeq = 0;
function showCard() { const seq = ++cardSeq; requestAnimationFrame(() => { if (seq === cardSeq) $('#dare').classList.add('show'); }); }
function hideCard() { cardSeq++; $('#dare').classList.remove('show'); }

// ---------------- server feed ----------------
// 页面有 CSP，不能写 onerror 属性：头像加载失败换成名字首字头像
addEventListener('error', event => {
  const img = event.target;
  if (!img?.matches?.('img')) return;
  if (img.src.includes('/api/avatar')) { const id = img.closest('.piece')?.dataset.id; const p = id && game?.players.find(x => x.id === id); img.src = avatarOf({ ...(p || { name: '?' }), face: '' }); }
  else img.classList.add('missing');
}, true);
function notice(text) { const el = $('#connection'); el.textContent = text; el.hidden = false; }
let pendingState = null;
function connect() {
  const source = new LuoboEvents('/api/events?fuweng=1');
  source.addEventListener('fuweng', event => { game = JSON.parse(event.data); renderState(game); });
  source.addEventListener('fuweng-cue', event => {
    const cue = JSON.parse(event.data), fn = handlers[cue.type];
    if (fn) Promise.resolve().then(() => fn(cue.data)).catch(error => console.error(error));
  });
  source.addEventListener('fuweng-qr', () => loadQr(true));
  source.onopen = () => { $('#connection').hidden = true; qrAt = 0; };
  source.onerror = () => notice('连接中断，正在重连…');
}

// ---------------- boot ----------------
fetch('/fuweng/board.json').then(r => r.json()).then(b => {
  board = b; K = W / b.size[0];
  drawTiles();
  bindEngine();
  requestAnimationFrame(frame);
  connect();
}).catch(error => notice('地图加载失败：' + error.message));
