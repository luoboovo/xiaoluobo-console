/* 像素大富翁 · 规则引擎（浏览器、Node 通用）
 *
 * 玩法（各自为战；设了目标金额就先到先赢，没设就一直玩下去）：
 *  - 参加：弹幕参加（发「参与」）或扫码参加（手机上起名、选棋子）；主播点「开始游戏」后才能掷骰
 *  - 编号：按参与的先后 1 号、2 号、3 号……，中途加入的接着往后编；有人走了号码空着，不给别人用
 *  - 开始后按编号一个一个来：轮到几号就等几号摇（发「摇」或者在手机上点），没轮到的摇了不算；最后一号走完回到第一个
 *  - 轮到的人一直没摇：默认一直等，主播可以点「跳过这一位」；设了 skip_seconds 就到时间跳过这一次，下一圈照样轮到他
 *  - 主播点「重开」：所有人回起点、金币和地清零（人留着），回到报名
 *  - 一个走完下一个：镜头聚焦 → 掷骰 → 一格一格走 → 落地结算 → 下一位
 *  - 岔路口：轮到的人发 1 / 2 选路，几秒内不选就随机
 *  - 空地有钱自动买；自己的地再踩到就升级（最高 3 级地标）；别人的地交过路费给地主
 *  - 目标金额 target_coins：有人走完一回合后，谁的总资产（金币 + 地产，和富豪榜同一个数）到了就结束，公布前三名；0 = 不结束
 *  - 交不起：破产，地全部充公，带着起始金币从起点重来
 *  - 特殊格：起点、大冒险（主播自己写的列表随机抽）、机会、银行、传送门、堵车（停一轮）、山顶宝箱
 *
 * 引擎只管规则和节奏，用事件告诉画面要演什么：
 *   'state'(snapshot)  'turn'(player)  'roll'(n)  'hop'({from,to})  'fork'({at,options,ms})
 *   'chosen'({at,to,by})  'result'({kind,...})  'turn-end'(player)  'finish'({target,top})
 */
'use strict';
const PIECES = ['radish', 'cat', 'frog', 'penguin', 'panda', 'shiba', 'bunny', 'bird'];
const COLORS = ['#ff5f8f', '#ffb020', '#5bd14a', '#4a8cff', '#a05cff', '#ff4a3a', '#ff7fd0', '#38b8ff', '#2fc7a3', '#ff8a3d', '#8f7bff', '#d4c02a'];
const DEFAULT_DARES = ['学三声猫叫', '用方言说"我最棒"', '原地转三圈', '给主播比个心', '唱一句儿歌', '做 5 个深蹲', '夸主播一句', '模仿一种小动物走路'];
// 节奏（毫秒），画面按同样的时间演
const T = { focus: 1100, roll: 1300, hop: 330, fork: 7000, result: 1900, dare: 8000, pan: 700, out: 900, demo: 1200 };
const TOLL = [0, 0.3, 0.8, 2.0];          // 过路费 = 地价 × 系数[等级]
const MAX_LEVEL = 3;

// 奖励玩法：每一格都是奖励或惩罚，内容主播自己写，开局随机撒到格子上
const DEFAULT_REWARDS = ['主播给你比个心', '主播为你唱一句', '主播夸你 10 秒', '获得「今日锦鲤」称号', '主播喊你名字 3 遍', '点一首歌', '主播陪你聊 1 分钟', '上主播的感谢名单'];
const DEFAULT_PENALTIES = ['学三声猫叫', '发一句"主播最帅"', '打一段绕口令', '连发 3 个表情包', '用叠词说一句话', '夸一夸前一位玩家', '说一个冷笑话', '给主播点赞 20 下'];
const MODES = ['property', 'reward'];
const JOIN_MODES = ['danmaku', 'scan'];
// 自己点按钮做选择的玩家：扫码入座的玩家（手机）和主播（主播端）；没入座的弹幕玩家由规则替他选
const decides = p => p.via === 'host' || !!p.claim;
const MAX_CARDS = 30;
function defaultConfig() {
  return {
    mode: 'property', join_mode: 'danmaku', join_keyword: '参与',
    roll_keyword: '摇', choose_keywords: [['1', '左'], ['2', '右']],
    start_coins: 2000, start_bonus: 200, max_players: 60, fork_seconds: 7, card_seconds: 8,
    // 大冒险、奖惩卡片默认不倒计时，等主播点「下一位」；打开后停 card_seconds 秒自动下一位
    card_countdown: false,
    // 轮到了几秒没摇就跳过这一次；0 = 一直等他
    skip_seconds: 0,
    // 总资产到多少就赢、这一局结束（大富翁玩法）；0 = 不结束
    target_coins: 0,
    dares: DEFAULT_DARES.slice(),
    rewards: DEFAULT_REWARDS.slice(), penalties: DEFAULT_PENALTIES.slice(), reward_percent: 50,
  };
}
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
function hashCode(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) | 0; return Math.abs(h); }
function playerId(event) { const uid = String(event.uid ?? ''); return uid && uid !== '0' ? 'uid:' + uid : 'name:' + String(event.user || '').trim(); }
const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

