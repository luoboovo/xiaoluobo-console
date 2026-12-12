// 你画我猜 · 观众链接：选号码坐下；轮到自己时选主题、选词、画画（笔画实时传给主播画面）；其他时候看画、猜词。
const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search), key = params.get('k') || '';
const storeKey = 'draw-guess-seat:' + key;
// 主播画板：控制台打开的链接带 #host=凭证，直接坐到主播的位置。
const hostToken = new URLSearchParams(location.hash.slice(1)).get('host') || '';
const COLORS = ['#1f2a44', '#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#8e24aa', '#6d4c41', '#ec407a', '#90a4ae'];
const SIZES = [4, 10, 20, 36];
const ink = new DrawInk($('#board'));
let socket, game = null, me = null, clockOffset = 0, authTried = false, retry = 0, pickedTopic = '', toastTimer = 0;
let color = COLORS[0], size = SIZES[1], erasing = false, strokeId = 0, current = null, pending = [], flushTimer = 0;

const stored = () => { try { return JSON.parse(localStorage.getItem(storeKey) || 'null'); } catch { return null; } };
const remember = value => { try { value ? localStorage.setItem(storeKey, JSON.stringify(value)) : localStorage.removeItem(storeKey); } catch {} };
const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(text, kind = '') {
  const el = $('#toast'); el.textContent = text; el.className = 'toast ' + kind; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'error' ? 4000 : 2500);
}
function send(message) { if (socket?.readyState === 1) socket.send(JSON.stringify(message)); }

function connect() {
  if (!key) { $('#conn').textContent = '链接不完整，请向主播要完整的链接'; return; }
  const url = new URL('/draw/socket', location.href); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'; url.searchParams.set('k', key);
  if (params.get('r')) url.searchParams.set('r', params.get('r')); // 一键外网扫码的房间号
  socket = new WebSocket(url); authTried = false;
  socket.onopen = () => { retry = 0; $('#conn').className = 'conn ok'; };
  socket.onmessage = event => { let msg; try { msg = JSON.parse(event.data); } catch { return; } receive(msg); };
  socket.onclose = () => {
    $('#conn').className = 'conn'; $('#conn').textContent = retry > 3 ? '连不上主播，可能主播关了游戏或链接已更换' : '重新连接中…';
    setTimeout(connect, Math.min(8000, 1000 * 2 ** retry++));
  };
}
function receive(msg) {
  if (msg.type === 'state') {
    game = msg.state; me = game.me; clockOffset = game.now - Date.now();
    const saved = stored();
    if (!me && hostToken && !authTried) { authTried = true; send({ type: 'auth', token: hostToken }); }
    else if (!me && saved && !authTried) {
      authTried = true;
      if (saved.session === game.session) send({ type: 'auth', seat: saved.seat, token: saved.token }); else remember(null);
    }
    render();
  } else if (msg.type === 'ink') ink.apply(msg.op);
  else if (msg.type === 'claimed') { remember({ seat: msg.seat, token: msg.token, session: msg.session }); toast(`已坐到 ${msg.seat} 号`, 'good'); }
  else if (msg.type === 'auth-failed') { if (hostToken) toast('主播画板链接已失效，请回控制台重新点「打开主播画板」', 'error'); else remember(null); }
  else if (msg.type === 'guess-result') { if (msg.correct) toast(`猜中了！+${msg.points} 分`, 'good'); else toast('不对哦，再想想'); }
  else if (msg.type === 'error') toast(msg.message, 'error');
}

