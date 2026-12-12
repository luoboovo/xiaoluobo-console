// 像素大富翁 · 扫码玩家页：观众先在直播间发弹幕报名拿到号码，再在这里点自己的号码入座、选棋子；
// 主播开始后自己摇骰子、岔路口选路、选买不买地、看自己抽到的卡片。主播端（#host=凭证）不用报名，起名选棋子直接加入。
// 连接 /fuweng/socket?k=访问码 或 ?h=主播凭证（lib/fuweng-hub.cjs）。页面有 CSP：不能写 style="…"，颜色、位置都用 JS 设。
const $ = selector => document.querySelector(selector);
const key = new URLSearchParams(location.search).get('k') || '';
const storeKey = 'fuweng-token:' + key;
const hostToken = new URLSearchParams(location.hash.slice(1)).get('host') || '';
if (hostToken) { document.title = '像素大富翁 · 主播端'; document.querySelector('.top h1').textContent = '👑 主播端'; }
const PIECE_NAMES = { radish: '萝卜', cat: '小猫', frog: '青蛙', penguin: '企鹅', panda: '熊猫', shiba: '柴犬', bunny: '兔兔', bird: '小鸟' };
const ART = name => `/fuweng/assets/${name}.webp`;
let socket, game = null, me = null, wasMe = false, clockOffset = 0, authTried = false, retry = 0, toastTimer = 0, joinPiece = '', editPiece = '', board = null, tab = 'cards', rolling = 0;

const stored = () => { try { return localStorage.getItem(storeKey) || ''; } catch { return ''; } };
const remember = token => { try { token ? localStorage.setItem(storeKey, token) : localStorage.removeItem(storeKey); } catch {} };
const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(text, kind = '') {
  const el = $('#toast'); el.textContent = text; el.className = 'toast ' + kind; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'error' ? 3500 : 2500);
}
function send(message) { if (socket?.readyState === 1) socket.send(JSON.stringify(message)); else toast('还没连上，稍等一下', 'error'); }

function connect() {
  if (!key && !hostToken) { $('#conn').textContent = '链接不完整，请向主播要完整的链接或重新扫码'; return; }
  const url = new URL('/fuweng/socket', location.href); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (hostToken) url.searchParams.set('h', hostToken); else url.searchParams.set('k', key);
  const room = new URLSearchParams(location.search).get('r'); if (room) url.searchParams.set('r', room); // 一键外网扫码的房间号
  socket = new WebSocket(url); authTried = false;
  socket.onopen = () => { retry = 0; $('#conn').className = 'conn ok'; };
  socket.onmessage = event => { let msg; try { msg = JSON.parse(event.data); } catch { return; } receive(msg); };
  socket.onclose = event => {
    $('#conn').className = 'conn';
    $('#conn').textContent = event.code === 4001 ? '主播换了新链接：请重新扫码' : retry > 3 ? (hostToken ? '连不上控制台：控制台关了，或者这个窗口不是从控制台打开的' : '连不上主播，可能主播关了游戏或换了链接') : '重新连接中…';
    if (event.code === 4001) { remember(''); return; }
    setTimeout(connect, Math.min(8000, 1000 * 2 ** retry++));
  };
}
function receive(msg) {
  if (msg.type === 'state') {
    game = msg.state; me = game.me; clockOffset = game.now - Date.now();
    const saved = stored();
    if (!me && saved && !authTried && !hostToken) { authTried = true; send({ type: 'auth', token: saved }); }
    // 刚入座：先选棋子
    if (me && !wasMe && justClaimed) { justClaimed = false; setTimeout(openEdit, 50); }
    if (wasMe && !me && !hostToken) toast('你离座了（或者主播点了让座），重新点自己的号码就行', 'error');
    wasMe = !!me;
    render();
  } else if (msg.type === 'joined') { if (!hostToken) remember(msg.token); toast(hostToken ? '加入成功！' : '入座成功！选一个你喜欢的棋子吧'); }
  else if (msg.type === 'auth-failed') { remember(''); render(); }
  else if (msg.type === 'error') toast(msg.message, 'error');
  else if (msg.type === 'cue') cue(msg.cue);
}

