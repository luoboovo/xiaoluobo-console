// 你画我猜 · 直播画面（1280×720）：左边玩家和分数，中间实时画板，右边猜词动态，上面提示和倒计时。
const $ = selector => document.querySelector(selector), stage = $('#stage');
const preview = new URLSearchParams(location.search).has('preview');
const ink = new DrawInk($('#board'));
const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let game = null, clockOffset = 0, qr = { link: '', image: '' }, qrAt = 0, scores = new Map(), seenFeed = 0;
function fit() { const scale = Math.min(innerWidth / 1280, innerHeight / 720); stage.style.transform = `scale(${scale})`; stage.style.left = (innerWidth - 1280 * scale) / 2 + 'px'; stage.style.top = (innerHeight - 720 * scale) / 2 + 'px'; }
addEventListener('resize', fit); fit();
function avatar(player, cls = 'avatar') {
  const el = document.createElement('span'); el.className = cls; el.textContent = Array.from(player.name)[0] || '？';
  if (player.face) { const img = document.createElement('img'); img.alt = ''; img.src = '/api/avatar?url=' + encodeURIComponent(player.face); img.onerror = () => img.remove(); el.append(img); }
  return el;
}
const phaseOf = () => game.phase === 'paused' ? game.turn?.paused_phase : game.phase;
function remaining() { const t = game?.turn; if (!t) return 0; return game.phase === 'paused' ? t.remaining || 0 : Math.max(0, t.deadline - (Date.now() + clockOffset)); }