const phaseOf = () => game.phase === 'paused' ? game.turn?.paused_phase : game.phase;
const isDrawer = () => !!(me && game.turn && game.turn.drawer_id === me.id && game.phase !== 'finished');
function remaining() {
  const t = game?.turn; if (!t) return 0;
  if (game.phase === 'paused') return t.remaining || 0;
  return Math.max(0, t.deadline - (Date.now() + clockOffset));
}
function render() {
  if (!game) return;
  const t = game.turn, phase = game.phase, drawer = isDrawer();
  $('#phase-chip').textContent = { enrolling: '报名中', choosing: '选词中', drawing: '画画中', reveal: '公布答案', paused: '已暂停', finished: '游戏结束' }[phase] || '';
  // 座位
  $('#seat-view').hidden = !!me;
  if (!me) {
    $('#seat-empty').hidden = game.players.length > 0;
    $('#seat-grid').innerHTML = game.players.map(p => `<button type="button" class="seat${p.claimed ? ' taken' : ''}" data-seat="${p.seat}" ${p.claimed ? 'aria-disabled="true"' : ''}><b>${p.seat}</b><span>${p.host ? '👑 ' : ''}${escapeHtml(p.name)}</span><small>${p.host ? '主播' : p.claimed ? '已有人坐' : '点我坐下'}</small></button>`).join('');
  }
  $('#me-bar').hidden = !me;
  $('#leave').hidden = !!hostToken;
  if (me) { $('#me-seat').textContent = me.seat + '号'; $('#me-name').textContent = me.name; $('#me-score').textContent = me.score + ' 分'; }
  // 选词
  const choosing = drawer && phase === 'choosing' && me.options;
  $('#choose-panel').hidden = !choosing;
  if (choosing) {
    const topics = Object.keys(me.options);
    if (!topics.includes(pickedTopic)) pickedTopic = topics[0] || '';
    $('#topic-list').innerHTML = topics.map(id => `<button type="button" role="tab" class="topic${id === pickedTopic ? ' active' : ''}" aria-selected="${id === pickedTopic}" data-topic="${escapeHtml(id)}">${escapeHtml(me.options[id].name)}</button>`).join('');
    // 每个词下面标难度（简单 / 普通 / 困难）
    const option = me.options[pickedTopic], LEVEL = { easy: '简单', normal: '普通', hard: '困难' };
    $('#word-list').innerHTML = (option?.words || []).map((word, index) => { const level = option.levels?.[index]; return `<button type="button" class="word" data-index="${index}">${escapeHtml(word)}${LEVEL[level] ? `<small class="level level-${level}">${LEVEL[level]}</small>` : ''}</button>`; }).join('');
  } else pickedTopic = '';
  // 横幅：画手看到要画的词；其他人看到提示
  const drawerName = t ? `${t.seat}号 ${escapeHtml(t.drawer)}` : '';
  let banner = '';
  if (phase === 'enrolling') banner = me ? '等主播开始游戏…' : '';
  else if (phase === 'finished') banner = '游戏结束！看看排行榜';
  else if (t) {
    const p = phaseOf();
    if (p === 'choosing') banner = drawer ? '选一个词开始画' : `${drawerName} 正在选词…`;
    else if (p === 'drawing') banner = drawer ? `请画：<span class="word-big">${escapeHtml(me.word || '')}</span>` : `${drawerName} 在画 · ${escapeHtml(t.topic_name)} <span class="mask">${escapeHtml(t.hint)}</span>`;
    else if (p === 'reveal') banner = `答案：<span class="word-big">${escapeHtml(t.word || me?.word || '')}</span>`;
    if (phase === 'paused') banner = '⏸ 主播暂停了 · ' + banner;
  }
  $('#banner').innerHTML = banner;
  // 画板上的遮罩
  const cover = $('#board-cover');
  let coverHtml = '';
  if (phase === 'enrolling') coverHtml = `等待开始<small>已报名 ${game.players.length} 人</small>`;
  else if (phase === 'finished') { const top = game.results?.[0]; coverHtml = top ? `🏆 冠军<span class="answer">${top.seat}号 ${escapeHtml(top.name)}</span><small>${top.score} 分</small>` : '游戏结束'; }
  else if (t && phaseOf() === 'choosing' && !drawer) coverHtml = `${drawerName} 正在选词…`;
  else if (t && phaseOf() === 'reveal') coverHtml = `答案是<span class="answer">${escapeHtml(t.word || '')}</span><small>${t.guessed.length ? t.guessed.map(g => `${g.seat}号 ${escapeHtml(g.name)} +${g.points}`).join('　') : '没人猜中'}</small>`;
  cover.hidden = !coverHtml; cover.innerHTML = coverHtml;
  // 工具和猜词
  const canDraw = drawer && phase === 'drawing';
  document.body.classList.toggle('drawing', canDraw);
  $('#tools').hidden = !canDraw;
  const guessed = me && t?.guessed.some(g => g.id === me.id);
  $('#guess-form').hidden = !(me && !drawer && phase === 'drawing' && !guessed);
  renderFeed(); renderRanking(); renderTimer();
}
function renderFeed() {
  const items = game.feed.slice(0, 30);
  $('#feed').innerHTML = items.length ? items.map(f => `<li class="${f.kind}">${f.kind === 'guess' ? `<b>${f.seat}号 ${escapeHtml(f.name)}：</b>${escapeHtml(f.text)}` : f.kind === 'correct' ? `✅ ${f.seat}号 ${escapeHtml(f.name)} 第${f.rank}个猜中 +${f.points}` : escapeHtml(f.text)}</li>`).join('') : '<li class="empty">还没有动态</li>';
}
function renderRanking() {
  const list = [...game.players].sort((a, b) => b.score - a.score || a.seat - b.seat);
  $('#ranking').innerHTML = list.length ? list.map((p, i) => `<li class="${me && p.id === me.id ? 'me' : ''}"><span class="rank">${i + 1}</span><span class="seat-badge">${p.seat}</span><span class="name">${escapeHtml(p.name)}${p.drawing ? ' ✏️' : ''}${p.guessed ? ' <span class="tag">已猜中</span>' : ''}</span><span class="pts">${p.score}</span></li>`).join('') : '<li class="empty">还没有人报名</li>';
}
function renderTimer() {
  const t = game?.turn, p = game && phaseOf(), show = !!t && ['choosing', 'drawing', 'reveal'].includes(p) && game.phase !== 'finished';
  $('#timer-bar').hidden = !show;
  if (!show) return;
  const left = remaining(), total = t.duration || 1, seconds = Math.ceil(left / 1000);
  $('#timer-fill').style.width = Math.max(0, Math.min(100, left / total * 100)) + '%';
  $('#timer-text').textContent = (game.phase === 'paused' ? '暂停 ' : '') + seconds + ' 秒';
  $('#choose-timer').textContent = seconds + ' 秒';
}
setInterval(() => { if (game) renderTimer(); }, 250);

