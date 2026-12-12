import { $, api, toast, escapeHtml } from './console-shared.js';

// 礼物墙 → 大礼物特效：搜索 B站 / 抖音有全屏特效的礼物，挑中哪个下载哪个；有人送这个礼物、或者弹幕发「🥕礼物名」就放。
// 「一键下载 500 元以上」：先问服务器有几个、多大，确认后在后台排队下载，这里每秒问一次进度，可以取消。
const form = $('#gift-video-form'), search = $('#gift-video-search'), results = $('#gift-video-results'), mine = $('#gift-video-mine'), names = $('#gift-video-names');
const bulkBox = $('#gift-video-bulk'), bulkButton = $('#gift-video-bulk-start');
const SHOW = 30, NAME = { bilibili: 'B站', douyin: '抖音' }, busy = new Set(), catalogs = {}, loading = {};
let state = null, platform = null, pollTimer = 0, lastOk = -1, bulkRunning = false;
const mb = size => size >= 1024 * 1048576 ? (size / 1024 / 1048576).toFixed(1) + ' GB' : size > 0 ? (size / 1048576).toFixed(1) + ' MB' : '';
const key = text => String(text).normalize('NFKC').replace(/\s/g, '').toLowerCase();
const picture = g => g.icon ? `<img src="${escapeHtml(g.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<i>🎁</i>';
const job = gift => platform + ':' + gift;

function render(next) {
  state = next;
  if (!platform) choose(state.platform || 'bilibili');
  for (const el of form.elements) if (el.name && el !== document.activeElement) { if (el.type === 'checkbox') el.checked = !!state[el.name]; else el.value = state[el.name]; }
  form.elements.cooldown.closest('label').hidden = state.who !== 'all';
  names.replaceChildren(...state.items.map(i => Object.assign(document.createElement('option'), { value: '🥕' + i.gift })));
  const total = state.items.reduce((sum, i) => sum + (i.size || 0), 0);
  $('#gift-video-total').textContent = state.items.length ? `${state.items.length} 个 · ${mb(total)}` : '';
  mine.innerHTML = state.items.length ? state.items.map(i => `<li data-gift="${escapeHtml(i.gift)}" data-platform="${i.platform}">${picture(i)}<span><b>🥕${escapeHtml(i.gift)}</b><small>${NAME[i.platform]} · ${i.yuan}元 · ${mb(i.size)}</small></span><button type="button" class="text-button" data-play>▶ 播放</button><button type="button" class="text-button" data-remove title="从电脑上删掉这个特效">删除</button></li>`).join('') : '<li class="empty">还没有下载，在下面搜一个，比如「浪漫城堡」</li>';
  if (state.bulk?.running) showBulk(state.bulk);
  renderResults();
}
// 切换 B站 / 抖音 的清单
function choose(next) {
  platform = next;
  for (const button of $('#gift-video-platform').querySelectorAll('[data-platform]')) button.classList.toggle('on', button.dataset.platform === platform);
  $('#gift-video-from').textContent = `从${NAME[platform]}挑选下载`;
  search.setAttribute('aria-label', `搜索${NAME[platform]}礼物特效`);
  results.innerHTML = ''; renderResults();
  if (catalogs[platform] || document.activeElement === search || search.value) loadCatalog();
}
function renderResults() {
  const catalog = catalogs[platform];
  if (!catalog) return;
  const word = key(search.value.replace('🥕', '')), have = new Set((state?.items || []).filter(i => i.platform === platform).map(i => i.gift));
  const found = catalog.filter(g => !word || key(g.gift).includes(word));
  results.innerHTML = (found.length ? found.slice(0, SHOW).map(g => `<li data-gift="${escapeHtml(g.gift)}">${picture(g)}<span><b>${escapeHtml(g.gift)}</b><small>${g.yuan}元${g.size ? ' · ' + mb(g.size) : ''}</small></span>${have.has(g.gift) ? '<em>已下载</em>' : `<button type="button" class="text-button" data-add ${busy.has(job(g.gift)) ? 'disabled' : ''}>${busy.has(job(g.gift)) ? '下载中…' : '下载'}</button>`}</li>`).join('') : `<li class="empty">没有找到这个礼物（只列出${NAME[platform]}现在上架、带全屏特效的）</li>`)
    + (found.length > SHOW ? `<li class="empty">还有 ${found.length - SHOW} 个，输入名字找</li>` : '');
}
// 清单比较大：点到搜索框才去平台拿，拿到后存在本机半天
function loadCatalog(refresh = false) {
  const p = platform;
  if (catalogs[p] && !refresh) return Promise.resolve();
  if (!loading[p]) {
    if (!catalogs[p]) results.innerHTML = `<li class="empty">正在从${NAME[p]}读取特效清单，第一次要十几秒…</li>`;
    loading[p] = api(`/api/gift-video/catalog?platform=${p}` + (refresh ? '&refresh=1' : '')).then(({ list }) => { catalogs[p] = list; if (p === platform) renderResults(); if (refresh) toast(`${NAME[p]}清单已更新：${list.length} 个礼物有特效`); })
      .catch(error => { if (!catalogs[p] && p === platform) results.innerHTML = `<li class="empty">${escapeHtml(error.message)}</li>`; toast(error.message, true); }).finally(() => { loading[p] = null; });
  }
  return loading[p];
}
$('#gift-video-platform').addEventListener('click', event => { const next = event.target.closest('[data-platform]')?.dataset.platform; if (next && next !== platform) choose(next); });
search.addEventListener('focus', () => loadCatalog());
search.addEventListener('input', () => { loadCatalog(); renderResults(); });
$('#gift-video-refresh').addEventListener('click', () => loadCatalog(true));

results.addEventListener('click', async event => {
  const gift = event.target.closest('[data-add]')?.closest('li').dataset.gift, p = platform, id = job(gift); if (!gift || busy.has(id)) return;
  busy.add(id); renderResults();
  try { const { state: next } = await api('/api/gift-video/add', { gift, platform: p }); busy.delete(id); render(next); toast(`「${gift}」下载好了，有人送这个礼物或弹幕发 🥕${gift} 就会放`); }
  catch (error) { busy.delete(id); renderResults(); toast(error.message, true); }
});
async function play(text, p = platform) { try { await api('/api/gift-video/play', { text, platform: p }); } catch (error) { toast(error.message, true); } }
mine.addEventListener('click', async event => {
  const row = event.target.closest('li'), gift = row?.dataset.gift; if (!gift) return;
  if (event.target.closest('[data-play]')) return play(gift, row.dataset.platform);
  if (event.target.closest('[data-remove]')) try { render((await api('/api/gift-video/remove', { gift, platform: row.dataset.platform })).state); } catch (error) { toast(error.message, true); }
});
$('#gift-video-try').addEventListener('submit', event => { event.preventDefault(); play(event.currentTarget.elements.text.value); });
$('#gift-video-stop').addEventListener('click', async () => { try { await api('/api/gift-video/stop', {}); } catch (error) { toast(error.message, true); } });

// —— 一键下载 500 元以上 ——
function showBulk(bulk) {
  bulkRunning = !!bulk.running; bulkButton.disabled = bulkRunning;
  if (!bulk.running && (!bulk.finished || bulkBox.dataset.closed === String(bulk.finished))) return;
  bulkBox.hidden = false;
  const name = NAME[bulk.platform], failed = bulk.failed || [], bar = $('#gift-video-bulk-bar');
  if (bulk.running) {
    const partial = bulk.bytes && bulk.total ? Math.min(bulk.current.length, (bulk.received || 0) / (bulk.bytes / bulk.total)) : 0;
    $('#gift-video-bulk-text').textContent = bulk.total ? `正在下载${name} ${bulk.yuan} 元以上的特效：${bulk.done} / ${bulk.total}` : `正在准备下载${name}的特效…`;
    bar.max = bulk.total || 1; bar.value = Math.min(bulk.total, bulk.done + partial);
    $('#gift-video-bulk-detail').textContent = [bulk.current.length ? '正在下：' + bulk.current.join('、') : '', `已下好 ${bulk.ok} 个`, failed.length ? `失败 ${failed.length} 个` : ''].filter(Boolean).join(' ｜ ');
    $('#gift-video-bulk-cancel').textContent = '取消';
  } else {
    $('#gift-video-bulk-text').textContent = bulk.error ? bulk.error : bulk.cancelled ? `已取消：下好了 ${bulk.ok} 个（下好的留着）` : `${name} ${bulk.yuan} 元以上的特效下载完了：成功 ${bulk.ok} 个${failed.length ? `，失败 ${failed.length} 个` : ''}`;
    bar.max = bulk.total || 1; bar.value = bulk.error ? 0 : bulk.cancelled ? bulk.done : bar.max;
    $('#gift-video-bulk-detail').textContent = failed.length ? '没下成的：' + failed.map(f => `${f.gift}（${f.error}）`).join('、') + '。可以在下面搜名字单独再下一次。' : '';
    $('#gift-video-bulk-cancel').textContent = '关闭';
  }
  bulkBox.dataset.done = bulk.running ? '' : String(bulk.finished);
}
function poll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    try {
      const bulk = await api('/api/gift-video/bulk');
      // 下好了新的：「已下载」跟着变
      if (bulk.ok !== lastOk || !bulk.running) { lastOk = bulk.ok; render(await api('/api/gift-video/state')); }
      showBulk(bulk);
      if (bulk.running) poll(); else toast($('#gift-video-bulk-text').textContent, !!bulk.error);
    } catch { poll(); }
  }, 800);
}
bulkButton.addEventListener('click', async () => {
  const p = platform, name = NAME[p];
  bulkButton.disabled = true; const label = bulkButton.textContent; bulkButton.textContent = '正在算有几个…';
  try {
    const { plan } = await api('/api/gift-video/bulk/plan', { platform: p });
    if (!plan.count) return toast(plan.full ? '已经下满了，先删掉几个不用的' : `${name} ${plan.yuan} 元以上、有特效的礼物都已经下载好了`);
    if (plan.free < plan.bytes + 300 * 1048576) return toast(`硬盘空间不够：大约要 ${mb(plan.bytes)}，数据所在的盘只剩 ${mb(plan.free)}，先清理一下再下`, true);
    const guess = plan.guessed ? `（其中 ${plan.guessed} 个问不到大小，按平均大小估的）` : '';
    if (!confirm(`${name}价格 ≥ ${plan.yuan} 元、有特效、还没下载的礼物有 ${plan.count} 个，一共大约 ${mb(plan.bytes)}${guess}。\n\n要全部下载吗？在后台排队下载，可以随时取消，下好的会留着。`)) return;
    delete bulkBox.dataset.closed;
    const { bulk } = await api('/api/gift-video/bulk/start', { platform: p });
    lastOk = 0; showBulk(bulk); poll();
  } catch (error) { toast(error.message, true); }
  finally { bulkButton.textContent = label; bulkButton.disabled = bulkRunning; }
});
$('#gift-video-bulk-cancel').addEventListener('click', async event => {
  if (event.currentTarget.textContent === '关闭') { bulkBox.hidden = true; bulkBox.dataset.closed = bulkBox.dataset.done; return; }
  try { showBulk((await api('/api/gift-video/bulk/cancel', {})).bulk); } catch (error) { toast(error.message, true); }
});

form.addEventListener('submit', event => event.preventDefault());
form.addEventListener('change', async () => {
  if (!form.reportValidity()) return;
  try { render((await api('/api/gift-video/config', { who: form.elements.who.value, cooldown: Number(form.elements.cooldown.value), onGift: form.elements.onGift.checked })).state); } catch (error) { toast(error.message, true); if (state) render(state); }
});
api('/api/gift-video/state').then(next => { render(next); if (next.bulk?.running) { lastOk = next.bulk.ok; poll(); } }).catch(error => toast(error.message, true));
