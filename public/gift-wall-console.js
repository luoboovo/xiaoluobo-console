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
// 用当前平台礼物库里的真礼物（礼物库自己存的图），覆盖所有卡片档位：抖音每个价位挑一个最接近的；B站用常见礼物，再加盲盒和开通舰长。
const yuanOf = g => g.coinType === 'douyin' ? g.price / 10 : g.coinType === 'silver' ? 0 : g.price / 1000;
const yuanText = y => (Math.round(y * 100) / 100) + '元';
// B站常见礼物（名字, 元）：每个卡片档位一个——普通、小心意、贴心、豪华、至尊、传说
const BILI_COMMON = [['小花花', 0.1], ['粉丝团灯牌', 1], ['告白花束', 22], ['星愿水晶球', 100], ['守护之翼', 200], ['小电视飞船', 1245]];
// 盲盒里爆出来的候选
const BILI_BOX = [['情书', 5.2], ['干杯', 6.6], ['B坷垃', 9.9], ['星河入梦', 19.9], ['告白花束', 19.9]];
function chooseGifts(list) {
  const boxes = list.filter(g => g.icon && /盲盒/.test(g.name) && yuanOf(g) > 0), box = boxes.find(g => g.name === '心动盲盒') || boxes[0];
  const pool = list.filter(g => g.icon && yuanOf(g) > 0 && !/盲盒/.test(g.name)), used = new Set();
  const near = target => { let best = null, gap = Infinity; for (const g of pool) { if (used.has(g.id)) continue; const d = Math.abs(Math.log(yuanOf(g) / target)); if (d < gap) { gap = d; best = g; } } if (best) used.add(best.id); return best; };
  const douyin = pool.some(g => g.coinType === 'douyin');
  // B站礼物库里混着各个直播间的定制 / 联名礼物，按价格挑容易挑到别人家的；先用大家都认识的常见礼物，库里没有才按价格挑
  const named = (name, yuan) => { const same = pool.filter(g => g.name === name && !used.has(g.id)), g = same.find(x => Math.abs(yuanOf(x) - yuan) < 0.01) || same[0]; if (g) used.add(g.id); return g || near(yuan); };
  const out = (douyin ? [0.1, 1, 9.9, 52, 99.9, 300, 1314, 3000].map(near) : BILI_COMMON.map(([name, yuan]) => named(name, yuan))).filter(Boolean).map(g => ({ giftId: g.id, name: g.name, yuan: yuanOf(g) }));
  if (!douyin) {
    // 盲盒：按钮是盲盒本身，送出去的记录是「盲盒 爆出 某个礼物」（爆出来的也挑常见礼物里价格最接近的）
    const inner = BILI_BOX.map(([name, yuan]) => pool.find(g => g.name === name && Math.abs(yuanOf(g) - yuan) < 0.01 && !used.has(g.id))).filter(Boolean);
    const inside = box && (inner.sort((a, b) => Math.abs(Math.log(yuanOf(a) / yuanOf(box))) - Math.abs(Math.log(yuanOf(b) / yuanOf(box))))[0] || near(yuanOf(box)));
    if (inside) { used.add(inside.id); out.splice(3, 0, { giftId: inside.id, imageId: box.id, name: box.name, blind: box.name, yuan: yuanOf(inside) }); }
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
  try {
    const list = await api('/api/gifts');
    demoGifts = chooseGifts(list);
    // 专属规则「指定礼物」输入框的候选：当前平台礼物库里的礼物名
    $('#gift-wall-gift-names').replaceChildren(...[...new Set(list.map(g => g.name))].map(name => Object.assign(document.createElement('option'), { value: name })));
  } catch (error) { demoGifts = []; toast(error.message, true); }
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
// 礼物记录表单的名字可以带点（frame.on、fonts.name）：按路径读写；勾选框是开关、数字框是数字、其他（下拉、字体）是文字
const getPath = (obj, name) => name.split('.').reduce((v, k) => v?.[k], obj);
const setPath = (obj, name, value) => { const keys = name.split('.'), last = keys.pop(); keys.reduce((v, k) => v[k] ??= {}, obj)[last] = value; };
const valueOf = el => el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? Number(el.value) : el.value.trim();
function showFrameBy() { const by = recordForm.elements['frame.by'].value; for (const el of recordForm.querySelectorAll('[data-frame-by]')) el.hidden = el.dataset.frameBy !== by; }
function readSettings() {
  const s = structuredClone(current.settings);
  for (const el of fields(recordForm)) setPath(s.record, el.name, valueOf(el));
  for (const el of fields(fxForm)) { const [group, key] = el.name.split('.'); s.fx[group][key] = el.type === 'checkbox' ? el.checked : Number(el.value); }
  s.fx.custom = readCustom();
  return s;
}
const showOutput = el => { const out = el.nextElementSibling; if (out?.tagName === 'OUTPUT') out.textContent = el.dataset.unit ? el.value + ' ' + el.dataset.unit : Number(el.value) === 0 ? '关' : Number(el.value).toFixed(1) + '×'; };

// —— 专属规则：指定礼物 / 价格范围 → 放哪几种特效 ——
const FX_NAMES = [['rise', '🎈 上升'], ['pile', '🧺 堆满'], ['fireworks', '🎆 烟花']];
const customList = $('#gift-wall-custom-list');
function ruleRow(rule) {
  const li = document.createElement('li');
  li.dataset.type = rule.type;
  li.innerHTML = (rule.type === 'gift'
    ? `<em>指定礼物</em><input type="text" data-k="gift" list="gift-wall-gift-names" maxlength="40" placeholder="礼物名，比如 小花花">`
    : `<em>价格范围</em><input type="number" data-k="min" min="0" max="1000000" step="0.1">元 ～<input type="number" data-k="max" min="0" max="1000000" step="0.1">元<small class="lottery-help">（0 = 不限）</small>`)
    + `<button type="button" class="text-button" data-remove title="删掉这条">删除</button><span class="gift-wall-fx-pick">${FX_NAMES.map(([k, n]) => `<label><input type="checkbox" data-fx="${k}">${n}</label>`).join('')}</span>`;
  if (rule.type === 'gift') li.querySelector('[data-k=gift]').value = rule.gift || '';
  else { li.querySelector('[data-k=min]').value = rule.min ?? 0; li.querySelector('[data-k=max]').value = rule.max ?? 0; }
  for (const box of li.querySelectorAll('[data-fx]')) box.checked = (rule.fx || []).includes(box.dataset.fx);
  return li;
}
function readCustom() {
  return [...customList.children].map(li => {
    const fx = [...li.querySelectorAll('[data-fx]:checked')].map(b => b.dataset.fx);
    if (li.dataset.type === 'gift') return { type: 'gift', gift: li.querySelector('[data-k=gift]').value.trim(), fx };
    const num = k => { const v = Number(li.querySelector(`[data-k=${k}]`).value); return Number.isFinite(v) && v >= 0 ? v : 0; };
    return { type: 'range', min: num('min'), max: num('max'), fx };
  });
}
function renderCustom(rules) {
  // 正在输入的时候不重画（会把光标弄丢）；内容一样也不重画
  if (customList.contains(document.activeElement) || JSON.stringify(readCustom()) === JSON.stringify(rules)) return;
  customList.replaceChildren(...rules.map(ruleRow));
}
function addRule(rule) {
  if (customList.children.length >= 30) return toast('专属规则最多 30 条', true);
  const li = ruleRow(rule); customList.append(li); li.querySelector('input').focus();
  changed({ target: li.querySelector('input') });
}
$('#gift-wall-add-gift').addEventListener('click', () => addRule({ type: 'gift', gift: '', fx: ['fireworks'] }));
$('#gift-wall-add-range').addEventListener('click', () => addRule({ type: 'range', min: 0, max: 0, fx: ['rise'] }));
customList.addEventListener('click', event => { const b = event.target.closest('[data-remove]'); if (!b) return; b.closest('li').remove(); changed({ target: b }); });
function changed(event) {
  if (event.target.type === 'range') showOutput(event.target);
  if (event.target.name === 'frame.by') showFrameBy();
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
// 一键清屏：只清两个画面上的礼物（和正在放的特效）；存好的图片、长截图要用的历史都还在
async function wipe() { try { const { state } = await api('/api/gift-wall/clear', {}); render(state); toast('已清屏：画面上的礼物清掉了，存的图片和长截图记录都还在'); } catch (error) { toast(error.message, true); } }
$('#gift-wall-clear').addEventListener('click', wipe);
$('#gift-wall-wipe').addEventListener('click', wipe);
// 控制台预览开关：关着时不加载两个预览画面（直播软件里的照常推送）；打开时重新加载，拿到的就是最新状态。记在这台电脑上。
function showPreviewSwitch() {
  const on = localStorage.getItem('giftWallPreview') !== 'off', button = $('#gift-wall-preview-toggle');
  button.textContent = on ? '👁 控制台预览：开' : '🙈 控制台预览：关';
  button.setAttribute('aria-pressed', String(on));
  $('#gift-wall-preview-off').hidden = on;
}
$('#gift-wall-preview-toggle').addEventListener('click', () => {
  const on = localStorage.getItem('giftWallPreview') === 'off';
  if (on) localStorage.removeItem('giftWallPreview'); else localStorage.setItem('giftWallPreview', 'off');
  showPreviewSwitch();
  window.dispatchEvent(new Event('gift-wall-preview'));
});
showPreviewSwitch();

// —— 长截图：选几天，把这几天所有礼物按时间拼成长图（礼物多就分几张），一张画好传一张，不一次占太多内存 ——
const longFrom = $('#gift-wall-long-from'), longTo = $('#gift-wall-long-to'), longStatus = $('#gift-wall-long-status');
const dayText = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function quickRange(days) {
  const to = new Date(), from = new Date(to.getFullYear(), to.getMonth(), to.getDate() - days + 1);
  longFrom.value = dayText(from); longTo.value = dayText(to);
  for (const c of $('#gift-wall-long-quick').children) c.classList.toggle('on', Number(c.dataset.days) === days);
}
quickRange(1);
$('#gift-wall-long-quick').addEventListener('click', event => { const c = event.target.closest('[data-days]'); if (c) quickRange(Number(c.dataset.days)); });
for (const input of [longFrom, longTo]) input.addEventListener('input', () => { for (const c of $('#gift-wall-long-quick').children) c.classList.remove('on'); });
let lastLong = '';
$('#gift-wall-long-open').addEventListener('click', async () => { try { await api('/api/gift-wall/open', { long: true, file: lastLong }); } catch (error) { toast(error.message, true); } });
$('#gift-wall-long-make').addEventListener('click', async event => {
  const button = event.currentTarget, from = longFrom.value, to = longTo.value;
  if (!from || !to || from > to) return toast('请选好开始和结束日期（开始不能晚于结束）', true);
  button.disabled = true;
  try {
    longStatus.textContent = '正在读取礼物记录…';
    const data = await api(`/api/gift-wall/history?from=${from}&to=${to}${$('#gift-wall-long-demo').checked ? '&demo=1' : ''}`);
    if (!data.records.length) throw new Error('选的这几天还没有礼物记录');
    const files = await makeLongImages(data, (part, total) => { longStatus.textContent = `正在画第 ${part} 张，共 ${total} 张…`; });
    lastLong = files[files.length - 1];
    $('#gift-wall-long-open').hidden = !current?.desktop;
    longStatus.textContent = `好了：${data.total.count} 份礼物、合计 ${data.total.yuan} 元，存成 ${files.length} 张长图${current?.desktop ? '，点右上角「打开文件夹」看' : ''}。`;
    toast(`长截图已保存（${files.length} 张）`);
  } catch (error) { longStatus.textContent = error.message; toast(error.message, true); }
  finally { button.disabled = false; }
});
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
async function makeLongImages(data, progress) {
  const R = GiftRecord, S = 2, PAD = 20, TIME = 52, CARD_W = R.WIDTH, PAGE_W = (PAD + TIME + CARD_W + PAD) * S;
  const MAX_H = 10000, HEAD = 96 * S, DAY = 40 * S, CONT = 36 * S, FOOT = 16 * S;
  const cardH = rec => (R.tierOf(rec.yuan || 0).h + 24) * S;
  // 先排版：每天一个日期条，下面是那天的礼物；超过一页的高度就换下一张
  const rows = []; let lastDay = '';
  for (const rec of data.records) {
    const day = dayText(new Date(rec.time));
    if (day !== lastDay) { lastDay = day; rows.push({ day, info: data.days.find(d => d.day === day) }); }
    rows.push({ rec, h: cardH(rec) });
  }
  const pages = []; let page = [], height = HEAD;
  for (const row of rows) {
    const h = row.rec ? row.h : DAY;
    if (page.length && height + h + FOOT > MAX_H) { pages.push({ rows: page, height }); page = []; height = CONT; }
    page.push(row); height += h;
  }
  pages.push({ rows: page, height });
  const files = [], card = document.createElement('canvas'), showAvatar = current?.settings?.record?.showAvatar !== false;
  for (let i = 0; i < pages.length; i++) {
    progress(i + 1, pages.length);
    const p = pages[i], out = document.createElement('canvas');
    out.width = PAGE_W; out.height = p.height + FOOT;
    const ctx = out.getContext('2d'), bg = ctx.createLinearGradient(0, 0, PAGE_W, out.height);
    bg.addColorStop(0, '#2f2760'); bg.addColorStop(1, '#5a3a8f');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, out.width, out.height);
    ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff';
    let y;
    if (i === 0) {
      ctx.font = `bold ${26 * S}px "Microsoft YaHei",sans-serif`; ctx.fillText('小萝卜礼物记录', PAD * S, 34 * S);
      ctx.font = `${13 * S}px "Microsoft YaHei",sans-serif`; ctx.fillStyle = 'rgba(255,255,255,.8)';
      ctx.fillText(`${data.from === data.to ? data.from : data.from + ' ～ ' + data.to} · 共 ${data.total.count} 份礼物 · 合计 ${data.total.yuan} 元${pages.length > 1 ? ` · 共 ${pages.length} 张` : ''}`, PAD * S, 70 * S);
      y = HEAD;
    } else {
      ctx.font = `${12 * S}px "Microsoft YaHei",sans-serif`; ctx.fillStyle = 'rgba(255,255,255,.7)';
      ctx.fillText(`小萝卜礼物记录（续）第 ${i + 1} 张 / 共 ${pages.length} 张`, PAD * S, CONT / 2);
      y = CONT;
    }
    // 这一张要用的头像和礼物图一起先准备好（同时最多 12 张，别一下子把网卡死）
    const recs = p.rows.filter(r => r.rec), ready = new Map();
    for (let k = 0; k < recs.length; k += 12) await Promise.all(recs.slice(k, k + 12).map(async r => ready.set(r.rec, await R.prepare(R.proxied(r.rec)))));
    for (const row of p.rows) {
      if (!row.rec) {
        const d = new Date(row.day + 'T00:00:00');
        ctx.fillStyle = 'rgba(255,255,255,.14)'; ctx.fillRect(PAD * S, y + 8 * S, PAGE_W - PAD * 2 * S, DAY - 14 * S);
        ctx.fillStyle = '#fff'; ctx.font = `bold ${14 * S}px "Microsoft YaHei",sans-serif`;
        ctx.fillText(`${d.getMonth() + 1}月${d.getDate()}日 周${WEEK[d.getDay()]} · ${row.info?.count || 0} 份 · ${row.info?.yuan || 0} 元`, (PAD + 10) * S, y + DAY / 2 + 1 * S);
        y += DAY; continue;
      }
      const t = new Date(row.rec.time);
      ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.font = `${12 * S}px "Microsoft YaHei",sans-serif`;
      ctx.fillText(`${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`, PAD * S, y + row.h / 2);
      R.drawCard(ready.get(row.rec), card, { showAvatar });
      ctx.drawImage(card, (PAD + TIME) * S, y);
      y += row.h;
    }
    const png = out.toDataURL('image/png');
    out.width = out.height = 0; // 马上放掉这张大画布
    const saved = await api('/api/gift-wall/long-image', { from: data.from, to: data.to, part: i + 1, total: pages.length, png });
    files.push(saved.file);
  }
  card.width = card.height = 0;
  return files;
}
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
    for (const el of fields(recordForm)) if (el !== active) { const v = getPath(state.settings.record, el.name); if (el.type === 'checkbox') el.checked = v; else el.value = v ?? ''; if (el.matches('[data-font]')) window.LuoboFonts?.preview(el); }
    showFrameBy();
    for (const el of fields(fxForm)) if (el !== active) { const [group, key] = el.name.split('.'); const v = state.settings.fx[group][key]; if (el.type === 'checkbox') el.checked = v; else el.value = v; showOutput(el); }
    renderCustom(state.settings.fx.custom || []);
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
