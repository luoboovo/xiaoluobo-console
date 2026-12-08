// 礼物特效：一块透明画布盖在直播画面上，三种玩法可以单独放、也可以按礼物价值自动挑：
//   fireworks(…) 放烟花：火箭拖着火星升空，到顶炸开。有牡丹、菊花（长尾巴闪闪）、垂柳（金色慢慢往下垂）、
//                光环、爱心、十字分裂（炸开后每颗再炸一次）、礼物雨好几种，颜色会变、尾巴会拖、快灭时会闪
//   pile(…)      堆满屏：小礼物从天上掉下来，一个压一个堆起来，堆满了（或停一会儿）自动哗啦一下清屏
//   rise(…)      上升：礼物从底下慢慢飘上去，左右轻轻摇，像果冻一样一挤一弹，时不时可爱地抽动一下
// 用法：const fx = new GiftEffects(canvas); fx.rules = 设置; fx.play({ icon, iconImg, faceImg, guard, count, yuan, fx:['rise',…] })
// 省电省内存：没东西在动就停下不画；礼物图按一个固定大小缓存（用时缩放），缓存都有上限；
//            电脑忙不过来（掉帧）时自动少放一些火星，烟花太多就排队一发一发放，不会一下子全挤上去。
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

  // 礼物图标先画到小画布上缓存起来，几百个同时动也不卡。每个礼物只缓存一张固定大小的（用的时候缩放），
  // 最多留 80 张，最久没用的先扔。
  const SPRITE = 112, sprites = new Map();
  function cached(key, make) {
    let c = sprites.get(key);
    if (c) { sprites.delete(key); sprites.set(key, c); return c; }
    c = make(); sprites.set(key, c);
    if (sprites.size > 80) sprites.delete(sprites.keys().next().value);
    return c;
  }
  // 画出来的边长是 size × 1.25（四周留一点空，抖动时不切边）
  function sprite(icon, iconImg) {
    return cached('g:' + (iconImg ? iconImg.src : icon || '🎁'), () => {
      const c = document.createElement('canvas'), size = SPRITE, px = Math.ceil(size * 1.25);
      c.width = c.height = px;
      const ctx = c.getContext('2d');
      if (iconImg) ctx.drawImage(iconImg, (px - size) / 2, (px - size) / 2, size, size);
      else { ctx.font = `${size * 0.9}px ${EMOJI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(icon || '🎁', px / 2, px / 2 + size * 0.06); }
      return c;
    });
  }
  // 圆头像（44px）：c.unit = 头像那块原来占的边长（44 + 8），c.cx / c.cy = 头像圆心在小画布里的位置。
  // frame：1 总督 / 2 提督 / 3 舰长框（gift-wall/frames.js），套框时画布更大，头像还在框的圆洞里。
  function roundFace(img, guard, frame = 0) {
    const Frames = global.GiftFrames, framed = frame && Frames && Frames.ready(frame) ? frame : 0;
    return cached('face:' + img.src + ':' + (guard || 0) + ':' + framed, () => {
    const size = 44, r = size / 2, c = document.createElement('canvas');
    const s = framed ? Frames.size(r) : 0, cx = framed ? Frames.HOLE.x * s + 1 : r + 4, cy = framed ? Frames.HOLE.y * s + 1 : r + 4;
    c.width = c.height = framed ? Math.ceil(s) + 2 : size + 8;
    const ctx = c.getContext('2d');
    ctx.beginPath(); ctx.arc(cx, cy, r + 3, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    if (!framed && GUARD_RING[guard]) { ctx.beginPath(); ctx.arc(cx, cy, r + 1.6, 0, Math.PI * 2); ctx.lineWidth = 2.4; ctx.strokeStyle = GUARD_RING[guard]; ctx.stroke(); }
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(img, cx - r, cy - r, size, size); ctx.restore();
    if (framed) Frames.draw(ctx, cx, cy, r, framed);
    c.unit = size + 8; c.cx = cx; c.cy = cy;
    return c;
    });
  }
  // 发光的小圆点（烟花火星的「头」），中间白、外圈带颜色，叠加起来很亮
  const glows = new Map(); // 颜色就那几种，单独放，不占礼物图的名额
  function glow(color) {
    if (glows.has(color)) return glows.get(color);
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const ctx = c.getContext('2d'), g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.22, color); g.addColorStop(0.5, color + '55'); g.addColorStop(1, color + '00');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 32, 32);
    glows.set(color, c); return c;
  }
  // 头像、礼物图：同一张只下载一次，最多记 120 张（一场直播几千个观众头像也不会越攒越多）
  const loaded = new Map();
  function loadImage(src) {
    if (!src) return Promise.resolve(null);
    let p = loaded.get(src);
    if (p) { loaded.delete(src); loaded.set(src, p); return p; }
    p = new Promise(resolve => {
      const img = new Image(), timer = setTimeout(() => resolve(null), 5000);
      img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer';
      img.onload = () => { clearTimeout(timer); resolve(img); }; img.onerror = () => { clearTimeout(timer); loaded.delete(src); resolve(null); };
      img.src = src;
    });
    loaded.set(src, p);
    if (loaded.size > 120) loaded.delete(loaded.keys().next().value);
    return p;
  }

  const DEFAULT_RULES = {
    rise: { on: true, min: 0, amount: 3, speed: 1, sway: 1, jelly: 1, twitch: 1, size: 1, fade: 1 },
    pile: { on: true, min: 10 },
    fireworks: { on: true, min: 100, amount: 1 },
    pileMax: 260, pileIdle: 7
  };
  const MAX_SPARKS = 2400, MAX_ROCKETS = 10, MAX_QUEUE = 240, MAX_FLOATERS = 150;
  const KINDS = ['rise', 'pile', 'fireworks'];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  class GiftEffects {
    constructor(canvas) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      this.rockets = []; this.sparks = []; this.pieces = []; this.floaters = [];
      this.queue = []; this.nextLaunch = 0; this.pending = 0; this.grid = new Map();
      this.pileClearing = false; this.lastPileAdd = 0;
      // quality：1 = 满画质；掉帧时慢慢降到 0.35（火星少一点、尾巴短一点），不卡了再慢慢升回来
      this.quality = 1; this.avg = 16.7; this.base = 16.7; this.running = false;
      this.rules = structuredClone(DEFAULT_RULES);
      this.resize(); addEventListener('resize', () => this.resize());
      // 画布自己大小变了也跟着变（比如控制台里预览框先藏着、后来才显示）
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.resize()).observe(canvas);
    }
    // 有东西要动才开始一帧一帧画；全停了就不画（不占电脑）
    wake() {
      if (this.running) return;
      this.running = true; this.last = performance.now();
      requestAnimationFrame(t => this.frame(t));
    }
    later(fn, ms) { const gen = this.gen; this.pending++; setTimeout(() => { this.pending--; if (gen !== this.gen) return; try { fn(); } finally { this.wake(); } }, ms); } // 清屏后，还没掉下来/飘出来的也不要了
    busy() { return this.pending > 0 || this.queue.length > 0 || this.rockets.length > 0 || this.sparks.length > 0 || this.pieces.length > 0 || this.floaters.length > 0; }
    set rules(value) { this._rules = { ...structuredClone(DEFAULT_RULES), ...value, custom: undefined, rise: { ...DEFAULT_RULES.rise, ...value?.rise }, pile: { ...DEFAULT_RULES.pile, ...value?.pile }, fireworks: { ...DEFAULT_RULES.fireworks, ...value?.fireworks } }; }
    get rules() { return this._rules; }
    resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.w = rect.width || innerWidth; this.h = rect.height || innerHeight;
      // 高清屏最多 2 倍，而且总像素不超过 2560×1440 那么多（再大的画布画起来很费劲，看着也没区别）
      let dpr = Math.min(2, devicePixelRatio || 1);
      const budget = 2560 * 1440; if (this.w * this.h * dpr * dpr > budget) dpr = Math.max(Math.min(1, dpr), Math.sqrt(budget / (this.w * this.h)));
      this.dpr = dpr;
      this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
      this.unit = Math.min(this.w, this.h) / 700; // 烟花大小跟着画面大小走
    }
    // 按规则播放：yuan 是礼物总价（元）
    // gift.fx：服务器按「专属规则 / 起送金额」挑好的特效；没有就按这里的起送金额自己挑
    play(gift, rules = this.rules) {
      const yuan = gift.yuan || 0, count = Math.max(1, gift.count || 1);
      const played = Array.isArray(gift.fx) ? KINDS.filter(k => gift.fx.includes(k)) : KINDS.filter(k => rules[k].on && yuan >= rules[k].min);
      if (played.includes('rise')) this.rise(gift, this.riseCount(count));
      if (played.includes('pile')) this.pile(gift, Math.min(Math.max(count * 3, 12), 120));
      if (played.includes('fireworks')) this.fireworks(gift, this.fireworkCount(count, yuan));
      return played;
    }
    // 上升：每份礼物固定飘「每次飘几个」个，送得多再多飘（1 个 → 3，10 个 → 13，66 个 → 21，最多 40）
    riseCount(count = 1) { return clamp(Math.round((this.rules.rise.amount || 3) * (1 + Math.log2(Math.max(1, count)))), 1, 40); }
    // 烟花：送的数量越多、越贵，放得越多（1 个 1314 元 → 9 发，520 个小花花 → 23 发，最多 80 发，排队放）
    fireworkCount(count = 1, yuan = 0) { return clamp(Math.round((2 + 2.2 * Math.log2(Math.max(1, count)) + Math.sqrt(Math.max(0, yuan)) / 5) * (this.rules.fireworks.amount || 1)), 1, 80); }

    // ---------- 放烟花 ----------
    // 一发一发错开着放，有时两发一起；放得多的最后来一波齐射
    // 放烟花不直接放，先排队：同时在天上的最多 10 发，火星太多时等一等，排得多就放快一点
    fireworks(gift = {}, shots = 5) {
      shots = clamp(Math.round(shots), 1, 80);
      const finale = shots >= 7 ? Math.min(6, Math.floor(shots / 4)) : 0, add = item => { if (this.queue.length < MAX_QUEUE) this.queue.push(item); };
      for (let i = 0; i < shots - finale; i++) add({ gift, gap: Math.random() < 0.25 ? 60 : rand(220, 480) });
      for (let i = 0; i < finale; i++) add({ gift, at: (i + 0.5) / finale, gap: i === finale - 1 ? 500 : 70 });
      this.wake();
    }
    stepQueue(now) {
      while (this.queue.length && now >= this.nextLaunch && this.rockets.length < MAX_ROCKETS && this.sparks.length < MAX_SPARKS * 0.8) {
        const item = this.queue.shift();
        this.launch(item.gift, item.at);
        this.nextLaunch = now + item.gap * (this.queue.length > 30 ? 0.55 : 1);
      }
    }
    launch(gift, at) {
      const g = this.h * 0.9;
      const x = at === undefined ? rand(this.w * 0.12, this.w * 0.88) : this.w * (0.12 + at * 0.76);
      const apex = rand(this.h * 0.12, this.h * 0.42), y = this.h + 10;
      const vy = -Math.sqrt(2 * g * (y - apex)) * rand(0.98, 1.04);
      this.wake();
      this.rockets.push({ x, y, vx: (this.w / 2 - x) * rand(0.02, 0.08) + rand(-15, 15), vy, g, gift, color: pick(COLORS), age: 0 });
    }
    spark(p) { if (this.sparks.length < MAX_SPARKS) this.sparks.push(p); }
    burst(r) {
      const u = this.unit, x = r.x, y = r.y, color = r.color;
      const kind = weighted([['peony', 26], ['chrysanthemum', 20], ['willow', 13], ['ring', 12], ['heart', 10], ['crossette', 10], ['gifts', 9]]);
      const size = rand(0.85, 1.25) * u;
      // 火星数量 = 画质 ×「还剩多少名额」，同时炸很多发时每发小一点，总数不会爆
      const room = clamp((MAX_SPARKS - this.sparks.length) / (MAX_SPARKS * 0.6), 0.25, 1), q = this.quality * room;
      // 球面上随机取点再投影到屏幕：边缘密、中间稀，看起来像立体的一团
      const sphere = (n, speed, make) => { n = Math.max(8, Math.round(n * q)); for (let i = 0; i < n; i++) { const z = rand(-1, 1), t = rand(0, Math.PI * 2), k = Math.sqrt(1 - z * z); make(Math.cos(t) * k * speed, Math.sin(t) * k * speed); } };
      const short = this.quality < 0.6 ? 0.5 : 1;
      const base = (vx, vy, extra) => { const p = { x, y, vx, vy, life: 0, max: rand(1.2, 1.7), drag: 0.955, grav: 140 * u, color: color[0], fade: color[1], size: rand(1.4, 2.2) * u, tail: 6, trail: [], ...extra }; p.tail = Math.max(2, Math.round(p.tail * short)); return p; };
      if (kind === 'peony' || kind === 'chrysanthemum') {
        const long = kind === 'chrysanthemum';
        sphere(long ? 110 : 130, 420 * size, (vx, vy) => this.spark(base(vx, vy, long ? { tail: 14, glitter: true, max: rand(1.5, 2) } : { crackle: Math.random() < 0.25 })));
        if (Math.random() < 0.55) { const inner = pick(COLORS); sphere(45, 170 * size, (vx, vy) => this.spark(base(vx, vy, { color: inner[0], fade: inner[1], max: rand(0.9, 1.2), tail: 4 }))); }
      } else if (kind === 'willow') {
        sphere(95, 330 * size, (vx, vy) => this.spark(base(vx, vy, { color: GOLD[0], fade: GOLD[1], drag: 0.968, grav: 70 * u, max: rand(2.6, 3.3), tail: 26, size: rand(1.1, 1.6) * u, glitter: true })));
      } else if (kind === 'ring') {
        const n = Math.max(24, Math.round(64 * q)), tilt = rand(0.3, 1), turn = rand(0, Math.PI), s = 400 * size;
        for (let i = 0; i < n; i++) {
          const a = i / n * Math.PI * 2, ex = Math.cos(a) * s, ey = Math.sin(a) * s * tilt;
          this.spark(base(ex * Math.cos(turn) - ey * Math.sin(turn), ex * Math.sin(turn) + ey * Math.cos(turn), { tail: 8 }));
        }
        const core = pick(COLORS); sphere(30, 120 * size, (vx, vy) => this.spark(base(vx, vy, { color: core[0], fade: core[1], max: 0.9 })));
      } else if (kind === 'heart') {
        const n = Math.max(36, Math.round(90 * q)), s = 26 * size, pink = ['#ff5c8a', '#ffd0dc'];
        for (let i = 0; i < n; i++) {
          const a = i / n * Math.PI * 2, hx = 16 * Math.sin(a) ** 3, hy = -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a));
          this.spark(base(hx * s, hy * s, { color: pink[0], fade: pink[1], grav: 60 * u, tail: 7, max: rand(1.4, 1.7) }));
        }
      } else if (kind === 'crossette') {
        sphere(22, 300 * size, (vx, vy) => this.spark(base(vx, vy, { split: true, max: rand(0.55, 0.7), tail: 10, size: 2.4 * u })));
      } else { // 礼物雨：炸出一圈礼物小图标，打着转慢慢落下，下面垫一小团火花
        const icon = sprite(r.gift.icon, r.gift.iconImg), d = (34 * u + 10) * 1.25;
        for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2 + rand(-0.2, 0.2), s = rand(200, 300) * size; this.spark({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0, max: rand(2, 2.6), drag: 0.94, grav: 90 * u, sprite: icon, d, rot: rand(0, 6), vr: rand(-4, 4) }); }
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
          ctx.globalAlpha = clamp((1 - k) * 1.6, 0, 1); this.place(ctx, s.x, s.y, s.rot, 1, 1);
          ctx.drawImage(s.sprite, -s.d / 2, -s.d / 2, s.d, s.d); this.reset(ctx);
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
          // 一笔画完（以前分两笔画深浅，火星多的时候太费劲）
          ctx.lineCap = 'round'; ctx.strokeStyle = color; ctx.lineWidth = s.size;
          ctx.globalAlpha = alpha * 0.4; ctx.beginPath(); ctx.moveTo(t[0], t[1]); for (let i = 2; i < t.length; i += 2) ctx.lineTo(t[i], t[i + 1]); ctx.stroke();
        }
        ctx.globalAlpha = alpha;
        const d = s.size * 6; ctx.drawImage(glow(color), s.x - d / 2, s.y - d / 2, d, d);
      }
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
      // 灭了的原地挪掉，不每帧新建数组
      const list = this.sparks; let n = 0;
      for (const s of list) if (s.life < s.max) list[n++] = s;
      list.length = n;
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
        const icon = sprite(gift.icon, gift.iconImg), max = Math.round(this.rules.pileMax * (this.quality < 0.6 ? 0.6 : 1));
        for (let i = 0; i < batch; i++) {
          if (this.pieces.length >= max) this.clearPile();
          const size = base * rand(0.8, 1.2);
          this.pieces.push({ x: rand(size, this.w - size), y: -rand(size, size * 4), vx: rand(-40, 40), vy: rand(0, 120), r: size * 0.42, size, d: size * 1.25, rot: rand(0, 6.28), sprite: icon, alpha: 1 });
        }
        made += batch; this.lastPileAdd = performance.now();
        if (made < count) this.later(drop, 70);
      };
      drop(); this.wake();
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
        // 分格子只和附近的比；格子用数字当钥匙、每帧重复用，不产生垃圾
        const cell = 56, grid = this.grid, key = (gx, gy) => gx * 100000 + gy;
        for (const bucket of grid.values()) bucket.length = 0;
        list.forEach((p, i) => { const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell)); let b = grid.get(k); if (!b) grid.set(k, b = []); b.push(i); });
        if (grid.size > 600) grid.clear();
        for (let pass = 0; pass < 3; pass++) {
          for (let i = 0; i < list.length; i++) {
            const a = list[i], gx = Math.floor(a.x / cell), gy = Math.floor(a.y / cell);
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
              const bucket = grid.get(key(gx + dx, gy + dy)); if (!bucket) continue;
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
      let n = 0; for (const p of list) if (p.alpha > 0 && p.y < this.h + 200) list[n++] = p; list.length = n;
      if (!n) { this.pileClearing = false; this.grid.clear(); }
    }

    // ---------- 上升 + 果冻抽动（速度、摇摆、弹跳、抽动、大小都能调） ----------
    rise(gift = {}, count = 3) {
      // 设置里可以关掉头像（rise.avatar）；头像框打开且勾了「特效里也套框」时套上框
      const frame = this.avatarFrame && this.avatarFrame.fx && global.GiftFrames ? global.GiftFrames.level(gift, this.avatarFrame) : 0;
      const face = gift.faceImg && this.rules.rise.avatar !== false ? roundFace(gift.faceImg, gift.guard, frame) : null, icon = sprite(gift.icon, gift.iconImg);
      for (let i = 0; i < count; i++) {
        this.later(() => {
          if (this.floaters.length >= MAX_FLOATERS) return;
          const o = this.rules.rise, size = rand(46, 64) * (gift.yuan >= 50 ? 1.25 : 1) * (o.size || 1);
          this.floaters.push({ x: rand(this.w * 0.08, this.w * 0.92), y: this.h + size, size, d: size * 1.25, speed: rand(55, 85), amp: rand(10, 26), freq: rand(0.6, 1.1), phase: rand(0, 6.28), t: 0, jt: 0, sprite: icon, face, nextTwitch: rand(0.6, 1.6), twitch: -1, fadeJ: rand(0.8, 1.2) });
        }, i * rand(120, 260) / Math.max(0.3, this.rules.rise.speed || 1));
      }
    }
    stepFloaters(dt, ctx) {
      const o = this.rules.rise, speed = o.speed ?? 1, sway = o.sway ?? 1, jelly = o.jelly ?? 1, twitch = o.twitch ?? 1, fade = clamp(o.fade ?? 1, 0, 3);
      // 往上渐渐消失：fade 越大越早开始淡（1 ≈ 飘到四成高开始淡、一成高没了；3 ≈ 刚飘起来就慢慢淡；0 = 不淡，直接飘出屏幕）
      // 每个礼物消失的高度错开一点，淡的同时稍微变小一点，看着像飘远了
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
        const fadeIn = Math.min(1, f.t / 0.4);
        let fadeOut = 1;
        if (fade > 0) {
          const end = this.h * 0.1 * fade * f.fadeJ, start = end + this.h * (0.12 + 0.18 * fade) * f.fadeJ;
          const k = clamp((f.y - end) / (start - end), 0, 1);
          fadeOut = k * k * (3 - 2 * k); // 先慢后快再慢，不会「啪」一下没了
          if (fadeOut <= 0) { f.gone = true; continue; }
          const shrink = 1 - (1 - fadeOut) * 0.18 * Math.min(1, fade); sx *= shrink; sy *= shrink;
        } else fadeOut = Math.min(1, Math.max(0, (f.y + f.size) / (this.h * 0.08)));
        ctx.globalAlpha = fadeIn * fadeOut;
        this.place(ctx, x, f.y - hop, rot, sx, sy);
        const d = f.d;
        ctx.drawImage(f.sprite, -d / 2, -d / 2, d, d);
        if (f.face) { const k = 30 / f.face.unit; ctx.drawImage(f.face, d * 0.1 + 15 - f.face.cx * k, d * 0.06 + 15 - f.face.cy * k, f.face.width * k, f.face.height * k); }
      }
      this.reset(ctx); ctx.globalAlpha = 1;
      const list = this.floaters; let n = 0;
      for (const f of list) if (!f.gone && f.y > -f.size * 1.5) list[n++] = f;
      list.length = n;
    }

    // 平移 + 旋转 + 缩放一次设好（比 save / restore 省）
    place(ctx, x, y, rot, sx, sy) { const k = this.dpr, c = Math.cos(rot), s = Math.sin(rot); ctx.setTransform(k * c * sx, k * s * sx, -k * s * sy, k * c * sy, k * x, k * y); }
    reset(ctx) { ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); }
    frame(now) {
      const ms = now - this.last, dt = Math.min(0.05, ms / 1000); this.last = now;
      this.tune(ms);
      try { this.stepQueue(now); this.draw(dt); } catch (error) { console.error('礼物特效出错', error); }
      // 出错了也接着画；没东西了就停下，清空画布
      if (this.busy()) requestAnimationFrame(t => this.frame(t));
      else { this.running = false; this.reset(this.ctx); this.ctx.clearRect(0, 0, this.w, this.h); }
    }
    // 自动画质：记住这台电脑正常一帧多久（60 帧 ≈ 17 毫秒、OBS 30 帧 ≈ 33 毫秒），明显变慢就少画一点
    tune(ms) {
      if (!(ms > 0)) return;
      ms = Math.min(ms, 100);
      this.base = Math.min(this.base * 1.002, Math.max(6, ms));
      this.avg = this.avg * 0.9 + ms * 0.1;
      if (this.avg > this.base * 1.5) this.quality = Math.max(0.35, this.quality - 0.02);
      else if (this.avg < this.base * 1.15) this.quality = Math.min(1, this.quality + 0.004);
    }
    draw(dt) {
      const ctx = this.ctx;
      this.reset(ctx);
      ctx.clearRect(0, 0, this.w, this.h);
      if (this.floaters.length) this.stepFloaters(dt, ctx);
      if (this.pieces.length) {
        this.stepPile(dt);
        for (const p of this.pieces) {
          ctx.globalAlpha = clamp(p.alpha, 0, 1); this.place(ctx, p.x, p.y, p.rot, 1, 1);
          ctx.drawImage(p.sprite, -p.d / 2, -p.d / 2, p.d, p.d);
        }
        this.reset(ctx); ctx.globalAlpha = 1;
      }
      if (this.rockets.length) this.stepRockets(dt, ctx);
      if (this.sparks.length) this.stepSparks(dt, ctx);
    }
    clear() { this.gen = (this.gen || 0) + 1; this.rockets = []; this.sparks = []; this.pieces = []; this.floaters = []; this.queue = []; this.grid.clear(); }
    // 礼物墙关掉 / 换场景时调用：连缓存的图一起放掉
    static forget() { sprites.clear(); loaded.clear(); }
  }
  GiftEffects.DEFAULT_RULES = DEFAULT_RULES;
  GiftEffects.loadImage = loadImage;
  global.GiftEffects = GiftEffects;
})(window);