// —— 坐下 / 离座 ——
$('#seat-grid').addEventListener('click', event => {
  const button = event.target.closest('[data-seat]'); if (!button) return;
  const seat = Number(button.dataset.seat), player = game.players.find(p => p.seat === seat);
  if (player.host) return toast('这是主播的位置', 'error');
  if (player.claimed) return toast(`${seat}号已经有人坐了；如果是你换了手机，请让主播点「让座」`, 'error');
  if (!confirm(`确定你是 ${seat}号「${player.name}」吗？`)) return;
  const saved = stored();
  send({ type: 'claim', seat, token: saved?.seat === seat && saved.session === game.session ? saved.token : '' });
});
$('#leave').onclick = () => { if (!confirm('离开座位后别人可以坐你的号码，确定吗？')) return; send({ type: 'leave' }); remember(null); };
// —— 选词 ——
$('#topic-list').addEventListener('click', event => { const button = event.target.closest('[data-topic]'); if (!button) return; pickedTopic = button.dataset.topic; render(); });
$('#word-refresh').addEventListener('click', () => { if (pickedTopic) send({ type: 'refresh', topic: pickedTopic }); });
$('#word-list').addEventListener('click', event => { const button = event.target.closest('[data-index]'); if (!button) return; send({ type: 'choose', topic: pickedTopic, index: Number(button.dataset.index) }); });
// —— 猜词 ——
$('#guess-form').addEventListener('submit', event => {
  event.preventDefault();
  const text = $('#guess-input').value.trim(); if (!text) return;
  send({ type: 'guess', text }); $('#guess-input').value = '';
});
// —— 画画：按下发「新一笔」，移动的点攒 40 毫秒发一次；自己这边立刻画出来 ——
function renderTools() {
  // 页面的 CSP 不许 HTML 里写 style，颜色和圆点大小用脚本设置。
  $('#colors').innerHTML = COLORS.map(c => `<button type="button" class="color${!erasing && c === color ? ' active' : ''}" role="radio" aria-checked="${!erasing && c === color}" aria-label="颜色 ${c}" data-color="${c}"></button>`).join('');
  for (const b of $('#colors').children) b.style.background = b.dataset.color;
  $('#sizes').innerHTML = SIZES.map(s => `<button type="button" class="size${s === size ? ' active' : ''}" role="radio" aria-checked="${s === size}" aria-label="粗细 ${s}" data-size="${s}"><i></i></button>`).join('');
  for (const b of $('#sizes').children) { const d = Math.min(26, Number(b.dataset.size) * .7 + 3) + 'px'; b.firstChild.style.width = d; b.firstChild.style.height = d; }
  $('#eraser').setAttribute('aria-pressed', erasing);
}
$('#colors').addEventListener('click', event => { const b = event.target.closest('[data-color]'); if (!b) return; color = b.dataset.color; erasing = false; renderTools(); });
$('#sizes').addEventListener('click', event => { const b = event.target.closest('[data-size]'); if (!b) return; size = Number(b.dataset.size); renderTools(); });
$('#eraser').onclick = () => { erasing = !erasing; renderTools(); };
$('#undo').onclick = () => { flush(); const op = { t: 'u' }; ink.apply(op); send({ type: 'ink', op }); };
$('#clear').onclick = () => { if (!confirm('清空整幅画？')) return; flush(); const op = { t: 'c' }; ink.apply(op); send({ type: 'ink', op }); };
renderTools();
const canDraw = () => isDrawer() && game.phase === 'drawing';
function flush() {
  clearTimeout(flushTimer); flushTimer = 0;
  if (!current || !pending.length) return;
  const op = { t: 'p', id: current.id, p: pending }; pending = [];
  ink.apply(op); send({ type: 'ink', op });
}
const board = $('#board');
board.addEventListener('pointerdown', event => {
  if (!canDraw() || current) return;
  event.preventDefault(); board.setPointerCapture(event.pointerId);
  const [x, y] = ink.point(event);
  current = { id: ++strokeId, pointer: event.pointerId, last: [x, y] };
  const op = { t: 's', id: current.id, c: erasing ? '#ffffff' : color, w: erasing ? Math.max(size, 20) : size, p: [x, y] };
  ink.apply(op); send({ type: 'ink', op });
});
board.addEventListener('pointermove', event => {
  if (!current || event.pointerId !== current.pointer) return;
  if (!canDraw()) { current = null; pending = []; return; }
  for (const e of event.getCoalescedEvents?.() || [event]) {
    const [x, y] = ink.point(e);
    if (Math.abs(x - current.last[0]) + Math.abs(y - current.last[1]) < 3) continue;
    current.last = [x, y]; pending.push(x, y);
  }
  if (pending.length >= 300) flush(); else if (!flushTimer && pending.length) flushTimer = setTimeout(flush, 40);
});
const end = event => { if (!current || event.pointerId !== current.pointer) return; flush(); current = null; };
board.addEventListener('pointerup', end); board.addEventListener('pointercancel', end);
connect();
