const path = require('node:path');
const { EventEmitter } = require('node:events');
const { readJson, atomicJson } = require('./storage.cjs');

// 每个直播间玩法一个总开关：关着时不接直播间的礼物和弹幕（页面上的手动按钮照常能用）。
// 默认全关，主播想用哪个就在那个页面最上面打开；两个平台共用一套开关。
const FEATURES = [
  { id: 'noodle', name: '弹幕面馆', hint: '礼物下单做面' },
  { id: 'feeding', name: '小萝卜吃吃吃', hint: '礼物和弹幕投喂食物' },
  { id: 'lottery', name: '抽奖工具', hint: '弹幕口令报名、礼物掷骰子' },
  { id: 'number_bomb', name: '数字炸弹', hint: '弹幕报名和猜数字' },
  { id: 'draw_guess', name: '你画我猜', hint: '弹幕报名和猜词，观众用手机画' },
  { id: 'roulette', name: '西部轮盘', hint: '弹幕排队、轮流开枪' },
  { id: 'dice', name: '摇骰子', hint: '弹幕比点数、猜大小' },
  { id: 'fuweng', name: '像素大富翁', hint: '弹幕摇骰子走地图，买地或踩奖惩格' },
  { id: 'blackjack', name: '21点', hint: '弹幕入座、要牌停牌和庄家比' },
  { id: 'mower', name: '萝卜割草', hint: '礼物召唤头像BOSS、弹幕派小怪' },
  { id: 'battle', name: '泽小酱闯关', hint: '弹幕加入阵营、礼物召唤兵种和放技能' },
  { id: 'song_request', name: '点歌台', hint: '弹幕点歌排队' },
  { id: 'overtime', name: '加班机', hint: '礼物加减时间、播礼物素材' },
  { id: 'danmaku', name: '弹幕姬', hint: '弹幕、礼物和气泡口令' },
  { id: 'gift_wall', name: '礼物墙', hint: '礼物记录卡片（自动存图）和礼物特效' },
];
const IDS = FEATURES.map(f => f.id);

class FeatureSwitches extends EventEmitter {
  // allows(id)：授权检查（lib/license.cjs），收费功能没授权时当成关着，也打不开。
  constructor(dataDir, { defaultOn = false, allows = () => true } = {}) {
    super();
    this.allows = allows;
    this.file = path.join(dataDir, 'features.json');
    this.defaultOn = !!defaultOn;
    this.state = Object.fromEntries(IDS.map(id => [id, this.defaultOn]));
  }
  async init() {
    const saved = await readJson(this.file, null);
    const on = saved && typeof saved === 'object' && saved.on && typeof saved.on === 'object' ? saved.on : {};
    for (const id of IDS) if (typeof on[id] === 'boolean') this.state[id] = on[id];
    return this;
  }
  isOn(id) { return this.state[id] === true && this.allows(id); }
  snapshot() { return FEATURES.map(f => { const locked = !this.allows(f.id); return { ...f, enabled: this.state[f.id] === true && !locked, ...(locked ? { locked: true } : {}) }; }); }
  // 授权变了：页面重新画开关，各玩法按新的 isOn 收发直播间消息。
  relicense() { const list = this.snapshot(); this.emit('change', list); return list; }
  async set(id, enabled) {
    if (!IDS.includes(id)) throw new Error('没有这个功能');
    if (typeof enabled !== 'boolean') throw new Error('开关只能是开或关');
    if (enabled && !this.allows(id)) throw Object.assign(new Error(`「${FEATURES.find(f => f.id === id).name}」需要授权，请到 配置 → 授权 里激活`), { code: 'LICENSE' });
    if (this.state[id] === enabled) return this.snapshot();
    const next = { ...this.state, [id]: enabled };
    await atomicJson(this.file, { version: 1, on: next });
    this.state = next;
    const list = this.snapshot();
    this.emit('change', list, id, enabled);
    return list;
  }
}

module.exports = { FeatureSwitches, FEATURES };