// ---------- 画面 ----------
function pieceButtons(box, selected, onPick) {
  box.innerHTML = (game?.pieces || []).map(p => `<button class="piece-btn${p.id === selected ? ' on' : ''}" data-piece="${p.id}" type="button"><img src="${ART('piece-' + p.id)}" alt=""><span>${PIECE_NAMES[p.id] || p.id}${p.count ? ` · ${p.count}人` : ''}</span></button>`).join('');
  box.onclick = event => { const b = event.target.closest('[data-piece]'); if (b) onPick(b.dataset.piece); };
}
let justClaimed = false;
function render() {
  if (!game) return;
  const scan = game.join_mode === 'scan' || game.host;
  $('#phase-chip').textContent = !scan ? '弹幕玩法' : game.pending_restart ? '马上重开' : game.phase === 'running' ? '游戏中' : game.phase === 'finished' ? '这局结束了' : '报名中';
  $('#join-view').hidden = !!me || !game.host; $('#seat-view').hidden = !!me || game.host; $('#play-view').hidden = !me;
  if (!me && game.host) {
    if (!joinPiece) joinPiece = (game.pieces.find(p => !p.count) || game.pieces[0])?.id || 'radish';
    pieceButtons($('#join-pieces'), joinPiece, id => { joinPiece = id; render(); });
    if (!$('#join-name').value) $('#join-name').value = game.host_name;
    $('#join-go').disabled = game.full;
    $('#join-note').textContent = game.full ? `人满了（最多 ${game.max_players} 人），先在控制台踢掉一位` : '名字默认用你直播账号的昵称。加入后和观众一起按编号轮流摇骰子，岔路口、买地都在这里点。';
    return;
  }
  if (!me) {
    const kw = `<b>${escapeHtml(game.join_keyword)}</b>`;
    $('#seat-hint').innerHTML = !scan ? `主播现在用的是弹幕玩法：回直播间发弹幕 ${kw} 加入、发弹幕摇骰子就能玩。` : `先在直播间发弹幕 ${kw} 报名，直播画面上你名字前面的数字就是你的号码，点它入座。`;
    $('#seat-grid').innerHTML = scan ? game.seats.map(s => `<button class="seat${s.taken ? ' taken' : ''}" data-seat="${s.seat}" type="button" ${s.taken ? 'disabled' : ''}><b>${s.seat}</b><img src="${ART('piece-' + s.piece)}" alt=""><span>${escapeHtml(s.name)}</span>${s.taken ? '<small>已入座</small>' : ''}</button>`).join('') : '';
    $('#seat-empty').hidden = !scan || game.seats.length > 0;
    $('#seat-empty').innerHTML = `还没有人报名，先去直播间发弹幕 ${kw} 吧～`;
    return;
  }
  renderMe(); renderAction(); renderTabs();
}
function renderMe() {
  const reward = game.mode === 'reward';
  $('#me-piece').src = ART('piece-' + me.piece); $('#me-piece').parentElement.style.setProperty('--c', me.color);
  $('#me-name').textContent = me.name; $('#me-seat').textContent = game.host ? '👑' : me.seat;
  $('#me-sub').textContent = `你是 ${me.seat} 号 · ${PIECE_NAMES[me.piece] || ''}`;
  const stats = reward ? [['🎁 奖励', me.rewards], ['💣 惩罚', me.penalties], ['卡片', me.cards.length]] : [['💰 金币', me.coins.toLocaleString()], ['🏠 地', me.lands], ['总资产', me.assets.toLocaleString()]];
  const goal = reward ? 0 : game.config.target_coins;
  $('#goal').hidden = !goal;
  if (goal) { $('#goal b').textContent = `🏁 总资产先到 ${goal.toLocaleString()} 就赢${me.assets < goal ? ` · 你还差 ${(goal - me.assets).toLocaleString()}` : ''}`; $('#goal i').style.width = Math.min(100, me.assets / goal * 100) + '%'; }
  $('#me-stats').innerHTML = stats.map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join('');
}
function renderAction() {
  const running = game.phase === 'running' && !game.pending_restart, t = game.turn;
  let status;
  const winner = game.phase === 'finished' && game.finished?.top[0];
  if (winner) status = winner.id === me.id ? '🏆 你赢了！等主播开下一局' : `🏆 ${winner.seat} 号 ${winner.name} 赢了，等主播开下一局`;
  else if (!running) status = game.pending_restart ? '主播要重开了，等这一位走完…' : '等主播点「开始游戏」…';
  else if (me.walking) status = game.prompt ? '轮到你做选择！' : t?.roll ? `你掷出了 ${t.roll} 点，走呀走～` : '轮到你啦！';
  else if (me.my_turn) status = `轮到你了，快摇骰子！${game.waiting.ms ? `（${game.waiting.ms / 1000} 秒没摇就跳过）` : ''}`;
  else {
    const now = t || game.waiting;
    status = `${now ? `现在是 ${now.seat} 号 ${now.name}，` : ''}${me.ahead > 1 ? `还有 ${me.ahead} 人到你` : '下一个就是你'}${me.jam ? '（堵车，这一轮停一次）' : ''}`;
  }
  $('#status').textContent = status;
  const roll = $('#roll');
  roll.hidden = !!game.prompt;
  roll.disabled = !running || !me.my_turn || Date.now() < rolling;
  roll.textContent = me.walking ? '🚶 走呀走…' : running && !me.my_turn ? '⏳ 还没轮到你' : '🎲 摇骰子';
  renderPrompt();
}
let promptStamp = '';
function renderPrompt() {
  const q = game.prompt, box = $('#prompt');
  box.hidden = !q;
  if (!q) { promptStamp = ''; return; }
  const stamp = q.kind + q.deadline;
  if (stamp === promptStamp) return; promptStamp = stamp;
  $('#prompt-title').textContent = q.kind === 'fork' ? '🔀 岔路口，走哪条路？' : q.kind === 'buy' ? '🏠 这块地没人要，买下来吗？' : '🏗️ 自己的地，要升级吗？';
  $('#prompt-buttons').innerHTML = q.options.map((label, i) => `<button data-i="${i}" type="button">${escapeHtml(label)}</button>`).join('');
  const bar = $('#prompt-bar'), left = Math.max(0, q.deadline - (Date.now() + clockOffset));
  bar.style.transition = 'none'; bar.style.width = (left / q.ms * 100) + '%'; void bar.offsetWidth;
  bar.style.transition = `width ${left}ms linear`; bar.style.width = '0%';
}
function renderTabs() {
  for (const b of document.querySelectorAll('.tab')) b.classList.toggle('active', b.dataset.tab === tab);
  $('#cards').hidden = tab !== 'cards'; $('#rank').hidden = tab !== 'rank'; $('#map').hidden = tab !== 'map';
  const time = t => new Date(t).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
  const KIND = { reward: '奖励', penalty: '惩罚', dare: '大冒险' };
  $('#cards').innerHTML = me.cards.length ? me.cards.map(c => `<li><span class="kind ${c.kind}">${KIND[c.kind] || ''}</span><span class="txt">${escapeHtml(c.text)}</span><time>${time(c.time)}</time></li>`).join('')
    : `<li class="empty">${game.mode === 'reward' ? '还没踩到奖励或惩罚' : '踩到大冒险格会记在这里'}</li>`;
  const reward = game.mode === 'reward';
  $('#rank').innerHTML = game.leaderboard.length ? game.leaderboard.map((p, i) => `<li class="${p.id === me.id ? 'mine' : ''}"><span class="rank-n">${['🥇', '🥈', '🥉'][i] || i + 1}</span><span class="rank-dot" data-c="${escapeHtml(p.color)}"></span><span class="txt">${escapeHtml(p.name)}</span><span class="rank-v">${reward ? `🎁${p.rewards} 💣${p.penalties}` : p.assets.toLocaleString()}</span></li>`).join('') : '<li class="empty">还没有排名</li>';
  for (const dot of document.querySelectorAll('#rank .rank-dot')) dot.style.background = dot.dataset.c;
  if (tab === 'map' && board) {
    const box = $('#map-dots'); box.replaceChildren();
    for (const p of game.players) {
      const n = board.nodes[p.tile]; if (!n) continue;
      const d = document.createElement('i'); d.className = 'map-dot' + (p.id === me.id ? ' me' : '');
      d.style.left = n.x / board.size[0] * 100 + '%'; d.style.top = n.y / board.size[1] * 100 + '%'; d.style.background = p.color;
      box.append(d);
    }
  }
}
// 自己的结算提示
function cue(c) {
  if (!me) return;
  const d = c.data || {};
  if (c.type === 'roll' && game?.turn?.id === me.id) {
    const box = $('#dice'), img = $('#dice-img'); box.hidden = false; box.classList.add('spin');
    let n = 0; const spin = setInterval(() => { img.src = ART('dice-' + (1 + (n++ % 6))); }, 80);
    setTimeout(() => { clearInterval(spin); box.classList.remove('spin'); img.src = ART('dice-' + d); setTimeout(() => { box.hidden = true; }, 1600); }, 700);
    return;
  }
  if (c.type !== 'result' || d.id !== me.id) return;
  const text = {
    buy: `🏠 买下了${d.district || ''}的地（-${d.amount}）`, upgrade: `🏗️ 升到 ${d.level} 级（-${d.amount}）`, skip: '没买这块地', 'skip-upgrade': '没升级',
    home: '踩到自己的地', poor: `钱不够买这块地（要 ${d.amount}）`, toll: `💸 给 ${d.owner} 交了 ${d.amount} 过路费${d.short ? '，钱不够了！' : ''}`, bankrupt: '💥 破产了，带着本钱从起点重来',
    start: `🚩 路过起点 +${d.amount}`, chance: `❓ ${d.what}（${d.amount >= 0 ? '+' : ''}${d.amount}）`, bank: `🏦 银行利息 +${d.amount}`, treasure: `🎁 山顶宝箱 +${d.amount}`,
    portal: '🌀 传送门！', jam: '🚗 堵车了，下一轮停一次', 'jam-wait': '🚗 堵车，这一轮停一次',
    dare: `🎲 大冒险：${d.dare}`, reward: `🎁 奖励：${d.text}`, penalty: `💣 惩罚：${d.text}`, nothing: '路过～', 'start-free': '回到起点～',
  }[d.kind];
  if (!text) return;
  $('#last').textContent = text; $('#last').hidden = false;
  if (['dare', 'reward', 'penalty', 'bankrupt', 'buy'].includes(d.kind)) toast(text);
}

