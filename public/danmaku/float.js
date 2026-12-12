// 小萝卜弹幕姬 · 飘屏弹幕：整屏透明，每条弹幕是一个彩色描边的小框，在画面上随机飘。
// 设置存在控制台里（弹幕姬页 → 飘屏弹幕），这个画面连上就自动拿到。?preview=1 控制台预览用。
// 四种飘法：pop 随机冒出来慢慢漂、left 从右往左横着飘过、up 从下往上飘、stack 错落叠放；mix 每条随机挑前三种之一。
(function () {
  const { escapeHtml, imageUrl, richText, yuan, avatar, GUARD } = window.DanmakuShared;
  const preview = new URLSearchParams(location.search).has('preview');
  const sky = document.getElementById('sky'), off = document.getElementById('off'), connection = document.getElementById('connection');
  let config = { mode: 'mix', area: 'full', edge: 'rainbow', colors: ['#a35bff', '#ff6ab0', '#ff9a3d', '#27c4e8'], fill: '#12101c', line: 3, round: 11, size: 26, stay: 12, max: 20, glass: 35, family: '', heart: true, charm: '', charm_size: 100, charm_at: 'br', badges: true, gift: true, enter: false, social: false, like: false };
  let enabled = true, locked = false;

  const root = document.documentElement.style;
  const rand = (min, max) => min + Math.random() * (max - min);
  const pick = list => list[Math.floor(Math.random() * list.length)];
  const EDGES = ['rainbow', 'sakura', 'ice', 'gold'];
  const applyFont = () => root.setProperty('--font', (config.family ? (window.LuoboFonts ? LuoboFonts.family(config.family) : `"${config.family}"`) + ', ' : '') + '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif');
  function applySettings(next) {
    config = { ...config, ...next };
    root.setProperty('--font-size', config.size + 'px');
    root.setProperty('--fill', `rgba(${[1, 3, 5].map(i => parseInt(config.fill.slice(i, i + 2), 16)).join(', ')}, ${config.glass / 100})`);
    root.setProperty('--line', config.line + 'px');
    root.setProperty('--round', config.round + 'px');
    root.setProperty('--charm', charmPx() + 'px');   // 用 px：em 会跟着每行字的大小变，小字那行就让不够位置
    sky.dataset.at = config.heart ? config.charm_at : '';
    sky.dataset.charm = config.heart && config.charm ? 'image' : '';
    applyFont();
    for (const item of live) {
      if (config.edge !== 'random') dress(item.box, config.edge);
      item.el.style.removeProperty('--charm');
      item.box.querySelector('.charm')?.remove();
      item.box.insertAdjacentHTML('beforeend', charm());
    }
    while (live.length > config.max) retire(live[0]);
    requestAnimationFrame(layoutStack);
  }
  function applyState(state) {
    if (!state) return;
    if (state.float) applySettings(state.float);
    if (typeof state.float_locked === 'boolean') locked = state.float_locked;
    if (typeof state.enabled === 'boolean') enabled = state.enabled;
    if (locked || !enabled) clear();
    // 直播软件里没授权也要说一声，不然会以为是坏了；只是关着总开关就不打扰直播画面。
    off.hidden = !locked && (enabled || !preview);
    off.textContent = locked ? '🔒 飘屏弹幕需要授权，在控制台「配置 → 授权」里激活后才能用' : '弹幕姬已关闭 · 在控制台打开总开关后才接直播间消息';
  }

  // —— 一条弹幕长什么样 ——
  const HEART = '<span class="charm heart" aria-hidden="true"><svg viewBox="0 0 24 22"><defs><linearGradient id="hg" x1="0" y1="0" x2="1" y2="1"><stop offset="0"/><stop offset="1"/></linearGradient></defs><path fill="url(#hg)" d="M12 21C5 15.6 1 11.8 1 7.2 1 3.8 3.6 1.2 6.8 1.2c2.1 0 4 1.1 5.2 2.9 1.2-1.8 3.1-2.9 5.2-2.9C20.4 1.2 23 3.8 23 7.2 23 11.8 19 15.6 12 21Z"/></svg></span>';
  let hearts = 0;
  const charmPx = () => Math.round(config.size * 1.25 * config.charm_size / 100);
  // 角上的小挂件：主播上传的形象图，没传就是小爱心。每个爱心用自己的渐变编号：同一个编号重复时，前一条消失会把后面的爱心也带没。
  function charm() {
    if (!config.heart) return '';
    if (config.charm) return `<span class="charm" aria-hidden="true"><img src="${escapeHtml(config.charm)}" alt=""></span>`;
    return HEART.replaceAll('hg', `heart-${++hearts}`);
  }
  // 描边颜色：几套现成的写在 float.css；「自己配色」把主播选的几种颜色连成一圈。
  function dress(box, edge) {
    box.dataset.edge = edge;
    const own = edge === 'custom', colors = config.colors;
    const set = (name, value) => own ? box.style.setProperty(name, value) : box.style.removeProperty(name);
    set('--edge', `conic-gradient(from var(--turn, 0deg), ${[...colors, colors[0]].join(', ')})`);
    set('--heart-a', colors[0]); set('--heart-b', colors[1] || colors[0]);
  }
  function tags(event) {
    if (!config.badges) return '';
    const out = [];
    if (event.medalLevel > 0) out.push(`<span class="tag tag-medal">${escapeHtml(event.medalName || '粉丝')} Lv.${Number(event.medalLevel)}</span>`);
    if (event.fansLevel > 0) out.push(`<span class="tag tag-star">${escapeHtml(event.fansClub || '星守护')} Lv.${Number(event.fansLevel)}</span>`);
    if (GUARD[event.guard]) out.push(`<span class="tag tag-g${event.guard}">${GUARD[event.guard]}</span>`);
    if (event.admin) out.push('<span class="tag tag-admin">房管</span>');
    if (event.vip) out.push(`<span class="tag tag-vip">${event.vip === 2 ? '年费会员' : '会员'}</span>`);
    if (Number(event.wealthLevel) > 0) out.push(`<span class="tag tag-wealth">💎 ${Number(event.wealthLevel)}</span>`);
    return out.join('');
  }
  function body(event) {
    if (event.type === 'gift') {
      const count = event.count || 1, name = escapeHtml(event.guardName || event.giftName || '礼物');
      const icon = event.giftId && !event.guardName ? `<img src="/api/gifts/${encodeURIComponent(event.giftId)}/image?platform=${encodeURIComponent(event.platform || 'bilibili')}" alt="">` : '';
      return `<div class="gift">${icon}<div class="said">${event.guardName ? '开通了' : '送出'} <b>${name}${count > 1 ? ` × ${count}` : ''}</b></div></div>`;
    }
    const sticker = imageUrl(event.sticker?.url);
    if (sticker) return `<div class="sticker"><img src="${escapeHtml(sticker)}" alt="${escapeHtml(event.sticker.alt || event.text)}" referrerpolicy="no-referrer"></div>`;
    const mention = event.mention?.name && !/^\s*[@＠]/.test(event.text) ? `<span class="mention">@${escapeHtml(event.mention.name)}</span> ` : '';
    const price = event.superChat ? `<span class="price">${yuan(Number(event.price) || 0)}</span>` : '';
    return `<div class="said">${price}${mention}${richText(event)}</div>`;
  }
  const SHOW = { chat: () => true, gift: () => config.gift, member: () => config.enter, social: () => config.social, like: () => config.like };
  // 换气泡的口令不飘（飘屏统一用描边框，不用定制气泡）。
  const wanted = event => Boolean(event && SHOW[event.type]?.()) && !event.bubbleCommand;
  function fill(box, event) {
    box.className = `box g${Number(event.guard) || 0}`;
    box.innerHTML = `<div class="who">${avatar(event)}<span class="name">${escapeHtml(event.user || '观众')}</span>${tags(event)}</div>${body(event)}${charm()}`;
    for (const img of box.querySelectorAll('.avatar img, .gift img')) img.addEventListener('error', () => img.remove(), { once: true });
    for (const img of box.querySelectorAll('.emo')) img.addEventListener('error', () => img.replaceWith(img.alt), { once: true });
    const sticker = box.querySelector('.sticker img');
    if (sticker) {
      sticker.addEventListener('load', layoutStack, { once: true });
      sticker.addEventListener('error', () => { const said = document.createElement('div'); said.className = 'said'; said.textContent = sticker.alt; sticker.parentElement.replaceWith(said); layoutStack(); }, { once: true });
    }
  }

  // —— 飘在哪 ——
  // 一块或几块可以飘的地方；「避开中间」时：横着飘走上下两条，其余走左右两边。
  function regions(axis) {
    const W = innerWidth, H = innerHeight;
    const r = (x, y, w, h) => ({ x: x * W, y: y * H, w: w * W, h: h * H });
    switch (config.area) {
      case 'top': return [r(.015, .025, .97, .43)];
      case 'bottom': return [r(.015, .545, .97, .43)];
      case 'left': return [r(.015, .025, .455, .95)];
      case 'right': return [r(.53, .025, .455, .95)];
      case 'sides': return axis === 'x' ? [r(.015, .025, .97, .24), r(.015, .735, .97, .24)] : [r(.015, .025, .3, .95), r(.685, .025, .3, .95)];
      default: return [r(.015, .025, .97, .95)];
    }
  }
  const live = [];   // 画面上还在的弹幕，老的在前
  // 每条弹幕的路线：从 (x0, y0) 匀速走到 (x1, y1)，w × h 是框的大小，born / seconds 是出发时间和走多久。
  function along(path, now) {
    const t = Math.min(1, Math.max(0, (now - path.born) / 1000 / path.seconds));
    return { x: path.x0 + (path.x1 - path.x0) * t, y: path.y0 + (path.y1 - path.y0) * t };
  }
  // 预演整段路线：每隔 0.25 秒看一次，和画面上别的弹幕叠了多少（0 = 全程不撞）。
  function crowd(path) {
    const gap = config.size * .4;
    let sum = 0;
    for (const { path: other } of live) {
      if (!other) continue;
      const end = Math.min(path.born + path.seconds * 1000, other.born + other.seconds * 1000);
      for (let now = path.born; now <= end; now += 250) {
        const a = along(path, now), b = along(other, now);
        const x = Math.min(a.x + path.w, b.x + other.w) - Math.max(a.x, b.x) + gap, y = Math.min(a.y + path.h, b.y + other.h) - Math.max(a.y, b.y) + gap;
        if (x > 0 && y > 0) sum += x * y;
      }
    }
    return sum;
  }
  // 随机试几十条路线，碰到全程不撞的就用，都撞就挑撞得最少的：看着随机，又不会糊成一团。
  function best(make) {
    let choice = null, low = Infinity;
    for (let i = 0; i < 70 && low > 0; i++) { const path = make(i), value = crowd(path); if (value < low) { low = value; choice = path; } }
    return { path: choice, clear: low === 0 };
  }
  // 出现、消失都带一点淡入淡出；时间到了用定时器收走（画面在后台时动画的结束通知不会来）。
  function run(item, frames, seconds, easing) {
    item.el.animate(frames, { duration: seconds * 1000, easing, fill: 'both' });
    item.timer = setTimeout(() => remove(item), seconds * 1000 + 60);
  }
  const MOTIONS = {
    pop(item, size) {
      // 冒出来以后朝随机方向慢慢漂一点，不漂出这块地方。
      const { path, clear } = best(() => {
        const r = pick(item.regions), right = Math.max(0, r.w - size.w), low = Math.max(0, r.h - size.h);
        const x = rand(0, right), y = rand(0, low), inside = (v, max) => Math.max(0, Math.min(max, v));
        return { x0: r.x + x, y0: r.y + y, x1: r.x + inside(x + rand(-2.4, 2.4) * config.size, right), y1: r.y + inside(y + rand(-1.8, 1.8) * config.size, low), ...size, born: performance.now(), seconds: config.stay * rand(.85, 1.15) };
      });
      if (item.canWait && !clear) return false;
      item.path = path;
      const at = (t, scale) => `translate(${path.x0 + (path.x1 - path.x0) * t}px, ${path.y0 + (path.y1 - path.y0) * t}px) scale(${scale})`;
      const inn = Math.min(.2, .4 / path.seconds), out = Math.max(.75, 1 - .7 / path.seconds);
      run(item, [{ opacity: 0, transform: at(0, .7) }, { opacity: 1, transform: at(inn, 1), offset: inn }, { opacity: 1, transform: at(out, 1), offset: out }, { opacity: 0, transform: at(1, .92) }], path.seconds, 'linear');
    },
    left: (item, size) => cross(item, size, 'x'),
    up: (item, size) => cross(item, size, 'y'),
    stack(item) {
      item.el.classList.add('stacked');
      item.side = !lastSide; lastSide = item.side;
      item.shift = rand(0, 1);
      item.fresh = true;
      item.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 350 });
      item.timer = setTimeout(() => retire(item), config.stay * 1000);
    }
  };
  let lastSide = true;
  // 横着飘 / 往上飘：从画面边上进、从对面出去，快慢随机；全都朝一个方向飘时快慢差小一点，免得后面的追上前面的。
  function cross(item, size, axis) {
    const X = axis === 'x', full = X ? innerWidth : innerHeight, length = X ? size.w : size.h;
    const { path, clear } = best(tries => {
      const r = pick(item.regions), a = X ? r.x : r.y, b = a + (X ? r.w : r.h);
      const room = Math.max(0, X ? r.h - size.h : r.w - size.w), row = config.size * 4.1;
      // 随机高度试了一半还没空位（弹幕很密），就按一行一行的位置找，装得下更多。
      const side = (X ? r.y : r.x) + (X && tries > 30 ? Math.floor(rand(0, Math.floor(room / row) + 1)) * row : rand(0, room));
      // 这块地方挨着屏幕边就从屏幕外进出；半边屏时在边界上淡入淡出。
      const from = b > full * .96 ? full + 4 : b - length, to = a < full * .04 ? -length - config.size : a;
      return { ...(X ? { x0: from, x1: to, y0: side, y1: side } : { x0: side, x1: side, y0: from, y1: to }), ...size, born: performance.now(), seconds: config.stay * (config.mode === 'mix' ? rand(.85, 1.2) : rand(.95, 1.08)) };
    });
    if (item.canWait && !clear) return false;
    item.path = path;
    const at = t => `translate(${path.x0 + (path.x1 - path.x0) * t}px, ${path.y0 + (path.y1 - path.y0) * t}px)`;
    const outside = (X ? path.x0 : path.y0) > full;
    run(item, [{ opacity: outside ? 1 : 0, transform: at(0) }, { opacity: 1, transform: at(.05), offset: .05 }, { opacity: 1, transform: at(.94), offset: .94 }, { opacity: 0, transform: at(1) }], path.seconds, 'linear');
  }
  // 错落叠放：最新的在最下面，左右错开一点；顶出这块地方的就收走。
  function layoutStack() {
    const items = live.filter(item => item.mode === 'stack' && !item.leaving);
    if (!items.length) return;
    const gap = config.size * .5, r = regions('y')[0];
    let y = r.y + r.h - gap;
    for (const item of items.reverse()) {
      const w = item.el.offsetWidth, h = item.el.offsetHeight;
      const swing = Math.min(Math.max(0, r.w - w), config.size * 6);
      const x = r.x + swing * (item.side ? .55 + item.shift * .45 : item.shift * .3);
      y -= h;
      if (y < r.y && item !== items[0]) { retire(item); continue; }
      if (item.fresh) { item.fresh = false; item.el.style.transform = `translate(${x}px, ${y + h * .6}px)`; void item.el.offsetWidth; }
      item.el.style.transform = `translate(${x}px, ${y}px)`;
      y -= gap;
    }
  }

  function remove(item) {
    clearTimeout(item.timer); item.el.remove();
    const index = live.indexOf(item); if (index >= 0) live.splice(index, 1);
  }
  function retire(item) {
    if (item.leaving) return;
    item.leaving = true; clearTimeout(item.timer);
    const index = live.indexOf(item); if (index >= 0) live.splice(index, 1);
    item.box.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(.92)' }], { duration: 400, fill: 'forwards' });
    setTimeout(() => item.el.remove(), 420);
  }
  // 弹幕太密、没空位时返回 false（canWait 时），等一会儿再飘。
  function launch(event, canWait) {
    const el = document.createElement('div'), box = document.createElement('div');
    el.className = 'fly'; el.append(box);
    fill(box, event);
    dress(box, config.edge === 'random' ? pick(EDGES) : config.edge);
    box.style.setProperty('--turn', Math.round(rand(0, 360)) + 'deg');   // 每条的彩色从不同角度开始，不会一模一样
    const mode = MOTIONS[config.mode] ? config.mode : pick(['pop', 'left', 'up']);
    const item = { el, box, event, mode, canWait, regions: regions(mode === 'left' ? 'x' : 'y') };
    // 框不能比飘的地方还宽（竖屏、半边屏时）。
    const room = Math.min(...item.regions.map(r => r.w)), size = Math.min(charmPx(), Math.round(room * .4));
    el.style.setProperty('--charm', size + 'px');   // 形象图再大也最多占四成宽，给字留地方
    box.style.maxWidth = `min(19em, ${Math.round(room - (config.heart && config.charm ? size * .3 : 0))}px)`;
    sky.append(el);
    // 按外层量大小：里面已经把伸出框外的挂件算进去了，飘的时候不会被切掉、也不会压到别人。
    if (MOTIONS[mode](item, { w: el.offsetWidth, h: el.offsetHeight }) === false) { el.remove(); return false; }
    live.push(item);
    if (mode === 'stack') layoutStack();
    while (live.length > config.max) retire(live[0]);
    return true;
  }

  // —— 收消息 ——
  const seen = new Set(), queue = [];
  let pump = 0, clears = 0;
  // B站连击会一条条发同一个礼物：还飘着的那条直接加数字，不再另起一条。
  function mergeGift(event) {
    if (event.type !== 'gift' || event.guardName) return false;
    const same = e => e.type === 'gift' && !e.guardName && e.uid === event.uid && e.user === event.user && e.giftName === event.giftName && event.time - e.time <= 5000;
    const add = e => ({ ...e, count: (e.count || 1) + (event.count || 1), time: event.time });
    const waiting = queue.findIndex(same);
    if (waiting >= 0) { queue[waiting] = add(queue[waiting]); return true; }
    const item = live.find(i => !i.leaving && same(i.event));
    if (!item) return false;
    item.event = add(item.event);
    fill(item.box, item.event);
    if (item.path) { item.path.w = item.el.offsetWidth; item.path.h = item.el.offsetHeight; }
    void item.box.offsetWidth; item.box.classList.add('bump');
    return true;
  }
  function add(event) {
    if (locked || !wanted(event)) return;
    if (event.id) { if (seen.has(event.id)) return; seen.add(event.id); if (seen.size > 1000) seen.delete(seen.values().next().value); }
    if (mergeGift(event)) return;
    // 表情包先把图加载好再飘（最多等 2 秒），不然飘出来以后框才变大，会压到别人。
    const sticker = imageUrl(event.sticker?.url);
    if (!sticker) return enqueue(event);
    const img = new Image(), round = clears; img.referrerPolicy = 'no-referrer'; img.src = sticker;
    Promise.race([img.decode().catch(() => {}), new Promise(done => setTimeout(done, 2000))]).then(() => { if (round === clears && enabled) enqueue(event); });
  }
  function enqueue(event) {
    queue.push(event);
    if (queue.length > 40) queue.shift();   // 弹幕刷得太快时丢掉最早还没飘的
    if (!pump) next();
  }
  // 一批弹幕同时到时错开一点再飘，不会一下子全蹦出来。
  function next() {
    const event = queue.shift();
    pump = event ? setTimeout(next, 160) : 0;
    if (!event) return;
    event.since ||= performance.now();
    if (!launch(event, queue.length < 15 && performance.now() - event.since < 3000)) queue.unshift(event);
  }
  function clear() { clears++; queue.length = 0; for (const item of [...live]) remove(item); }

  addEventListener('resize', layoutStack);
  window.LuoboFonts?.ready();
  addEventListener('luobo-fonts', applyFont);
  document.fonts?.addEventListener?.('loadingdone', layoutStack);
  // 控制台预览：没存好的设置草稿先在预览里生效。
  addEventListener('message', message => {
    if (message.origin === location.origin && message.data?.type === 'danmaku-draft') applyState(message.data.state);
  });

  const source = new LuoboEvents('/api/events?danmaku=float');
  source.addEventListener('open', () => { connection.hidden = true; });
  source.addEventListener('danmaku', event => applyState(JSON.parse(event.data)));
  // 飘屏不补旧消息（一下子全飘出来会很乱）；收到空列表说明控制台点了「清空画面」。
  source.addEventListener('danmaku-history', event => { if (!JSON.parse(event.data).length) clear(); });
  source.addEventListener('message', event => { if (enabled) add(JSON.parse(event.data)); });
  source.addEventListener('danmaku-demo', event => { if (enabled) add(JSON.parse(event.data)); });
  source.onerror = () => { if (preview) return; connection.hidden = false; connection.textContent = '连接中断，正在重连…'; };
})();