function renderPlayers() {
  const list = $('#players'), players = game.players;
  $('#players-empty').hidden = players.length > 0;
  list.className = players.length > 20 ? 'tiny' : players.length > 10 ? 'compact' : '';
  const rows = players.map(p => {
    const li = document.createElement('li');
    li.className = 'player' + (p.drawing ? ' drawing' : '') + (p.guessed ? ' guessed' : '');
    const seat = document.createElement('span'); seat.className = 'seat'; seat.textContent = p.seat;
    const name = document.createElement('span'); name.className = 'name'; name.textContent = p.name;
    const phone = document.createElement('span'); phone.className = 'phone'; phone.textContent = p.online ? '📱' : p.claimed ? '' : '未入座'; phone.title = p.online ? '手机已连上' : '还没打开链接坐下';
    const score = document.createElement('span'); score.className = 'score'; score.textContent = p.score;
    li.append(seat, avatar(p), name, phone, score);
    if (p.drawing) { const state = document.createElement('span'); state.className = 'state'; state.textContent = '✏️'; li.append(state); }
    else if (p.guessed) { const state = document.createElement('span'); state.className = 'state'; state.textContent = '✅'; li.append(state); }
    const before = scores.get(p.id); if (before !== undefined && before < p.score) li.classList.add('bump');
    scores.set(p.id, p.score);
    return li;
  });
  list.replaceChildren(...rows);
}
function renderHint() {
  const t = game.turn, p = phaseOf(), hint = $('#hint');
  if (game.phase === 'enrolling') { hint.innerHTML = `<span class="join">发弹幕 <b>${escapeHtml(game.config.keyword)}</b> 报名</span>`; return; }
  if (game.phase === 'finished') { hint.innerHTML = '<span class="join">🏆 本局结束</span>'; return; }
  if (!t) { hint.innerHTML = ''; return; }
  if (p === 'choosing') { hint.innerHTML = `<span class="join">${t.seat}号 ${escapeHtml(t.drawer)} 正在选词…</span>`; return; }
  if (p === 'reveal') { hint.innerHTML = `<span class="topic">${escapeHtml(t.topic_name)}</span>答案<span class="answer">${escapeHtml(t.word || '')}</span>`; return; }
  const boxes = [...t.hint].map(ch => `<span class="box">${ch === '＿' ? '' : escapeHtml(ch)}</span>`).join('');
  hint.innerHTML = `<span class="topic">${escapeHtml(t.topic_name)}</span><span class="boxes">${boxes}</span><span class="len">${t.length}个字</span>`;
}
async function loadQr(force) {
  if (preview && !force) return;
  if (!force && Date.now() - qrAt < 30000) return;
  qrAt = Date.now();
  try { const response = await fetch('/api/draw-guess/qr'); if (response.ok) { qr = await response.json(); renderCover(); } } catch {}
}
function renderCover() {
  const cover = $('#cover'), t = game.turn, p = phaseOf();
  let html = '';
  if (game.phase === 'enrolling') {
    const showQr = game.config.show_qr && qr.image;
    html = `<h3>你画我猜 · 报名中</h3><p>在直播间发弹幕 <span class="key">${escapeHtml(game.config.keyword)}</span> 报名<br>拿到号码后打开主播发的链接，坐到自己的号码上</p>`;
    if (showQr) html += `<div class="qr"><img alt="观众入座二维码" src="${qr.image}"><p>手机扫码入座<br>轮到你时在手机上选词画画<br>大家发弹幕猜，猜中有分！</p></div>`;
    else html += `<p>已报名 <b>${game.players.length}</b> 人</p>`;
  } else if (game.phase === 'finished') {
    const top = (game.results || []).slice(0, 3), order = [1, 0, 2].filter(i => top[i]);
    html = `<h3>🏆 最终排名</h3><div class="winners">${order.map(i => `<div class="winner ${['first', 'second', 'third'][i]}" data-index="${i}"><b>${top[i].seat}号 ${escapeHtml(top[i].name)}</b><div class="podium">${top[i].score}分</div></div>`).join('')}</div>`;
  } else if (t && p === 'choosing') {
    const drawer = game.players.find(x => x.id === t.drawer_id);
    html = `<h3>✏️ ${t.seat}号 ${escapeHtml(t.drawer)}</h3><p>${drawer?.online ? '正在手机上选词…' : '等 TA 打开链接坐下…（时间到没来就跳过）'}</p>`;
  } else if (t && p === 'reveal') {
    html = `<p>答案是</p><div class="answer">${escapeHtml(t.word || '')}</div>${t.guessed.length ? `<div class="guessers">${t.guessed.map(g => `<span>${g.seat}号 ${escapeHtml(g.name)} +${g.points}</span>`).join('')}</div>` : '<p>这次没人猜中 😅</p>'}`;
  }
  if (game.phase === 'paused') html = `<h3>⏸ 暂停中</h3><p>主播马上回来</p>`;
  cover.hidden = !html;
  if (cover.dataset.html !== html) {
    cover.dataset.html = html; cover.innerHTML = html;
    // 领奖台的头像用脚本插入（头像地址不能写进 HTML 里拼）
    for (const el of cover.querySelectorAll('.winner')) el.prepend(avatar(game.results[Number(el.dataset.index)]));
  }
}
function renderFeed() {
  const items = game.feed.slice(0, 14), latest = items[0]?.sequence || 0;
  $('#feed').innerHTML = items.map(f => `<li class="${f.kind}${f.sequence > seenFeed ? ' fresh' : ''}">${f.kind === 'guess' ? `<b>${f.seat}号 ${escapeHtml(f.name)}：</b>${escapeHtml(f.text)}` : f.kind === 'correct' ? `✅ ${f.seat}号 ${escapeHtml(f.name)} 猜中 +${f.points}` : escapeHtml(f.text)}</li>`).join('');
  seenFeed = latest;
}
function renderLine() {
  const t = game.turn, p = phaseOf(), line = $('#drawer-line');
  if (game.phase === 'enrolling') line.innerHTML = `已报名 <b>${game.players.length}</b> 人 · 第一个猜中 ${game.config.points[0]} 分`;
  else if (game.phase === 'finished') line.textContent = '感谢参与！';
  else if (t && p === 'drawing') line.innerHTML = `✏️ <b>${t.seat}号 ${escapeHtml(t.drawer)}</b> 正在画 · 已有 ${t.guessed.length} 人猜中`;
  else line.textContent = '';
  $('#round-text').textContent = game.phase === 'enrolling' ? '报名中' : game.phase === 'finished' ? '已结束' : `第 ${game.round}/${game.config.rounds} 轮`;
}
function renderClock() {
  const t = game?.turn, p = game && phaseOf(), show = !!t && ['choosing', 'drawing', 'reveal'].includes(p) && game.phase !== 'finished';
  $('#clock').hidden = !show; if (!show) return;
  const left = remaining(), seconds = Math.ceil(left / 1000), ratio = Math.max(0, Math.min(1, left / (t.duration || 1)));
  $('#clock-text').textContent = seconds;
  $('#clock-fill').style.strokeDashoffset = String(163.4 * (1 - ratio));
  $('#clock').classList.toggle('urgent', p === 'drawing' && seconds <= 10);
}
function render(next) {
  game = next; clockOffset = game.now - Date.now();
  renderPlayers(); renderHint(); renderCover(); renderFeed(); renderLine(); renderClock();
  if (game.phase === 'enrolling' && game.config.show_qr) loadQr();
}
setInterval(() => { if (game) renderClock(); }, 250);
setInterval(() => { if (game?.phase === 'enrolling' && game.config.show_qr) loadQr(); }, 30000);
const events = new LuoboEvents('/api/events?draw=1' + (preview ? '&preview=1' : ''));
events.addEventListener('draw-guess', event => render(JSON.parse(event.data)));
events.addEventListener('draw-ink', event => ink.apply(JSON.parse(event.data)));
// 主播改了内网穿透地址：二维码马上换
events.addEventListener('draw-qr', () => { qrAt = 0; loadQr(true); });
events.onopen = () => { $('#connection').hidden = true; qrAt = 0; };
events.onerror = () => { $('#connection').hidden = false; $('#connection').textContent = '重新连接中…'; };
// 控制台预览：二维码也显示（主播看效果），只是不定时刷新。
if (preview) addEventListener('message', event => { if (event.origin === location.origin && event.data?.type === 'draw-guess-qr') loadQr(true); });
if (preview) loadQr(true);