// ---------- 操作 ----------
$('#join-go').onclick = () => {
  const name = $('#join-name').value.trim();
  if (!name) { toast('先起个名字', 'error'); $('#join-name').focus(); return; }
  send({ type: 'join', name, piece: joinPiece });
};
$('#seat-grid').onclick = event => {
  const b = event.target.closest('[data-seat]'); if (!b || b.disabled) return;
  if (!confirm(`确定 ${b.dataset.seat} 号是你吗？`)) return;
  justClaimed = true; send({ type: 'claim', seat: Number(b.dataset.seat), token: stored() });
};
$('#roll').onclick = () => { rolling = Date.now() + 800; send({ type: 'roll' }); render(); setTimeout(render, 850); };
$('#prompt-buttons').onclick = event => { const b = event.target.closest('[data-i]'); if (b) send({ type: 'answer', index: Number(b.dataset.i) }); };
// 选棋子按钮重画时要用同一个回调
function pickEdit(id) { editPiece = id; pieceButtons($('#edit-pieces'), editPiece, pickEdit); }
function openEdit() {
  if (!me) return;
  editPiece = me.piece; $('#edit-name').value = me.name; $('#edit-name-field').hidden = !game.host;
  $('#edit-title').textContent = game.host ? '换棋子 / 改名字' : '选你的棋子';
  $('#leave').textContent = game.host ? '退出游戏' : '离座（换手机或坐错号码）';
  $('#edit-view').hidden = false; pickEdit(me.piece); $('#edit-view').scrollIntoView({ behavior: 'smooth' });
}
$('#me-edit').onclick = openEdit;
$('#edit-cancel').onclick = () => { $('#edit-view').hidden = true; };
$('#edit-save').onclick = () => {
  const name = $('#edit-name').value.trim();
  if (game.host && name && name !== me.name) send({ type: 'rename', name });
  if (editPiece !== me.piece) setTimeout(() => send({ type: 'piece', piece: editPiece }), 300);
  $('#edit-view').hidden = true;
};
$('#leave').onclick = () => {
  if (!confirm(game.host ? '退出后你的地和金币都没了，确定退出吗？' : '离座后这台手机就不再控制你的号码（地和金币都还在），确定吗？')) return;
  send({ type: 'leave' }); if (!hostToken) remember(''); wasMe = false; $('#edit-view').hidden = true;
};
for (const b of document.querySelectorAll('.tab')) b.onclick = () => { tab = b.dataset.tab; render(); };
setInterval(() => { if (game && me) renderAction(); }, 1000);
fetch('/fuweng/board.json').then(r => r.json()).then(b => { board = b; render(); }).catch(() => {});
connect();