class Game {
  constructor(board, { config = {}, random = Math.random, now = () => Date.now(), sleep } = {}) {
    this.board = board;
    this.nodes = board.nodes;
    this.config = { ...defaultConfig(), ...config };
    this.random = random; this.now = now;
    this.sleep = sleep || (ms => new Promise(r => { const timer = setTimeout(r, ms); timer.unref?.(); }));
    this.listeners = {};
    this.state = { phase: 'enrolling', players: [], owners: {}, cells: {}, last: 0, waiting: null, turn: null, log: [], seq: 0, finished: null };
    // last 是刚轮过的号码，下一位就是比它大的第一个号；missed 是连着几个人到时间没摇
    this.waitDone = null; this.armWait = null; this.missed = 0; this.halted = false;
    this.running = false; this.prompt = null; this.dareWait = null; this.pending = null; this.pendingRestart = false;
    this.dealCells();
  }
  get mode() { return this.config.mode; }
  // 读存档：玩家、地产、奖惩格、日志、轮到几号（正在走的那一位不存，重启后算走完了）
  load(saved) {
    const s = this.state, ids = new Set(this.nodes.map(n => n.id));
    if (Array.isArray(saved?.players)) s.players = saved.players.filter(p => plain(p) && typeof p.id === 'string' && ids.has(p.tile)).slice(0, this.config.max_players)
      .map(({ jam_until, away, ...p }) => ({ prev: -1, jam: false, laps: 0, rewards: 0, penalties: 0, face: '', via: 'danmaku', ...p, cards: Array.isArray(p.cards) ? p.cards.filter(plain).slice(0, MAX_CARDS) : [], piece: PIECES.includes(p.piece) ? p.piece : PIECES[0], coins: Number.isFinite(p.coins) ? Math.max(0, Math.round(p.coins)) : this.config.start_coins }));
    const alive = new Set(s.players.map(p => p.id));
    if (plain(saved?.owners)) for (const [t, o] of Object.entries(saved.owners)) if (plain(o) && alive.has(o.owner) && this.nodes[t]?.type === 'land' && Number.isInteger(o.level)) s.owners[t] = { owner: o.owner, level: Math.min(MAX_LEVEL, Math.max(1, o.level)) };
    if (plain(saved?.cells) && Object.keys(saved.cells).length) { s.cells = {}; for (const [t, c] of Object.entries(saved.cells)) if (plain(c) && ids.has(+t) && ['reward', 'penalty'].includes(c.kind) && typeof c.text === 'string') s.cells[t] = { kind: c.kind, text: c.text }; }
    if (Array.isArray(saved?.log)) s.log = saved.log.filter(plain).slice(0, 60);
    if (['enrolling', 'running'].includes(saved?.phase)) s.phase = saved.phase;
    if (saved?.phase === 'finished' && plain(saved.finished) && Array.isArray(saved.finished.top) && saved.finished.top.length) { s.phase = 'finished'; s.finished = { target: Number(saved.finished.target) || 0, top: saved.finished.top.filter(plain).slice(0, 3) }; }
    if (Number.isInteger(saved?.last) && saved.last > 0) s.last = saved.last;
    // 编号：旧存档没有编号，或者编号跟参与的先后对不上（旧版本会把空号给后来的人），就按参与的先后重新编
    if (s.players.some((p, i) => !Number.isInteger(p.seat) || p.seat <= (s.players[i - 1]?.seat || 0))) { s.players.forEach((p, i) => { p.seat = i + 1; }); s.last = 0; }
    return this;
  }
  saveData() { const s = this.state; return { phase: s.phase, players: s.players, owners: s.owners, cells: s.cells, log: s.log, last: s.last, finished: s.finished }; }
  clearPlayers() { const s = this.state; s.players = []; s.owners = {}; s.last = 0; s.log = []; s.phase = 'enrolling'; s.finished = null; this.waitDone?.('stop'); this.finishDare(); this.pushState(); }
  // ---------- 主播：开始 / 重开 ----------
  start() {
    const s = this.state;
    if (s.phase === 'running') throw new Error('游戏已经开始了');
    if (s.phase === 'finished') throw new Error('这一局结束了，先点「再来一局」');
    if (!s.players.length) throw new Error(`还没有人参加：让观众发弹幕「${this.config.join_keyword}」报名`);
    s.phase = 'running'; s.last = 0; this.missed = 0;
    this.log(`游戏开始！${s.players.length} 位玩家`); this.pushState(); this.pump();
  }
  // 重开：人留着，全部回起点、金币和地清零、奖惩次数清零，回到报名。有人正在走就等他走完
  restart() {
    if (this.state.turn) { this.pendingRestart = true; this.finishDare(); this.pushState(); return; }
    this.pendingRestart = false;
    const s = this.state, c = this.config;
    s.owners = {}; s.last = 0; s.phase = 'enrolling'; s.log = []; s.finished = null;
    for (const p of s.players) Object.assign(p, { coins: c.start_coins, tile: this.board.start, prev: -1, jam: false, laps: 0, rewards: 0, penalties: 0, cards: [] });
    this.waitDone?.('stop');
    this.dealCells();
    this.log('重开了：大家回到起点');
    this.pushState();
  }
  // 有人走完一回合后看一眼：总资产到了目标金额就结束。几个人同时到，资产多的排前面
  checkFinish() {
    const s = this.state, target = this.config.target_coins;
    if (!(target > 0) || this.mode !== 'property' || !this.canPlay()) return false;
    const top = this.snapshot().leaderboard;
    if (!top.length || top[0].assets < target) return false;
    s.phase = 'finished'; s.finished = { target, top: top.slice(0, 3) };
    this.log(`${top[0].seat} 号 ${top[0].name} 先到 ${target} 金额，赢了！`);
    this.emit('finish', s.finished);
    return true;
  }
  // 奖励玩法：除了起点，每一格按比例随机发一张奖励或惩罚（列表不够长就循环用）
  dealCells() {
    const c = this.config, cells = {};
    const ids = this.nodes.filter(n => n.type !== 'start').map(n => n.id);
    const nReward = Math.round(ids.length * Math.min(100, Math.max(0, c.reward_percent)) / 100);
    const kinds = ids.map((_, i) => (i < nReward ? 'reward' : 'penalty'));
    for (let i = kinds.length - 1; i > 0; i--) { const j = this.rnd(i + 1); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
    const pools = { reward: c.rewards.filter(Boolean), penalty: c.penalties.filter(Boolean) };
    const bags = { reward: [], penalty: [] };
    const draw = k => { if (!bags[k].length) { bags[k] = pools[k].slice(); for (let i = bags[k].length - 1; i > 0; i--) { const j = this.rnd(i + 1); [bags[k][i], bags[k][j]] = [bags[k][j], bags[k][i]]; } } return bags[k].pop(); };
    ids.forEach((id, i) => {
      let k = kinds[i]; if (!pools[k].length) k = k === 'reward' ? 'penalty' : 'reward';
      if (pools[k].length) cells[id] = { kind: k, text: draw(k) };
    });
    this.state.cells = cells;
  }
  // 切换玩法 / 改设置：换玩法时地产全部清空，奖惩格重新洗
  // 有人正在走时换玩法：等这一位走完再换（pending_mode）；其他设置马上生效
  configure(next) {
    const before = this.config.mode;
    const merged = { ...this.config, ...next };
    if (!MODES.includes(merged.mode)) throw new Error('玩法无效');
    if (this.state.turn && merged.mode !== before) {
      this.pending = merged; this.pushState(); return;
    }
    this.pending = null;
    // 结束画面还开着就换玩法：先收起来，回到报名
    if (merged.mode !== before && this.state.phase === 'finished') this.restart();
    const joinBefore = this.config.join_mode, countBefore = this.config.card_countdown;
    this.config = merged;
    // 卡片正开着时打开倒计时：从现在开始数
    if (merged.card_countdown && !countBefore && this.dareWait) this.countCard();
    // 正在等人摇时改了「几秒跳过」：从现在开始数（或者不数了）
    if ('skip_seconds' in next) { this.missed = 0; this.armWait?.(); }
    // 换回弹幕参加：手机入座都作废（主播端不受影响）；玩家和进度都留着
    if (merged.join_mode !== joinBefore && merged.join_mode === 'danmaku') for (const p of this.state.players) if (p.via !== 'host') delete p.claim;
    if (merged.mode !== before) { this.state.owners = {}; for (const p of this.state.players) { p.coins = merged.start_coins; p.rewards = 0; p.penalties = 0; } }
    if (merged.mode !== before || 'rewards' in next || 'penalties' in next || 'reward_percent' in next) this.dealCells();
    this.pushState();
  }
  reshuffle() { this.dealCells(); this.pushState(); }
  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); return this; }
  emit(ev, data) { for (const fn of this.listeners[ev] || []) fn(data); }
  rnd(n) { return Math.floor(this.random() * n); }

  // ---------- 快照：画面和控制台用 ----------
  assets(p) {
    let land = 0;
    for (const [id, o] of Object.entries(this.state.owners)) if (o.owner === p.id) land += this.nodes[id].price * o.level;
    return p.coins + land;
  }
  snapshot() {
    const s = this.state;
    const players = s.players.map(({ claim, cards, ...p }) => ({ ...p, claimed: !!claim, assets: this.assets(p), lands: Object.values(s.owners).filter(o => o.owner === p.id).length }));
    const reward = this.mode === 'reward';
    const board = players.slice()
      .sort(reward ? (a, b) => b.rewards - a.rewards || a.penalties - b.penalties : (a, b) => b.assets - a.assets)
      .filter(p => !reward || p.rewards + p.penalties > 0)
      .slice(0, 10).map(p => ({ id: p.id, seat: p.seat, name: p.name, face: p.face, piece: p.piece, color: p.color, assets: p.assets, lands: p.lands, rewards: p.rewards, penalties: p.penalties }));
    const now = s.turn || s.waiting, next = s.phase === 'running' ? this.nextPlayer(now ? now.seat : s.last) : null;
    return { mode: this.mode, players, owners: structuredCloneSafe(s.owners), cells: structuredCloneSafe(s.cells),
      // waiting：轮到他、等他摇；turn：他正在走；next：再下一位
      next: next && { id: next.id, name: next.name, seat: next.seat }, waiting: s.waiting && { ...s.waiting }, turn: s.turn && { ...s.turn }, leaderboard: board, log: s.log.slice(0, 30), config: structuredCloneSafe(this.config),
      finished: s.finished && structuredCloneSafe(s.finished), phase: s.phase, pending_mode: this.pending ? this.pending.mode : null, pending_restart: this.pendingRestart,
      card_open: !!this.dareWait, fork_open: this.prompt?.kind === 'fork', prompt: this.promptView() };
  }
  pushState() { this.emit('state', this.snapshot()); }
  log(text) { this.state.log.unshift({ text, time: this.now() }); this.state.log.length = Math.min(this.state.log.length, 60); }

  // ---------- 玩家 ----------
  find(id) { return this.state.players.find(p => p.id === id); }
  // 编号：直播画面上名字前面的数字，也是轮流摇的顺序，扫码时点自己的号码入座；新来的接在最后
  newSeat() { return Math.max(this.state.last, ...this.state.players.map(p => p.seat)) + 1; }
  bySeat(seat) { return this.state.players.find(p => p.seat === seat); }
  join(event, { via = 'danmaku', id = playerId(event), piece, claim } = {}) {
    const s = this.state;
    let p = this.find(id);
    if (p) { if (event.user) p.name = clean(event.user, 20) || p.name; if (event.face) p.face = String(event.face); return p; }
    if (s.players.length >= this.config.max_players) return null;
    if (!PIECES.includes(piece)) {
      const used = new Set(s.players.map(q => q.piece));
      const free = PIECES.filter(k => !used.has(k));
      piece = free.length ? free[this.rnd(free.length)] : PIECES[hashCode(id) % PIECES.length];
    }
    // 颜色：先挑还没人用的
    const usedColors = new Set(s.players.map(q => q.color)), color = COLORS.find(c => !usedColors.has(c)) || COLORS[s.players.length % COLORS.length];
    p = { id, seat: this.newSeat(), name: clean(event.user, 20) || '观众', face: event.face || '', piece, color, via,
      coins: this.config.start_coins, tile: this.board.start, prev: -1, jam: false, laps: 0, rewards: 0, penalties: 0, cards: [], joined: this.now() };
    if (claim) p.claim = claim;
    s.players.push(p);
    this.log(`${p.seat} 号 ${p.name} 加入了游戏`);
    if (s.phase === 'running') this.pump();
    return p;
  }
  kick(id) {
    const s = this.state, at = s.players.findIndex(p => p.id === id);
    if (at < 0) return;
    s.players.splice(at, 1);
    for (const [t, o] of Object.entries(s.owners)) if (o.owner === id) delete s.owners[t];
    if (s.waiting?.id === id) this.waitDone?.('stop');
    if (s.turn?.id === id) this.finishDare();
    this.pushState();
  }

  // ---------- 弹幕 ----------
  // 弹幕参加：整句等于参加口令就加入（报名中、开始后都行）；开始后轮到自己时发带摇骰口令的弹幕掷骰
  receiveChat(event) {
    if (!event || typeof event.text !== 'string') return;
    const text = event.text.trim(), c = this.config, s = this.state, id = playerId(event);
    // 岔路口：只认轮到的人发 1 / 2
    if (this.prompt?.kind === 'fork' && this.prompt.id === id) {
      const t = text.replace(/\s+/g, '');
      const pick = c.choose_keywords.findIndex(words => words.includes(t));
      if (this.answer(id, pick)) return;
    }
    const compact = text.replace(/\s+/g, '').replace(/[!！。.~～?？,，、…]+$/u, '');
    if (compact === c.join_keyword) {
      const before = s.players.length, p = this.join(event);
      if (p && s.players.length > before) this.pushState();
      return;
    }
    if (!text.includes(c.roll_keyword)) return;
    const p = this.find(id);
    if (!p) return;
    if (event.face) p.face = String(event.face);
    this.roll(p);
  }
  // 摇骰子（弹幕「摇」、手机「摇骰子」都走这里）：只有轮到的那一位摇才算
  roll(p) {
    const s = this.state;
    if (!this.canPlay()) return 'not-running';
    if (s.turn?.id === p.id) return 'walking';
    this.pump();
    if (s.waiting?.id === p.id) { this.missed = 0; this.waitDone('ok'); return 'ok'; }
    // 一圈都没人摇时停在这一位不再跳；有别人想玩了就接着往下轮
    if (s.waiting && this.config.skip_seconds > 0 && !s.waiting.ms) { this.missed = 0; this.waitDone('skip'); }
    return 'not-turn';
  }
  // ---------- 轮流 ----------
  // 某个号码的下一位：比它大的第一个号，没有就回到第一个。players 一直是按编号从小到大排的
  nextPlayer(seat) { const list = this.state.players; return list.find(p => p.seat > seat) || list[0] || null; }
  canPlay() { return this.state.phase === 'running' && !this.pending && !this.pendingRestart; }
  // 轮到 p：等他摇、等主播跳过、（设了秒数的话）等超时。试玩观众自己摇
  waitRoll(p) {
    const s = this.state, demo = p.via === 'demo';
    return new Promise(resolve => {
      let done = false, round = 0;
      const finish = why => { if (done) return; done = true; s.waiting = null; this.waitDone = this.armWait = null; this.pushState(); resolve(why); };
      this.waitDone = finish;
      s.turn = null;
      s.waiting = { id: p.id, name: p.name, seat: p.seat, piece: p.piece, phone: !!p.claim && p.via !== 'host', host: p.via === 'host', demo, ms: 0, deadline: 0 };
      this.armWait = () => {
        const mine = ++round, ms = demo || this.missed >= s.players.length ? 0 : this.config.skip_seconds * 1000;
        s.waiting.ms = ms; s.waiting.deadline = ms ? this.now() + ms : 0;
        if (ms) this.sleep(ms).then(() => { if (mine === round) finish('timeout'); });
      };
      this.armWait();
      this.pushState();
      if (demo) this.sleep(T.demo).then(() => finish('ok'));
    });
  }
  skipTurn() { if (!this.waitDone) return false; this.missed = 0; this.waitDone('skip'); return true; }
  // 停下来（切换平台、关控制台）：正在走的走完就停；轮到几号记着，resume 接着来
  halt() { this.halted = true; this.waitDone?.('stop'); this.finishDare(); }
  // 打开控制台、切回平台：接着轮到的那一位（只剩试玩观众就不自己走起来）
  resume() { if (this.canPlay() && this.state.players.some(p => p.via !== 'demo')) this.pump(); }
  // ---------- 轮到的人做选择：岔路口选路、买不买地 ----------
  ask(p, kind, options, fallback) {
    const ms = this.config.fork_seconds * 1000;
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (done) return; done = true; this.prompt = null; this.pushState(); resolve(v); };
      this.prompt = { id: p.id, kind, options, ms, deadline: this.now() + ms, resolve: finish };
      this.pushState();
      this.sleep(ms).then(() => finish({ index: fallback(), by: 'timeout' }));
    });
  }
  answer(id, index) {
    const q = this.prompt;
    if (!q || q.id !== id || !Number.isInteger(index) || index < 0 || index >= q.options.length) return false;
    q.resolve({ index, by: 'player' }); return true;
  }
  promptView() { const q = this.prompt; return q && { id: q.id, kind: q.kind, options: q.options.map(o => o.label), ms: q.ms, deadline: q.deadline }; }
  addCard(p, kind, text) { p.cards = [{ kind, text, time: this.now() }, ...(p.cards || [])].slice(0, MAX_CARDS); }
  // 主播在控制台点「完成」：大冒险 / 奖惩卡片马上收起，下一位接着走
  finishDare() { if (this.dareWait) { this.dareWait(); return true; } return false; }
  cardWait() {
    // 卡片开着 / 收起都推一次状态：控制台的「下一位」按钮跟着出现、消失
  return new Promise(resolve => { let done = false; const finish = () => { if (!done) { done = true; this.dareWait = null; this.pushState(); resolve(); } }; this.dareWait = finish; this.pushState(); this.countCard = () => this.sleep(this.config.card_seconds * 1000).then(() => { if (this.config.card_countdown) finish(); }); if (this.config.card_countdown) this.countCard(); });
  }
  cardMs() { return this.config.card_countdown ? this.config.card_seconds * 1000 : 0; }

  // ---------- 回合循环 ----------
  async pump() {
    this.halted = false;
    if (this.running || !this.canPlay()) return;
    this.running = true;
    const s = this.state;
    try {
      while (this.canPlay() && !this.halted) {
        const p = this.nextPlayer(s.last);
        if (!p) break;
        if (p.jam) {
          p.jam = false; s.last = p.seat;
          this.log(`${p.name} 堵车，这一轮停一次`);
          this.emit('result', { kind: 'jam-wait', id: p.id, name: p.name, seat: p.seat });
          this.pushState();
          await this.sleep(T.result);
          continue;
        }
        const why = await this.waitRoll(p);
        // 停下、重开、这一位被踢：不算轮过
        if (why === 'stop') continue;
        s.last = p.seat;
        if (why === 'timeout') { this.missed++; this.log(`${p.name} 没摇，跳过这一次`); }
        if (why !== 'ok') continue;
        try { await this.playTurn(p); }
        catch (error) { this.emit('error-message', error.message); this.emit('turn-end', { player: { ...p }, more: false }); }
        if (this.checkFinish()) break;
      }
    } finally {
      this.running = false;
      this.state.turn = null;
      this.emit('idle');
      if (this.pending) { const next = this.pending; this.pending = null; this.configure(next); }
      if (this.pendingRestart) this.restart();
      else this.pushState();
      // 换完玩法接着轮
      if (this.canPlay() && !this.halted && s.players.length) this.pump();
    }
  }
  async playTurn(p) {
    const s = this.state;
    s.turn = { id: p.id, name: p.name, seat: p.seat, piece: p.piece, phase: 'focus', roll: 0 };
    this.pushState();
    this.emit('turn', { player: { ...p }, pan: false });
    await this.sleep(T.focus);

    const roll = 1 + this.rnd(6);
    s.turn.phase = 'roll'; s.turn.roll = roll;
    this.emit('roll', roll);
    await this.sleep(T.roll);

    s.turn.phase = 'walk';
    let left = roll;
    while (left > 0) {
      const node = this.nodes[p.tile];
      let to;
      if (node.fork) {
        const options = node.fork.map(f => ({ to: f.to, label: f.label }));
        s.turn.phase = 'fork';
        this.emit('fork', { at: p.tile, options, ms: this.config.fork_seconds * 1000, keywords: this.config.choose_keywords, phone: decides(p), host: p.via === 'host' });
        const asked = await this.ask(p, 'fork', options, () => this.rnd(options.length));
        const choice = { index: asked.index, by: asked.by === 'timeout' ? 'random' : 'player' };
        to = options[choice.index].to;
        this.emit('chosen', { at: p.tile, to, index: choice.index, by: choice.by });
        s.turn.phase = 'walk';
        await this.sleep(450);
      } else {
        to = node.next[0];
      }
      // 从山顶滑下来：一步到位，不算格数
      const ski = node.type === 'treasure';
      p.prev = p.tile; p.tile = to;
      this.emit('hop', { id: p.id, from: p.prev, to, ski });
      await this.sleep(ski ? T.hop * 3 : T.hop);
      if (ski) continue;
      left--;
      if (this.nodes[to].type === 'start' && left > 0) this.passStart(p);
      if (this.nodes[to].type === 'treasure') left = 0;      // 到山顶就停下开宝箱
    }

    s.turn.phase = 'result';
    if (this.find(p.id)) await this.land(p);
    this.pushState();
    this.emit('turn-end', { player: { ...p }, more: false });
    await this.sleep(T.out);
  }
  passStart(p) {
    p.laps++;
    if (this.mode === 'reward') return;
    p.coins += this.config.start_bonus;
    this.emit('result', { kind: 'start', id: p.id, tile: p.tile, amount: this.config.start_bonus, passing: true, coins: p.coins });
  }

  // ---------- 落地结算 ----------
  async land(p) {
    const s = this.state, node = this.nodes[p.tile], c = this.config;
    const R = data => { this.emit('result', { id: p.id, name: p.name, tile: p.tile, ...data, coins: p.coins }); };
    if (this.mode === 'reward') {
      const cell = s.cells[p.tile];
      if (!cell) { R({ kind: node.type === 'start' ? 'start-free' : 'nothing' }); await this.sleep(T.result); return; }
      if (cell.kind === 'reward') p.rewards++; else p.penalties++;
      this.addCard(p, cell.kind, cell.text);
      this.log(`${p.name} 踩到${cell.kind === 'reward' ? '奖励' : '惩罚'}：${cell.text}`);
      R({ kind: cell.kind, text: cell.text, ms: this.cardMs() });
      await this.cardWait();
      this.emit('result', { kind: 'card-done', id: p.id });
      return;
    }
    switch (node.type) {
      case 'land': {
        const own = s.owners[p.tile];
        // 扫码玩家、主播自己选买不买（没选就不买）；弹幕玩家有钱就自动买
        const wants = async kind => {
          if (!decides(p)) return true;
          this.emit('ask', { id: p.id, name: p.name, host: p.via === 'host', kind, tile: p.tile, price: node.price, level: own?.level || 0, ms: c.fork_seconds * 1000 });
          const r = await this.ask(p, kind, [{ label: kind === 'buy' ? `买下（${node.price}）` : `升级（${node.price}）` }, { label: '不要' }], () => 1);
          return r.index === 0;
        };
        if (!own) {
          if (p.coins >= node.price && !(await wants('buy'))) R({ kind: 'skip', amount: node.price });
          else if (p.coins >= node.price) {
            p.coins -= node.price; s.owners[p.tile] = { owner: p.id, level: 1 };
            this.log(`${p.name} 买下了${this.board.districts[node.district].name}的一块地`);
            R({ kind: 'buy', amount: node.price, district: this.board.districts[node.district].name, level: 1 });
          } else R({ kind: 'poor', amount: node.price });
        } else if (own.owner === p.id) {
          if (own.level < MAX_LEVEL && p.coins >= node.price && !(await wants('upgrade'))) R({ kind: 'skip-upgrade', level: own.level });
          else if (own.level < MAX_LEVEL && p.coins >= node.price) {
            p.coins -= node.price; own.level++;
            this.log(`${p.name} 把地升到了 ${own.level} 级`);
            R({ kind: 'upgrade', amount: node.price, level: own.level });
          } else R({ kind: 'home', level: own.level });
        } else {
          const owner = this.find(own.owner);
          const toll = Math.round(node.price * TOLL[own.level]);
          if (p.coins >= toll) {
            p.coins -= toll; if (owner) owner.coins += toll;
            this.log(`${p.name} 给 ${owner?.name || '地主'} 交了 ${toll} 过路费`);
            R({ kind: 'toll', amount: toll, owner: owner?.name || '', ownerId: own.owner, level: own.level });
          } else {
            if (owner) owner.coins += p.coins;
            R({ kind: 'toll', amount: p.coins, owner: owner?.name || '', ownerId: own.owner, level: own.level, short: true });
            await this.sleep(T.result);
            this.bankrupt(p); R({ kind: 'bankrupt' });
          }
        }
        break;
      }
      case 'start': p.coins += c.start_bonus; R({ kind: 'start', amount: c.start_bonus }); break;
      case 'dare': {
        const list = c.dares.filter(Boolean);
        const dare = list.length ? list[this.rnd(list.length)] : '给主播比个心';
        this.log(`${p.name} 抽到大冒险：${dare}`);
        this.addCard(p, 'dare', dare);
        R({ kind: 'dare', dare, ms: this.cardMs() });
        await this.cardWait();
        this.emit('result', { kind: 'card-done', id: p.id });
        return;
      }
      case 'chance': {
        const events = [
          ['捡到钱包', 200], ['中了彩票', 500], ['请大家喝奶茶', -150], ['被罚停车费', -100], ['直播打赏收入', 300], ['手机摔坏了', -200],
        ];
        const [what, amount] = events[this.rnd(events.length)];
        p.coins = Math.max(0, p.coins + amount);
        R({ kind: 'chance', what, amount });
        break;
      }
      case 'bank': {
        const amount = Math.min(500, Math.round(p.coins * 0.1));
        p.coins += amount; R({ kind: 'bank', amount }); break;
      }
      case 'treasure': {
        const amount = 500 + this.rnd(6) * 100;
        p.coins += amount; this.log(`${p.name} 在雪山顶挖到 ${amount} 金币`);
        R({ kind: 'treasure', amount }); break;
      }
      case 'portal': {
        R({ kind: 'portal' });
        await this.sleep(700);
        p.prev = -1; p.tile = node.to;
        this.emit('hop', { id: p.id, from: node.id, to: node.to, teleport: true });
        await this.sleep(900);
        return;
      }
      case 'jam': {
        p.jam = true;
        this.log(`${p.name} 堵车了，下一轮停一次`);
        R({ kind: 'jam' }); break;
      }
      default: R({ kind: 'nothing' });
    }
    await this.sleep(T.result);
  }
  bankrupt(p) {
    const s = this.state;
    for (const [t, o] of Object.entries(s.owners)) if (o.owner === p.id) delete s.owners[t];
    p.coins = this.config.start_coins; p.prev = -1; p.tile = this.board.start;
    this.log(`${p.name} 破产了，从起点重新开始`);
    this.emit('hop', { id: p.id, from: -1, to: p.tile, teleport: true });
  }
}
function structuredCloneSafe(v) { return JSON.parse(JSON.stringify(v)); }
module.exports = { Game, PIECES, COLORS, T, TOLL, MAX_LEVEL, MODES, JOIN_MODES, DEFAULT_DARES, DEFAULT_REWARDS, DEFAULT_PENALTIES, defaultConfig, playerId };
