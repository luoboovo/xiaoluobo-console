// 礼物特效：一块透明画布盖在直播画面上，三种玩法可以单独放、也可以按礼物价值自动挑：
//   fireworks(…) 放烟花：火箭拖着火星升空，到顶炸开。有牡丹、菊花（长尾巴闪闪）、垂柳（金色慢慢往下垂）、
//                光环、爱心、十字分裂（炸开后每颗再炸一次）、礼物雨好几种，颜色会变、尾巴会拖、快灭时会闪
//   pile(…)      堆满屏：小礼物从天上掉下来，一个压一个堆起来，堆满了（或停一会儿）自动哗啦一下清屏
//   rise(…)      上升：礼物从底下慢慢飘上去，左右轻轻摇，像果冻一样一挤一弹，时不时可爱地抽动一下
// 用法：const fx = new GiftEffects(canvas); fx.rules = 设置; fx.play({ icon, iconImg, faceImg, guard, count, yuan })
(function (global) {
  'use strict';
  const EMOJI_FONT = '"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';
  // 烟花颜色：[主色, 快灭时变成的颜色]
  const COLORS = [['#ff3b6b', '#ffc2d2'], ['#ffcc33', '#fff3b8'], ['#9d6bff', '#e6dbff'], ['#2fc4ff', '#d4f5ff'], ['#3ee88a', '#dcffe9'], ['#ff7a2e', '#ffe0c7'], ['#ff5ed0', '#ffe0f6'], ['#ffffff', '#ffe9a8']];
  const GOLD = ['#ffd27a', '#ff9d3a'];
  const GUARD_RING = { 3: '#5aa9ff', 2: '#b77cff', 1: '#ffc53d' };
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = list => list[Math.floor(Math.random() * list.length)];
  const weighted = list => { let r = Math.random() * list.reduce((s, x) => s + x[1], 0); for (const x of list) if ((r -= x[1]) < 0) return x[0]; return list[0][0]; };

  // 礼物图标先画到小画布上缓存起来，几百个同时动也不卡。
  const sprites = new Map();
  function remember(key, c) { if (sprites.size > 300) sprites.delete(sprites.keys().next().value); sprites.set(key, c); return c; }
  function sprite(icon, iconImg, size) {
    const key = (iconImg ? iconImg.src : icon) + '@' + size;
    if (sprites.has(key)) return sprites.get(key);
    const c = document.createElement('canvas'), px = Math.ceil(size * 1.25);
    c.width = c.height = px;
    const ctx = c.getContext('2d');
    if (iconImg) ctx.drawImage(iconImg, (px - size) / 2, (px - size) / 2, size, size);
    else { ctx.font = `${size * 0.9}px ${EMOJI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(icon || '🎁', px / 2, px / 2 + size * 0.06); }
    return remember(key, c);
  }
  function roundFace(img, size, guard) {
    const key = 'face:' + img.src + '@' + size + ':' + (guard || 0);
    if (sprites.has(key)) return sprites.get(key);
    const c = document.createElement('canvas'); c.width = c.height = size + 8;
    const ctx = c.getContext('2d'), r = size / 2, m = r + 4;
    ctx.beginPath(); ctx.arc(m, m, r + 3, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    if (GUARD_RING[guard]) { ctx.beginPath(); ctx.arc(m, m, r + 1.6, 0, Math.PI * 2); ctx.lineWidth = 2.4; ctx.strokeStyle = GUARD_RING[guard]; ctx.stroke(); }
    ctx.save(); ctx.beginPath(); ctx.arc(m, m, r, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(img, m - r, m - r, size, size); ctx.restore();
    return remember(key, c);
  }
  // 发光的小圆点（烟花火星的「头」），中间白、外圈带颜色，叠加起来很亮
  function glow(color) {
    const key = 'glow:' + color;
    if (sprites.has(key)) return sprites.get(key);
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const ctx = c.getContext('2d'), g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.22, color); g.addColorStop(0.5, color + '55'); g.addColorStop(1, color + '00');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 32, 32);
    return remember(key, c);
  }
  const loaded = new Map();
  function loadImage(src) {
    if (!src) return Promise.resolve(null);
    if (!loaded.has(src)) loaded.set(src, new Promise(resolve => { const img = new Image(); img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer'; img.onload = () => resolve(img); img.onerror = () => resolve(null); img.src = src; }));
    return loaded.get(src);
  }

  const DEFAULT_RULES = {
    rise: { on: true, min: 0, speed: 1, sway: 1, jelly: 1, twitch: 1, size: 1 },
    pile: { on: true, min: 10 },
    fireworks: { on: true, min: 100, amount: 1 },
    pileMax: 260, pileIdle: 7
  };
  const MAX_SPARKS = 3500;

  class GiftEffects {
    constructor(canvas) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      this.rockets = []; this.sparks = []; this.pieces = []; this.floaters = [];
      this.pileClearing = false; this.lastPileAdd = 0;
      this.rules = structuredClone(DEFAULT_RULES);
      this.resize(); addEventListener('resize', () => this.resize());
      // 画布自己大小变了也跟着变（比如控制台里预览框先藏着、后来才显示）
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.resize()).observe(canvas);
      this.last = performance.now();
      requestAnimationFrame(t => this.frame(t));
    }
    set rules(value) { this._rules = { ...structuredClone(DEFAULT_RULES), ...value, rise: { ...DEFAULT_RULES.rise, ...value?.rise }, pile: { ...DEFAULT_RULES.pile, ...value?.pile }, fireworks: { ...DEFAULT_RULES.fireworks, ...value?.fireworks } }; }
    get rules() { return this._rules; }
    resize() {
      const dpr = Math.min(2, devicePixelRatio || 1), rect = this.canvas.getBoundingClientRect();
      this.w = rect.width || innerWidth; this.h = rect.height || innerHeight; this.dpr = dpr;
      this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
      this.unit = Math.min(this.w, this.h) / 700; // 烟花大小跟着画面大小走
    }
    // 按规则播放：yuan 是礼物总价（元）
    play(gift, rules = this.rules) {
      const yuan = gift.yuan || 0, count = Math.max(1, gift.count || 1), played = [];
      if (rules.rise.on && yuan >= rules.rise.min) { this.rise(gift, Math.min(count, 30)); played.push('rise'); }
      if (rules.pile.on && yuan >= rules.pile.min) { this.pile(gift, Math.min(Math.max(count * 3, 12), 120)); played.push('pile'); }
      if (rules.fireworks.on && yuan >= rules.fireworks.min) { this.fireworks(gift, Math.round(Math.min(3 + yuan / 150, 14) * (rules.fireworks.amount || 1))); played.push('fireworks'); }
      return played;
    }

    // ---------- 放烟花 ----------
    // 一发一发错开着放，有时两发一起；放得多的最后来一波齐射
    fireworks(gift = {}, shots = 5) {
      shots = Math.max(1, Math.min(40, Math.round(shots)));
      let t = 0;
      const finale = shots >= 7 ? Math.min(5, Math.floor(shots / 3)) : 0;
      for (let i = 0; i < shots - finale; i++) {
        setTimeout(() => this.launch(gift), t);
        if (Math.random() < 0.25 && i < shots - finale - 1) { i++; setTimeout(() => this.launch(gift), t + 60); }
        t += rand(220, 520);
      }
      for (let i = 0; i < finale; i++) setTimeout(() => this.launch(gift, (i + 0.5) / finale), t + 300 + i * 70);
    }
    launch(gift, at) {
      const g = this.h * 0.9;
      const x = at === undefined ? rand(this.w * 0.12, this.w * 0.88) : this.w * (0.12 + at * 0.76);
      const apex = rand(this.h * 0.12, this.h * 0.42), y = this.h + 10;
      const vy = -Math.sqrt(2 * g * (y - apex)) * rand(0.98, 1.04);
      this.rockets.push({ x, y, vx: (this.w / 2 - x) * rand(0.02, 0.08) + rand(-15, 15), vy, g, gift, color: pick(COLORS), age: 0 });
    }
    spark(p) { if (this.sparks.length < MAX_SPARKS) this.sparks.push(p); }
    burst(r) {
      const u = this.unit, x = r.x, y = r.y, color = r.color;
      const kind = weighted([['peony', 26], ['chrysanthemum', 20], ['willow', 13], ['ring', 12], ['heart', 10], ['crossette', 10], ['gifts', 9]]);
      const size = rand(0.85, 1.25) * u;
      // 球面上随机取点再投影到屏幕：边缘密、中间稀，看起来像立体的一团
      const sphere = (n, speed, make) => { for (let i = 0; i < n; i++) { const z = rand(-1, 1), t = rand(0, Math.PI * 2), k = Math.sqrt(1 - z * z); make(Math.cos(t) * k * speed, Math.sin(t) * k * speed); } };
      const base = (vx, vy, extra) => ({ x, y, vx, vy, life: 0, max: rand(1.2, 1.7), drag: 0.955, grav: 140 * u, color: color[0], fade: color[1], size: rand(1.4, 2.2) * u, tail: 6, trail: [], ...extra });
      if (kind === 'peony' || kind === 'chrysanthemum') {
        const long = kind === 'chrysanthemum';
        sphere(long ? 110 : 130, 420 * size, (vx, vy) => this.spark(base(vx, vy, long ? { tail: 14, glitter: true, max: rand(1.5, 2) } : { crackle: Math.random() < 0.25 })));
        if (Math.random() < 0.55) { const inner = pick(COLORS); sphere(45, 170 * size, (vx, vy) => this.spark(base(vx, vy, { color: inner[0], fade: inner[1], max: rand(0.9, 1.2), tail: 4 }))); }
      } else if (kind === 'willow') {
        sphere(95, 330 * size, (vx, vy) => this.spark(base(vx, vy, { color: GOLD[0], fade: GOLD[1], drag: 0.968, grav: 70 * u, max: rand(2.6, 3.3), tail: 26, size: rand(1.1, 1.6) * u, glitter: true })));
      } else if (kind === 'ring') {
        const n = 64, tilt = rand(0.3, 1), turn = rand(0, Math.PI), s = 400 * size;
        for (let i = 0; i < n; i++) {
          const a = i / n * Math.PI * 2, ex = Math.cos(a) * s, ey = Math.sin(a) * s * tilt;
          this.spark(base(ex * Math.cos(turn) - ey * Math.sin(turn), ex * Math.sin(turn) + ey * Math.cos(turn), { tail: 8 }));
        }
        const core = pick(COLORS); sphere(30, 120 * size, (vx, vy) => this.spark(base(vx, vy, { color: core[0], fade: core[1], max: 0.9 })));
      } else if (kind === 'heart') {
        const n = 90, s = 26 * size, pink = ['#ff5c8a', '#ffd0dc'];
        for (let i = 0; i < n; i++) {
          const a = i / n * Math.PI * 2, hx = 16 * Math.sin(a) ** 3, hy = -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a));
          this.spark(base(hx * s, hy * s, { color: pink[0], fade: pink[1], grav: 60 * u, tail: 7, max: rand(1.4, 1.7) }));
        }
      } else if (kind === 'crossette') {
        sphere(22, 300 * size, (vx, vy) => this.spark(base(vx, vy, { split: true, max: rand(0.55, 0.7), tail: 10, size: 2.4 * u })));
      } else { // 礼物雨：炸出一圈礼物小图标，打着转慢慢落下，下面垫一小团火花
        const icon = sprite(r.gift.icon, r.gift.iconImg, Math.round(34 * u + 10));
        for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2 + rand(-0.2, 0.2), s = rand(200, 300) * size; this.spark({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0, max: rand(2, 2.6), drag: 0.94, grav: 90 * u, sprite: icon, rot: rand(0, 6), vr: rand(-4, 4) }); }
        sphere(60, 300 * size, (vx, vy) => this.spark(base(vx, vy, { color: GOLD[0], fade: GOLD[1], glitter: true, tail: 8 })));
      }
      this.spark({ x, y, life: 0, max: 0.4, flash: 140 * size, color: color[0] });
    }
    stepSparks(dt, ctx) {
      const born = [];
      ctx.globalCompositeOperation = 'lighter';
      for (const s of this.sparks) {
        s.life += dt;
        const k = Math.min(1, s.life / s.max);
        if (s.flash) { // 炸开那一下照亮一圈
          const rad = s.flash * (0.4 + k), g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, rad);
          g.addColorStop(0, `rgba(255,255,255,${0.55 * (1 - k)})`); g.addColorStop(0.4, s.color + Math.max(0, Math.round(60 * (1 - k))).toString(16).padStart(2, '0')); g.addColorStop(1, s.color + '00');
          ctx.globalAlpha = 1; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(s.x, s.y, rad, 0, Math.PI * 2); ctx.fill();
          continue;
        }
        const drag = Math.pow(s.drag, dt * 60);
        s.vx *= drag; s.vy = s.vy * drag + s.grav * dt;
        s.x += s.vx * dt; s.y += s.vy * dt;
        if (s.sprite) {
          ctx.globalCompositeOperation = 'source-over';
          s.rot += s.vr * dt;
          ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, (1 - k) * 1.6)); ctx.translate(s.x, s.y); ctx.rotate(s.rot);
          const d = s.sprite.width; ctx.drawImage(s.sprite, -d / 2, -d / 2, d, d); ctx.restore();
          ctx.globalCompositeOperation = 'lighter';
          continue;
        }
        // 十字分裂：飞到一半「啪」地分成四颗
        if (s.split && s.life >= s.max) {
          const sp = Math.hypot(s.vx, s.vy) * 0.6 + 120 * this.unit, a0 = rand(0, Math.PI / 2);
          for (let i = 0; i < 4; i++) { const a = a0 + i * Math.PI / 2; born.push({ x: s.x, y: s.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: rand(0.7, 0.9), drag: 0.95, grav: 120 * this.unit, color: s.fade, fade: '#ffffff', size: 1.6 * this.unit, tail: 6, trail: [] }); }
        }
        // 噼啪：快灭的时候爆出几颗小白点
        if (s.crackle && s.life >= s.max) for (let i = 0; i < 3; i++) born.push({ x: s.x, y: s.y, vx: rand(-90, 90), vy: rand(-90, 90), life: 0, max: rand(0.12, 0.22), drag: 0.9, grav: 0, color: '#ffffff', fade: '#ffffff', size: 1.2 * this.unit, tail: 2, trail: [] });
        s.trail.push(s.x, s.y); if (s.trail.length > s.tail * 2) s.trail.splice(0, 2);
        const color = k < 0.6 ? s.color : s.fade;
        let alpha = k < 0.7 ? 1 : Math.max(0, 1 - (k - 0.7) / 0.3);
        if (s.glitter && k > 0.45 && Math.random() < 0.45) alpha *= 0.15; // 闪闪
        if (alpha <= 0) continue;
        // 尾巴：越往后越淡
        const t = s.trail;
        if (t.length >= 4) {
          ctx.lineCap = 'round'; ctx.strokeStyle = color; ctx.lineWidth = s.size;
          const half = Math.floor(t.length / 4) * 2;
          ctx.globalAlpha = alpha * 0.22; ctx.beginPath(); ctx.moveTo(t[0], t[1]); for (let i = 2; i <= half; i += 2) ctx.lineTo(t[i], t[i + 1]); ctx.stroke();
          ctx.globalAlpha = alpha * 0.55; ctx.beginPath(); ctx.moveTo(t[half], t[half + 1]); for (let i = half + 2; i < t.length; i += 2) ctx.lineTo(t[i], t[i + 1]); ctx.stroke();
        }
        ctx.globalAlpha = alpha;
        const d = s.size * 6; ctx.drawImage(glow(color), s.x - d / 2, s.y - d / 2, d, d);
      }
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
      this.sparks = this.sparks.filter(s => s.life < s.max);
      for (const b of born) this.spark(b);
    }
    stepRockets(dt, ctx) {
      ctx.globalCompositeOperation = 'lighter';
      for (const r of this.rockets) {
        r.age += dt; r.vy += r.g * dt; r.x += r.vx * dt + Math.sin(r.age * 30) * 0.4; r.y += r.vy * dt;
        // 升空时一路掉火星
        for (let i = 0; i < 2; i++) this.spark({ x: r.x + rand(-1.5, 1.5), y: r.y + rand(0, 4), vx: rand(-25, 25), vy: rand(20, 80), life: 0, max: rand(0.25, 0.55), drag: 0.92, grav: 160 * this.unit, color: '#ffcf8a', fade: '#ff8a3d', size: rand(1, 1.6) * this.unit, tail: 2, trail: [], glitter: true });
        ctx.globalAlpha = 1; const d = 14 * this.unit + 6; ctx.drawImage(glow(r.color[0]), r.x - d / 2, r.y - d / 2, d, d);
        if (r.vy >= -this.h * 0.06) { r.done = true; this.burst(r); }
      }
      ctx.globalCompositeOperation = 'source-over';
      this.rockets = this.rockets.filter(r => !r.done);
    }

    // ---------- 堆满屏 ----------
    pile(gift = {}, count = 30) {
      this.pileClearing = false;
      const base = Math.max(26, Math.min(44, this.w / 26));
      let made = 0;
      const drop = () => {
        const batch = Math.min(4, count - made);
        for (let i = 0; i < batch; i++) {
          if (this.pieces.length >= this.rules.pileMax) this.clearPile();
          const size = base * rand(0.8, 1.2);
          this.pieces.push({ x: rand(size, this.w - size), y: -rand(size, size * 4), vx: rand(-40, 40), vy: rand(0, 120), r: size * 0.42, size, rot: rand(0, 6.28), sprite: sprite(gift.icon, gift.iconImg, Math.round(size)), alpha: 1 });
        }
        made += batch; this.lastPileAdd = performance.now();
        if (made < count) setTimeout(drop, 70);
      };
      drop();
    }
    clearPile() { // 地板打开，全部掉下去
      this.pileClearing = true;
      for (const p of this.pieces) { p.vy = rand(-200, 0); p.vx += rand(-80, 80); }
    }
    stepPile(dt) {
      const g = 1600, list = this.pieces, floor = this.h;
      for (const p of list) {
        p.vy += g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += (p.vx / Math.max(8, p.r)) * dt;
        if (this.pileClearing) { p.alpha -= dt * 0.6; continue; }
        if (p.y + p.r > floor) { p.y = floor - p.r; p.vy *= -0.18; p.vx *= 0.86; }
        if (p.x < p.r) { p.x = p.r; p.vx = Math.abs(p.vx) * 0.4; }
        if (p.x > this.w - p.r) { p.x = this.w - p.r; p.vx = -Math.abs(p.vx) * 0.4; }
      }
      if (!this.pileClearing) {
        const cell = 56, grid = new Map();
        list.forEach((p, i) => { const k = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell); (grid.get(k) || grid.set(k, []).get(k)).push(i); });
        for (let pass = 0; pass < 3; pass++) {
          for (let i = 0; i < list.length; i++) {
            const a = list[i], gx = Math.floor(a.x / cell), gy = Math.floor(a.y / cell);
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
              const bucket = grid.get((gx + dx) + ',' + (gy + dy)); if (!bucket) continue;
              for (const j of bucket) {
                if (j <= i) continue;
                const b = list[j], ex = b.x - a.x, ey = b.y - a.y, min = a.r + b.r, d2 = ex * ex + ey * ey;
                if (d2 >= min * min || d2 === 0) continue;
                const d = Math.sqrt(d2), push = (min - d) / 2, nx = ex / d, ny = ey / d;
                a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
                const rel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
                if (rel < 0) { const imp = rel * 0.6; a.vx += nx * imp; a.vy += ny * imp; b.vx -= nx * imp; b.vy -= ny * imp; }
                a.vx *= 0.985; b.vx *= 0.985;
              }
            }
          }
        }
        const idle = (performance.now() - this.lastPileAdd) / 1000;
        if (list.length && (idle > this.rules.pileIdle || list.some(p => p.y < this.h * 0.08 && Math.abs(p.vy) < 30))) this.clearPile();
      }
      this.pieces = list.filter(p => p.alpha > 0 && p.y < this.h + 200);
      if (!this.pieces.length) this.pileClearing = false;
    }

    // ---------- 上升 + 果冻抽动（速度、摇摆、弹跳、抽动、大小都能调） ----------
    rise(gift = {}, count = 3) {
      const face = gift.faceImg ? roundFace(gift.faceImg, 22, gift.guard) : null;
      for (let i = 0; i < count; i++) {
        setTimeout(() => {
          const o = this.rules.rise, size = rand(46, 64) * (gift.yuan >= 50 ? 1.25 : 1) * (o.size || 1);
          this.floaters.push({ x: rand(this.w * 0.08, this.w * 0.92), y: this.h + size, size, speed: rand(55, 85), amp: rand(10, 26), freq: rand(0.6, 1.1), phase: rand(0, 6.28), t: 0, jt: 0, sprite: sprite(gift.icon, gift.iconImg, Math.round(size)), face, nextTwitch: rand(0.6, 1.6), twitch: -1 });
        }, i * rand(120, 260) / Math.max(0.3, this.rules.rise.speed || 1));
      }
    }
    stepFloaters(dt, ctx) {
      const o = this.rules.rise, speed = o.speed ?? 1, sway = o.sway ?? 1, jelly = o.jelly ?? 1, twitch = o.twitch ?? 1;
      for (const f of this.floaters) {
        f.t += dt; f.jt += dt * jelly; f.y -= f.speed * speed * dt;
        const x = f.x + Math.sin(f.t * f.freq * Math.PI * 2 * Math.sqrt(speed) + f.phase) * f.amp * sway;
        // 一挤一弹（像果冻）
        const wob = Math.sin(f.jt * 7 + f.phase);
        let sx = 1 + wob * 0.07, sy = 1 - wob * 0.07, rot = Math.sin(f.t * 2 + f.phase) * 0.12 * sway;
        // 时不时抽动一下：快速左右抖 + 往上一蹦（twitch 越大越频繁，0 就不抽）
        let hop = 0;
        if (twitch > 0) {
          f.nextTwitch -= dt * twitch;
          if (f.nextTwitch <= 0 && f.twitch < 0) { f.twitch = 0; f.nextTwitch = rand(1.2, 2.4); }
        }
        if (f.twitch >= 0) {
          f.twitch += dt;
          const k = f.twitch / 0.45, decay = 1 - k;
          rot += Math.sin(f.twitch * 55) * 0.32 * decay;
          sx *= 1 + Math.sin(k * Math.PI) * 0.16; sy *= 1 - Math.sin(k * Math.PI) * 0.12;
          hop = Math.sin(k * Math.PI) * 10;
          if (k >= 1) f.twitch = -1;
        }
        const fadeIn = Math.min(1, f.t / 0.4), fadeOut = Math.min(1, Math.max(0, (f.y + f.size) / (this.h * 0.25)));
        ctx.save();
        ctx.globalAlpha = fadeIn * fadeOut;
        ctx.translate(x, f.y - hop); ctx.rotate(rot); ctx.scale(sx, sy);
        const s = f.sprite, d = s.width;
        ctx.drawImage(s, -d / 2, -d / 2, d, d);
        if (f.face) ctx.drawImage(f.face, d * 0.1, d * 0.06, f.face.width, f.face.height);
        ctx.restore();
      }
      this.floaters = this.floaters.filter(f => f.y > -f.size * 1.5);
    }

    frame(now) {
      // 先排好下一帧：这一帧哪怕出错，动画也不会停
      requestAnimationFrame(t => this.frame(t));
      const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
      try { this.draw(dt); } catch (error) { console.error('礼物特效出错', error); }
    }
    draw(dt) {
      const ctx = this.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.w, this.h);
      this.stepFloaters(dt, ctx);
      if (this.pieces.length) {
        this.stepPile(dt);
        for (const p of this.pieces) {
          ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, p.alpha));
          ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          const d = p.sprite.width; ctx.drawImage(p.sprite, -d / 2, -d / 2, d, d);
          ctx.restore();
        }
      }
      this.stepRockets(dt, ctx);
      this.stepSparks(dt, ctx);
    }
    clear() { this.rockets = []; this.sparks = []; this.pieces = []; this.floaters = []; }
  }
  GiftEffects.DEFAULT_RULES = DEFAULT_RULES;
  GiftEffects.loadImage = loadImage;
  global.GiftEffects = GiftEffects;
})(window);
