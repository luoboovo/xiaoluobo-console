// 字体：控制台和各个直播画面（OBS 浏览器源）共用。
//   LuoboFonts.ready()            读一次控制台扫描到的本机字体列表（/api/fonts）
//   LuoboFonts.family(名字, 后备)  给 CSS / 画布用的 font-family：本机装了就直接用；
//                                没装（比如画面在别的电脑上打开）就从控制台下载这个字体文件来用
//   LuoboFonts.apply(元素, 前缀, {部分:字体}, 后备)  设 CSS 变量 --前缀-部分
//   LuoboFonts.loadAll(名字们)     画布画字前调用：要下载的字体先下好
//   控制台里：<input data-font> 点一下弹出字体列表，每个字体用它自己的样子显示，可以搜索
(function (global) {
  'use strict';
  // 只有控制台（<script src="/fonts.js" data-picker>）才挂字体选择框，直播画面不挂
  const withPicker = !!document.currentScript?.hasAttribute('data-picker');
  let list = [], byName = new Map(), loading = null;
  const faces = new Map(), seen = new Map();
  const quote = name => '"' + String(name).replace(/["\\]/g, '') + '"';
  function index(fonts) {
    list = Array.isArray(fonts) ? fonts : [];
    byName = new Map();
    for (const f of list) for (const key of [f.family, f.name]) if (key && !byName.has(key.toLowerCase())) byName.set(key.toLowerCase(), f);
  }
  function ready(refresh = false) {
    // 读到列表后发一个 luobo-fonts 事件：画面收到后重新套一次字体（没装的字体这时才知道去哪下载）
    if (!loading || refresh) loading = fetch('/api/fonts' + (refresh ? '?refresh=1' : ''), { cache: 'no-store' }).then(r => r.ok ? r.json() : { fonts: [] }).then(d => { index(d.fonts); seen.clear(); dispatchEvent(new Event('luobo-fonts')); return list; }).catch(() => list);
    return loading;
  }
  // 本机装没装：用两种不同的后备字体量同一串字，加上这个字体后宽度变了就说明认得它
  let probe;
  function installed(name) {
    if (seen.has(name)) return seen.get(name);
    probe ||= document.createElement('canvas').getContext('2d');
    const sample = 'mmmmmwwiil 1234 小萝卜字体ABCxyz', ok = ['monospace', 'serif'].some(base => {
      probe.font = `40px ${base}`; const before = probe.measureText(sample).width;
      probe.font = `40px ${quote(name)}, ${base}`; return probe.measureText(sample).width !== before;
    });
    seen.set(name, ok);
    return ok;
  }
  // 没装的字体：用 lbf-编号 这个名字登记一个从控制台下载的字体（真用到时浏览器才去下）
  function remote(name) {
    const font = byName.get(String(name).toLowerCase());
    if (!font || typeof FontFace !== 'function' || !document.fonts) return '';
    const alias = 'lbf-' + font.id;
    if (!faces.has(alias)) { const face = new FontFace(alias, `url(/api/fonts/file/${font.id})`); document.fonts.add(face); faces.set(alias, face); }
    return alias;
  }
  function family(name, fallback = 'sans-serif') {
    if (!name) return fallback;
    const alias = installed(name) ? '' : remote(name);
    return [quote(name), alias && quote(alias), fallback].filter(Boolean).join(', ');
  }
  function apply(el, prefix, map = {}, fallbacks = {}) {
    for (const [key, value] of Object.entries(map || {})) {
      // 同时打上 data-<前缀>-<部分> 标记，样式表里只在选了字体时才换掉原来的字体
      const name = `${prefix}-${key.replace(/_/g, '-')}`;
      if (value) el.style.setProperty('--' + name, family(value, fallbacks[key] || 'sans-serif')); else el.style.removeProperty('--' + name);
      el.toggleAttribute('data-' + name, !!value);
    }
  }
  // 画布不会自己等字体下载：先把要下载的下好（最多等 5 秒）
  async function loadAll(names) {
    await ready();
    const waits = [];
    for (const name of new Set(names.filter(Boolean))) { const alias = installed(name) ? '' : remote(name); if (alias) waits.push(faces.get(alias).load().catch(() => null)); }
    if (waits.length) await Promise.race([Promise.all(waits), new Promise(r => setTimeout(r, 5000))]);
  }

  // —— 控制台里的字体选择框 ——
  let menu = null, target = null, hideTimer = 0;
  function option(font) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'font-option'; b.dataset.family = font ? font.family : '';
    const label = document.createElement('span'); label.textContent = font ? font.name : '默认字体';
    if (font) label.style.fontFamily = `${quote(font.family)}, sans-serif`;
    b.append(label);
    if (font && font.name !== font.family) { const small = document.createElement('small'); small.textContent = font.family; b.append(small); }
    return b;
  }
  function place() {
    if (!menu || !target) return;
    const r = target.getBoundingClientRect(), below = innerHeight - r.bottom, h = Math.min(320, Math.max(below, r.top) - 12);
    Object.assign(menu.style, { left: Math.max(4, Math.min(r.left, innerWidth - 284)) + 'px', width: Math.max(r.width, 280) + 'px', maxHeight: h + 'px', top: (below >= Math.min(320, r.top) ? r.bottom + 4 : r.top - h - 4) + 'px' });
  }
  function fill() {
    if (!menu || !target) return;
    const q = target.value.trim().toLowerCase(), exact = list.some(f => f.family.toLowerCase() === q || f.name.toLowerCase() === q);
    // 已经选中某个字体时显示全部，方便换；正在打字就按字筛
    const shown = (exact || !q ? list : list.filter(f => f.name.toLowerCase().includes(q) || f.family.toLowerCase().includes(q))).slice(0, 400);
    menu.replaceChildren(...(target.required ? [] : [option(null)]), ...shown.map(option));
    if (!shown.length) { const p = document.createElement('p'); p.className = 'font-empty'; p.textContent = list.length ? '没找到，可以直接填字体名字' : '正在读取电脑里的字体…'; menu.append(p); }
    const more = document.createElement('button'); more.type = 'button'; more.className = 'font-rescan'; more.textContent = `↻ 重新扫描电脑字体（现在 ${list.length} 个）`; menu.append(more);
    const current = menu.querySelector(`.font-option[data-family="${CSS.escape(target.value.trim())}"]`); if (current) { current.classList.add('on'); current.scrollIntoView({ block: 'nearest' }); }
    place();
  }
  function open(input) {
    clearTimeout(hideTimer);
    target = input;
    if (!menu) {
      menu = document.createElement('div'); menu.className = 'font-menu'; menu.setAttribute('role', 'listbox');
      menu.addEventListener('mousedown', event => {
        event.preventDefault();
        const rescan = event.target.closest('.font-rescan');
        if (rescan) { rescan.textContent = '正在扫描…'; ready(true).then(fill); return; }
        const pick = event.target.closest('.font-option'); if (!pick || !target) return;
        target.value = pick.dataset.family; preview(target);
        target.dispatchEvent(new Event('input', { bubbles: true })); target.dispatchEvent(new Event('change', { bubbles: true }));
        close();
      });
      document.body.append(menu);
      addEventListener('resize', place); addEventListener('scroll', place, true);
    }
    // 弹窗（<dialog> 打开时外面点不到、还会被盖住）里的字体框：列表放进这个弹窗里
    const host = input.closest('dialog') || document.body; if (menu.parentElement !== host) host.append(menu);
    menu.hidden = false; fill(); ready().then(() => { if (target === input) fill(); });
  }
  function close() { if (menu) menu.hidden = true; target = null; }
  function preview(input) { input.style.fontFamily = input.value.trim() ? `${quote(input.value.trim())}, sans-serif` : ''; }
  if (withPicker) {
    document.addEventListener('focusin', event => { if (event.target.matches?.('input[data-font]')) open(event.target); });
    document.addEventListener('input', event => { if (event.target.matches?.('input[data-font]')) { preview(event.target); if (event.target === target) fill(); } });
    document.addEventListener('focusout', event => { if (event.target === target) hideTimer = setTimeout(close, 150); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && target) close(); });
    // 页面上的字体框填好值时，用它自己的字体显示出来
    new MutationObserver(() => { for (const input of document.querySelectorAll('input[data-font]')) if (input.dataset.fontShown !== input.value) { input.dataset.fontShown = input.value; preview(input); } }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['value'] });
  }
  global.LuoboFonts = { ready, family, apply, loadAll, installed, preview, list: () => list };
})(window);
