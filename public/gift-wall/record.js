// 礼物记录：一条礼物画成一张卡片（头像、昵称、礼物名、礼物图、×数量），礼物越值钱卡片越华丽。
// 送礼人是舰长 / 提督 / 总督时，头像外面多一圈对应颜色的边框（蓝 / 紫 / 金）。
// 卡片整张用 canvas 画，所以屏幕上看到的和「保存的图片」一模一样。
// 打开了头像框（设置 record.frame）时，按身份 / 等级 / 金额给头像套上总督、提督、舰长的框图（gift-wall/frames.js），代替上面那圈边框。
// 昵称、礼物说明、×数量三块字可以各选字体（设置 record.fonts，fonts.js 负责本机没装时下载）。
// 用法：const list = new GiftRecord.List(容器, { max: 10, showAvatar: true }); 同一个 id 再 add 一次就是连刷，更新数量
//       list.add({ id, user, face, guard, gift, icon, iconUrl, count, yuan, action, blind })
(function (global) {
  'use strict';
  // 价值档位（元）：从低到高，礼物总价 ≥ min 就用这一档。
  const TIERS = [
    { key: 'basic', name: '普通', min: 0, from: '#d7e6ff', mid: '#b8cff8', to: '#9bb7f0', edge: 'rgba(255,255,255,.85)', ring: '#ffffff', ink: 'rgba(70,95,160,.75)', count: ['#ffffff', '#9fc0ff'], countInk: '#5b7fd6', h: 56 },
    { key: 'blue', name: '小心意', min: 1, from: '#8fd0ff', mid: '#6aa8fb', to: '#4f7ff0', edge: 'rgba(255,255,255,.9)', ring: '#e2f4ff', ink: 'rgba(30,70,170,.7)', count: ['#ffffff', '#9ee2ff'], countInk: '#2f63d6', h: 56 },
    { key: 'purple', name: '贴心', min: 10, from: '#d6b8ff', mid: '#a983fb', to: '#7d55f0', edge: 'rgba(255,255,255,.9)', ring: '#f3eaff', ink: 'rgba(80,40,170,.7)', count: ['#fff6ff', '#f0c8ff'], countInk: '#7340d8', h: 58, sparkle: 3 },
    { key: 'pink', name: '豪华', min: 50, from: '#ffb6d3', mid: '#ff7aa8', to: '#ff4683', edge: 'rgba(255,255,255,.95)', ring: '#ffe3ee', ink: 'rgba(170,30,80,.7)', count: ['#fffbe6', '#ffd56b'], countInk: '#d6336c', h: 62, sparkle: 5, shine: true },
    { key: 'gold', name: '至尊', min: 200, from: '#fff0a6', mid: '#ffd24d', to: '#ff9f1c', edge: '#fff7d1', ring: '#fff6cf', ink: 'rgba(160,80,0,.75)', count: ['#ffffff', '#fff09a'], countInk: '#e0710b', h: 66, sparkle: 7, shine: true, crown: true },
    { key: 'legend', name: '传说', min: 1000, from: '#ff5f8f', mid: '#ff8a4c', to: '#ffcf3f', edge: 'rainbow', ring: '#fff1b8', ink: 'rgba(150,20,60,.8)', count: ['#ffffff', '#ffe680'], countInk: '#d1253f', h: 72, sparkle: 10, shine: true, crown: true, rainbow: true }
  ];
  // 大航海头像框：B站 guard 1 = 总督，2 = 提督，3 = 舰长
  const GUARDS = {
    3: { ring: ['#a6e3ff', '#3b82f6'] },
    2: { ring: ['#f0d0ff', '#9152f5'] },
    1: { ring: ['#fff3b0', '#f59e0b'] }
  };
  const W = 380, SCALE = 2;
  const EMOJI_FONT = '"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';
  const TEXT_FONT = '"Microsoft YaHei","PingFang SC","Hiragino Sans GB",sans-serif';
  const COUNT_FONT = '"Arial Black","Segoe UI Black",Impact,sans-serif';
  const family = (name, fallback) => name && global.LuoboFonts ? global.LuoboFonts.family(name, fallback) : fallback;
  // 设置 → 画卡片的选项
  const options = settings => ({ showAvatar: settings?.record?.showAvatar !== false, frame: settings?.record?.frame || null, fonts: settings?.record?.fonts || {} });
  // 画之前：框图和要下载的字体先准备好（画布不会自己等）
  const ready = settings => Promise.all([global.GiftFrames ? global.GiftFrames.preload() : null, global.LuoboFonts ? global.LuoboFonts.loadAll(Object.values(settings?.record?.fonts || {})) : null]);
  const tierOf = yuan => { let t = TIERS[0]; for (const x of TIERS) if (yuan >= x.min) t = x; return t; };

  // 图片（头像 / 礼物图）只加载一次；加载不了就当没有，用文字或表情代替。
  // 最多记 150 张，最久没用的先扔：控制台开一整天、几千个观众送礼，内存也不会一直涨。
  const images = new Map();
  function loadImage(src) {
    if (!src) return Promise.resolve(null);
    let p = images.get(src);
    if (p) { images.delete(src); images.set(src, p); return p; }
    p = new Promise(resolve => {
      const img = new Image(); img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer';
      const timer = setTimeout(() => resolve(null), 4000);
      img.onload = () => { clearTimeout(timer); resolve(img); }; img.onerror = () => { clearTimeout(timer); images.delete(src); resolve(null); };
      img.src = src;
    });
    images.set(src, p);
    if (images.size > 150) images.delete(images.keys().next().value);
    return p;
  }

  function cardPath(ctx, w, h) {
    const r = h / 2, slant = 14;
    ctx.beginPath();
    ctx.moveTo(r, 0); ctx.lineTo(w, 0); ctx.lineTo(w - slant, h); ctx.lineTo(r, h);
    ctx.arc(r, r, r, Math.PI / 2, Math.PI * 1.5);
    ctx.closePath();
  }
  function fitText(ctx, text, max) {
    text = String(text);
    if (ctx.measureText(text).width <= max) return text;
    const chars = Array.from(text);
    while (chars.length && ctx.measureText(chars.join('') + '…').width > max) chars.pop();
    return chars.join('') + '…';
  }
  function star(ctx, x, y, r) {
    ctx.beginPath();
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, d = i % 2 ? r * 0.28 : r; ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d); }
    ctx.closePath(); ctx.fill();
  }
  // 固定的「随机」数：同一条记录每次重画星星位置一样，保存的图和屏幕上一致。
  function seeded(seed) { let s = seed >>> 0 || 1; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; }
  const hash = text => Array.from(String(text)).reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7);

  // 大航海头像框：头像外面一圈渐变色边（舰长蓝、提督紫、总督金），外面再描一道细白边，简简单单
  function guardRing(ctx, cx, cy, r, guard) {
    const g = GUARDS[guard]; if (!g) return;
    const ring = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    ring.addColorStop(0, g.ring[0]); ring.addColorStop(1, g.ring[1]);
    ctx.beginPath(); ctx.arc(cx, cy, r + 2.5, 0, Math.PI * 2); ctx.lineWidth = 3.5; ctx.strokeStyle = ring; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, r + 4.8, 0, Math.PI * 2); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.stroke();
  }

  // 画一张卡片。rec: { user, gift, count, yuan, action, blind, guard, faceImg, iconImg, icon(表情) }
  function drawCard(rec, canvas, { showAvatar = true, frame = null, fonts = {} } = {}) {
    const nameFont = family(fonts.name, TEXT_FONT), lineFont = family(fonts.line, TEXT_FONT), countFont = family(fonts.count, COUNT_FONT);
    const framed = showAvatar && global.GiftFrames ? global.GiftFrames.level(rec, frame) : 0;
    const tier = tierOf(rec.yuan || 0), h = tier.h, pad = 12, H = h + pad * 2;
    canvas = canvas || document.createElement('canvas');
    canvas.width = W * SCALE; canvas.height = H * SCALE;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const left = showAvatar ? 10 : 6;
    ctx.translate(left, pad);
    const w = W - left - 4;

    // 底色：斜向渐变 + 上半截高光 + 斜条纹
    ctx.save();
    ctx.shadowColor = 'rgba(40,30,90,.28)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 3;
    cardPath(ctx, w, h);
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, tier.from); bg.addColorStop(0.55, tier.mid); bg.addColorStop(1, tier.to);
    ctx.fillStyle = bg; ctx.fill();
    ctx.restore();
    ctx.save();
    cardPath(ctx, w, h); ctx.clip();
    const gloss = ctx.createLinearGradient(0, 0, 0, h);
    gloss.addColorStop(0, 'rgba(255,255,255,.55)'); gloss.addColorStop(0.45, 'rgba(255,255,255,.12)'); gloss.addColorStop(0.46, 'rgba(255,255,255,0)'); gloss.addColorStop(1, 'rgba(255,255,255,.08)');
    ctx.fillStyle = gloss; ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 0.13; ctx.fillStyle = '#ffffff';
    for (let x = -h; x < w + h; x += 22) { ctx.beginPath(); ctx.moveTo(x, h); ctx.lineTo(x + h, 0); ctx.lineTo(x + h + 8, 0); ctx.lineTo(x + 8, h); ctx.closePath(); ctx.fill(); }
    ctx.globalAlpha = 1;
    if (tier.sparkle) {
      const rnd = seeded(hash(rec.user + rec.gift));
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      for (let i = 0; i < tier.sparkle; i++) star(ctx, h + 40 + rnd() * (w - h - 120), 4 + rnd() * (h - 8), 2 + rnd() * 3.5);
    }
    ctx.restore();
    cardPath(ctx, w, h);
    if (tier.rainbow) {
      const rb = ctx.createLinearGradient(0, 0, w, 0);
      ['#ff4d6d', '#ffa62b', '#ffe14d', '#5ee87a', '#4dc3ff', '#9b6bff', '#ff5ec8'].forEach((c, i, a) => rb.addColorStop(i / (a.length - 1), c));
      ctx.strokeStyle = rb; ctx.lineWidth = 3;
    } else { ctx.strokeStyle = tier.edge; ctx.lineWidth = 1.6; }
    ctx.stroke();

    // 头像（可以在设置里关掉）
    const guard = GUARDS[rec.guard] ? rec.guard : 0;
    let textX = 18;
    if (showAvatar) {
      const r = h / 2 - (guard ? 6 : 5), cx = h / 2, cy = h / 2;
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, r + 3, 0, Math.PI * 2); ctx.fillStyle = tier.ring; ctx.fill();
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
      if (rec.faceImg) ctx.drawImage(rec.faceImg, cx - r, cy - r, r * 2, r * 2);
      else {
        ctx.fillStyle = `hsl(${hash(rec.user) % 360} 75% 72%)`; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
        ctx.fillStyle = '#fff'; ctx.font = `bold ${r}px ${TEXT_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(Array.from(String(rec.user || '观'))[0], cx, cy + 1);
      }
      ctx.restore();
      // 头像框：套上框图就不画原来那圈边和皇冠（会挡住框顶上的徽章）
      const drewFrame = framed && global.GiftFrames.draw(ctx, cx, cy, r, framed);
      if (drewFrame) { textX = Math.max(h + 8, cx + global.GiftFrames.size(r) * 0.5 + 2); }
      else if (guard) guardRing(ctx, cx, cy, r, guard);
      if (tier.crown && !drewFrame) { ctx.font = `${h * 0.36}px ${EMOJI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.save(); ctx.translate(cx - r * 0.7, cy - r * 0.85); ctx.rotate(-0.45); ctx.fillText('👑', 0, 0); ctx.restore(); }
      textX = Math.max(textX, h + 8);
    }

    // 文字：昵称 + 「投喂 礼物名」
    const giftX = w - 112, textMax = giftX - textX - h * 0.5;
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    ctx.font = `bold ${tier.h >= 66 ? 19 : 17}px ${nameFont}`;
    const name = fitText(ctx, rec.user || '观众', textMax);
    ctx.lineWidth = 3.5; ctx.strokeStyle = tier.ink; ctx.strokeText(name, textX, h * 0.47);
    ctx.fillStyle = '#ffffff'; ctx.fillText(name, textX, h * 0.47);
    ctx.font = `bold 12px ${lineFont}`;
    const line = fitText(ctx, rec.blind ? `${rec.blind} 爆出 ${rec.gift}` : `${rec.action || '投喂'} ${rec.gift || '礼物'}`, textMax);
    ctx.lineWidth = 3; ctx.strokeText(line, textX, h * 0.8);
    ctx.fillStyle = 'rgba(255,255,255,.95)'; ctx.fillText(line, textX, h * 0.8);

    // 礼物图：后面一圈光晕，图片稍微放大冒出卡片一点点
    const gx = giftX, gy = h / 2, gs = h * 1.02;
    const glow = ctx.createRadialGradient(gx, gy, 2, gx, gy, gs * 0.62);
    glow.addColorStop(0, 'rgba(255,255,255,.85)'); glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(gx, gy, gs * 0.62, 0, Math.PI * 2); ctx.fill();
    if (rec.iconImg) ctx.drawImage(rec.iconImg, gx - gs / 2, gy - gs / 2, gs, gs);
    else { ctx.font = `${gs * 0.78}px ${EMOJI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(rec.icon || '🎁', gx, gy + 2); }

    // ×数量：斜体粗字、渐变填充、深色描边
    const count = 'x' + (rec.count || 1);
    const size = tier.h >= 66 ? 30 : 26;
    ctx.font = `italic 900 ${size}px ${countFont}`;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const cg = ctx.createLinearGradient(0, gy - size / 2, 0, gy + size / 2);
    cg.addColorStop(0, tier.count[0]); cg.addColorStop(1, tier.count[1]);
    ctx.lineWidth = 6; ctx.strokeStyle = '#ffffff'; ctx.strokeText(count, w - 20, gy + 2);
    ctx.lineWidth = 3; ctx.strokeStyle = tier.countInk; ctx.strokeText(count, w - 20, gy + 2);
    ctx.fillStyle = cg; ctx.fillText(count, w - 20, gy + 2);
    return canvas;
  }

  // 把一组记录拼成一张长图（像礼物流水那样从上到下排）
  function longImage(records, { background = '', ...card } = {}) {
    const cards = records.map(rec => drawCard(rec, undefined, card));
    const height = cards.reduce((sum, c) => sum + c.height, 0) + 8 * SCALE;
    const out = document.createElement('canvas');
    out.width = W * SCALE; out.height = height;
    const ctx = out.getContext('2d');
    if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, out.width, out.height); }
    let y = 4 * SCALE;
    for (const c of cards) { ctx.drawImage(c, 0, y); y += c.height; }
    return out;
  }

  async function prepare(rec) {
    const [faceImg, iconImg] = await Promise.all([loadImage(rec.face), loadImage(rec.iconUrl)]);
    return { ...rec, faceImg, iconImg };
  }

  // 服务器发来的记录：头像和礼物图都改走本机 /api/avatar 代取（B站图床不让直接画到画布上存图）
  const proxied = rec => ({
    ...rec,
    face: rec.face && /^https:\/\//.test(rec.face) ? '/api/avatar?url=' + encodeURIComponent(rec.face) : rec.face || '',
    iconUrl: rec.iconUrl && /^https:\/\//.test(rec.iconUrl) ? '/api/avatar?url=' + encodeURIComponent(rec.iconUrl) : rec.iconUrl || ''
  });

  // 屏幕上的记录列表：新礼物从上面滑进来；同一条记录（同一个 id，服务器把连刷合并成一条）再来就在原卡片上更新数量、弹一下。
  class List {
    constructor(root, { max = 10, showAvatar = true, frame = null, fonts = {} } = {}) {
      Object.assign(this, { root, max, showAvatar, frame, fonts }); this.items = [];
      root.classList.add('gift-record-list');
    }
    // settings：礼物墙设置（record.max / showAvatar / frame / fonts）；字体、框图准备好以后整列重画
    setSettings(settings) {
      const next = options(settings), stamp = JSON.stringify(next);
      this.max = settings?.record?.max || this.max; this.trim();
      if (stamp === this.stamp) return;
      this.stamp = stamp; Object.assign(this, next);
      for (const it of this.items) this.paint(it, false);
      ready(settings).then(() => { if (this.stamp === stamp) for (const it of this.items) this.paint(it, false); });
    }
    setOptions({ max = this.max, showAvatar = this.showAvatar } = {}) {
      const repaint = showAvatar !== this.showAvatar;
      this.max = max; this.showAvatar = showAvatar;
      if (repaint) for (const it of this.items) this.paint(it, false);
      this.trim();
    }
    // quiet：刚打开画面补上最近的记录，不播滑入动画
    async add(input, { quiet = false } = {}) {
      const same = input.id && this.items.find(it => it.rec.id === input.id);
      if (same) {
        Object.assign(same.rec, { count: input.count, yuan: input.yuan, guard: input.guard, fans: input.fans, wealth: input.wealth });
        this.paint(same, !quiet);
        return same.rec;
      }
      const rec = await prepare({ count: 1, yuan: 0, ...input });
      // 图片加载的时候同一条可能又来了一次
      const again = input.id && this.items.find(it => it.rec.id === input.id);
      if (again) { Object.assign(again.rec, { count: input.count, yuan: input.yuan }); this.paint(again, !quiet); return again.rec; }
      const el = document.createElement('div');
      const item = { rec, el };
      el.className = 'gift-record';
      this.items.unshift(item);
      this.root.prepend(el);
      this.paint(item, false);
      if (quiet) el.style.animation = 'none';
      this.trim();
      return rec;
    }
    trim() {
      while (this.items.length > this.max) {
        const old = this.items.pop();
        old.el.classList.add('leaving');
        setTimeout(() => old.el.remove(), 400);
      }
    }
    paint(item, bump) {
      const tier = tierOf(item.rec.yuan);
      const canvas = drawCard(item.rec, item.el.querySelector('canvas') || undefined, { showAvatar: this.showAvatar, frame: this.frame, fonts: this.fonts });
      if (!canvas.parentNode) item.el.appendChild(canvas);
      item.el.className = `gift-record tier-${tier.key}${tier.shine ? ' shine' : ''}`;
      item.el.style.setProperty('--card-h', canvas.style.height);
      if (bump) { item.el.classList.remove('bump'); void item.el.offsetWidth; item.el.classList.add('bump'); }
    }
    records() { return this.items.map(it => it.rec); }
    clear() { for (const it of this.items) it.el.remove(); this.items = []; }
  }

  global.GiftRecord = { TIERS, GUARDS, tierOf, options, ready, drawCard, longImage, prepare, loadImage, proxied, List, WIDTH: W };
})(window);
