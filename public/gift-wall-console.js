import { $, api, toast, escapeHtml } from './console-shared.js';

// 礼物墙页面：两个画面的地址、预览、试一下、礼物记录设置（头像、条数、自动存图、文件夹）、礼物特效设置、最近记录、价值档位。
const view = $('#gift-wall-view'), recordForm = $('#gift-wall-record'), fxForm = $('#gift-wall-fx');
let current = null, saveTimer = 0, dirty = false, count = 1, demoGifts = [];
const NAMES = ['萝卜头', '奶茶不加糖', '小企鹅', '星星糖', '晚风', '柚子汽水', '喵喵拳', '糯米团子'];
const pick = list => list[Math.floor(Math.random() * list.length)];

// —— 地址 ——
for (const button of view.querySelectorAll('[data-gw-open]')) button.addEventListener('click', () => window.open(location.origin + button.dataset.gwOpen, '_blank', 'noopener'));
for (const button of view.querySelectorAll('[data-gw-copy]')) button.addEventListener('click', async () => {
  const record = button.dataset.gwCopy === '/gift-record/';
  try { await navigator.clipboard.writeText(location.origin + button.dataset.gwCopy); toast(record ? '礼物记录地址已复制：浏览器源宽 420、高 800' : '礼物特效地址已复制：浏览器源和直播画面一样大（比如 1920 × 1080），放在最上面'); }
  catch { toast('复制失败，请手动复制：' + location.origin + button.dataset.gwCopy, true); }
});
// 预览里的礼物记录跟着预览框大小缩放
const stage = view.querySelector('.gift-wall-stage');
new ResizeObserver(() => stage.style.setProperty('--gw-scale', Math.max(0.45, Math.min(1.1, stage.clientWidth / 1000)).toFixed(3))).observe(stage);

// —— 试一下 ——
// 用当前平台礼物库里的真礼物（礼物库自己存的图）：每个价位挑一个最接近的，覆盖所有卡片档位；B站再加盲盒和开通舰长。
const yuanOf = g => g.coinType === 'douyin' ? g.price / 10 : g.coinType === 'silver' ? 0 : g.price / 1000;
const yuanText = y => (Math.round(y * 100) / 100) + '元';
function chooseGifts(list) {
  const boxes = list.filter(g => g.icon && /盲盒/.test(g.name) && yuanOf(g) > 0), box = boxes.find(g => g.name === '心动盲盒') || boxes[0];
  const pool = list.filter(g => g.icon && yuanOf(g) > 0 && !/盲盒/.test(g.name)), used = new Set();
  const near = target => { let best = null, gap = Infinity; for (const g of pool) { if (used.has(g.id)) continue; const d = Math.abs(Math.log(yuanOf(g) / target)); if (d < gap) { gap = d; best = g; } } if (best) used.add(best.id); return best; };
  const douyin = pool.some(g => g.coinType === 'douyin');
  const out = (douyin ? [0.1, 1, 9.9, 52, 99.9, 300, 1314, 3000] : [0.1, 1, 10, 52, 300, 1314]).map(near).filter(Boolean).map(g => ({ giftId: g.id, name: g.name, yuan: yuanOf(g) }));
  if (!douyin) {
    // 盲盒：按钮是盲盒本身，送出去的记录是「盲盒 爆出 某个礼物」
    const inside = box && near(yuanOf(box)); if (inside) out.splice(3, 0, { giftId: inside.id, imageId: box.id, name: box.name, blind: box.name, yuan: yuanOf(inside) });
    out.splice(out.length - 2, 0, { icon: '⚓', gift: '舰长', name: '舰长', yuan: 138, guard: 3, guardBuy: true });
  }
  return out;
}
function giftButton(g) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'gift-wall-gift'; b.title = g.blind ? `${g.blind}（开出 ${g.name}）` : g.name;
  b.innerHTML = (g.giftId != null ? `<img src="/api/gifts/${g.imageId ?? g.giftId}/image" alt="" loading="lazy">` : `<i>${g.icon}</i>`) + `${escapeHtml(g.name)}<small>${yuanText(g.yuan)}</small>`;
  b.addEventListener('click', () => test({ kind: 'gift', gift: { ...g, user: pick(NAMES), count, guard: g.guard || pick([0, 0, 0, 3, 2, 1]) } }));
  return b;
}
async function loadDemoGifts() {
  try { demoGifts = chooseGifts(await api('/api/gifts')); } catch (error) { demoGifts = []; toast(error.message, true); }
  $('#gift-wall-gifts').replaceChildren(...(demoGifts.length ? demoGifts.map(giftButton) : [Object.assign(document.createElement('span'), { className: 'gift-wall-empty', textContent: '礼物库还是空的，先到「礼物库」点刷新' })]));
}
loadDemoGifts();
for (const n of [1, 10, 66, 520]) {
  const c = document.createElement('button');
  c.type = 'button'; c.className = 'gift-wall-chip' + (n === 1 ? ' on' : ''); c.textContent = 'x' + n;
  c.addEventListener('click', () => { count = n; for (const x of $('#gift-wall-counts').children) x.classList.toggle('on', x === c); });
  $('#gift-wall-counts').append(c);
}
for (const button of view.querySelectorAll('[data-gw-try]')) button.addEventListener('click', () => {
  const list = demoGifts.filter(x => x.giftId != null && !x.blind);
  if (!list.length) return toast('礼物库还是空的，先到「礼物库」点刷新', true);
  test({ kind: button.dataset.gwTry, gift: { giftId: pick(list).giftId } });
});
async function test(input) { try { await api('/api/gift-wall/test', input); } catch (error) { toast(error.message, true); } }

// —— 设置 ——
const fields = form => [...form.elements].filter(el => el.name);
function readSettings() {
  const s = structuredClone(current.settings);
  for (const el of fields(recordForm)) s.record[el.name] = el.type === 'checkbox' ? el.checked : Number(el.value);
  for (const el of fields(fxForm)) { const [group, key] = el.name.split('.'); s.fx[group][key] = el.type === 'checkbox' ? el.checked : Number(el.value); }
  return s;
}
const showOutput = el => { const out = el.nextElementSibling; if (out?.tagName === 'OUTPUT') out.textContent = Number(el.value) === 0 ? '关' : Number(el.value).toFixed(1) + '×'; };
function changed(event) {
  if (event.target.type === 'range') showOutput(event.target);
  if (event.target.type === 'number' && (!event.target.checkValidity() || event.target.value === '')) return;
  dirty = true; clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { const { state } = await api('/api/gift-wall/config', { settings: readSettings() }); dirty = false; render(state); }
    catch (error) { dirty = false; toast(error.message, true); if (current) render(current); }
  }, 350);
}
recordForm.addEventListener('input', changed); fxForm.addEventListener('input', changed);
recordForm.addEventListener('submit', e => e.preventDefault()); fxForm.addEventListener('submit', e => e.preventDefault());

$('#gift-wall-choose').addEventListener('click', async () => { try { const { state } = await api('/api/gift-wall/folder', {}); render(state); } catch (error) { toast(error.message, true); } });
$('#gift-wall-open-folder').addEventListener('click', async () => { try { await api('/api/gift-wall/open', {}); } catch (error) { toast(error.message, true); } });
$('#gift-wall-clear').addEventListener('click', async () => { try { const { state } = await api('/api/gift-wall/clear', {}); render(state); toast('已清空礼物记录（已存的图片还在文件夹里）'); } catch (error) { toast(error.message, true); } });
$('#gift-wall-records').addEventListener('click', async event => {
  const button = event.target.closest('[data-open-id]'); if (!button) return;
  try { await api('/api/gift-wall/open', { id: button.dataset.openId }); } catch (error) { toast(error.message, true); }
});

function render(state) {
  if (!state?.settings) return;
  current = state;
  view.classList.toggle('gift-wall-locked', !!state.locked);
  if (!dirty) {
    const active = document.activeElement;
    for (const el of fields(recordForm)) if (el !== active) { const v = state.settings.record[el.name]; if (el.type === 'checkbox') el.checked = v; else el.value = v; }
    for (const el of fields(fxForm)) if (el !== active) { const [group, key] = el.name.split('.'); const v = state.settings.fx[group][key]; if (el.type === 'checkbox') el.checked = v; else el.value = v; showOutput(el); }
  }
  $('#gift-wall-folder').textContent = state.folder;
  $('#gift-wall-choose').hidden = $('#gift-wall-open-folder').hidden = !state.desktop;
  const time = t => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
  $('#gift-wall-records').innerHTML = state.records.length ? state.records.map(r => `<li><em>${time(r.time)}</em><span title="${escapeHtml(r.user)}">${escapeHtml(r.user)} ${escapeHtml(r.blind ? r.blind + ' 爆出 ' + r.gift : (r.action || '投喂') + ' ' + r.gift)} x${r.count}${r.demo ? '（测试）' : ''}</span><em>${r.yuan}元</em>${r.file && state.desktop ? `<button type="button" class="text-button" data-open-id="${escapeHtml(r.id)}">看图</button>` : ''}</li>`).join('') : '<li class="empty">还没有礼物</li>';
}

// 价值档位预览
GiftRecord.prepare({ user: '萝卜头', icon: '🎁', count: 1 }).then(base => {
  for (const tier of GiftRecord.TIERS) {
    const img = new Image();
    img.src = GiftRecord.drawCard({ ...base, gift: `${tier.name}档 · ${tier.min}元起`, yuan: tier.min }).toDataURL();
    img.alt = `${tier.name}：${tier.min} 元起`;
    $('#gift-wall-tiers').append(img);
  }
});

addEventListener('gift-wall-state', event => render(event.detail));
api('/api/gift-wall/state').then(render).catch(error => toast(error.message, true));
