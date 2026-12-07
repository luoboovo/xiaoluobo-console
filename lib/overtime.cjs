const path = require('node:path');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { atomicJson, readJson } = require('./storage.cjs');
const { parseMinutes, parseSeconds, RULE_UNITS, operations, normalizePanelStyle, normalizeCombo, floatLayout, floatClear, fontMap, LOOK_FONTS } = require('../public/overtime/shared.js');
// 礼物规则的时间单位：秒 / 分钟 / 小时（老规则没写单位就是分钟）。
const UNIT_SECONDS = { 秒:1n, 分钟:60n, 小时:3600n };
const TIMED = ['add','subtract','random_add','random_subtract','random_both'];
const { safeFace } = require('./avatar.cjs');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { normalizeMedia } = require('./overtime-media.cjs');

// shortcut: 节目时间与累计统计最多1000位，超出时拒绝该次结算；需要更大数字时再提高上限。
const LIMIT = 10n ** 1000n - 1n;
function seconds(value) {
  if (typeof value !== 'string' || !/^\d{1,1000}$/.test(value)) throw new Error('加班记录中的时间无效，原文件已保留');
  return BigInt(value);
}
function normalizeVolume(value) {
  if (!Number.isInteger(value) || value < 0 || value > 100) throw new Error('素材音量须为0到100的整数');
  return value;
}
function normalizePanels(panels = []) {
  if (!Array.isArray(panels) || panels.length > 20) throw new Error('最多创建20个礼物面板');
  const ids = new Set();
  return panels.map(panel => {
    if (!panel || typeof panel !== 'object' || typeof panel.id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(panel.id) || ids.has(panel.id)) throw new Error('礼物面板编号无效或重复');
    const name = String(panel.name ?? '').trim(), template = panel.template ?? 'overtime';
    if (!name || name.length > 40 || ![1,2,3].includes(panel.columns) || !['overtime','custom'].includes(template)) throw new Error('请填写面板名称、列数并选择有效模板');
    ids.add(panel.id);
    const base = {id:panel.id,name,columns:panel.columns,template,style:normalizePanelStyle(panel.style)};
    if (template === 'custom') {
      if (!Array.isArray(panel.entries) || panel.entries.length > 100) throw new Error('每个自定义面板最多配置100个礼物');
      const entries = panel.entries.map(entry => {
        if (!entry || typeof entry !== 'object') throw new Error('自定义礼物条目无效');
        const gift_name = String(entry.gift_name ?? '').trim(), gift_id = Number(entry.gift_id || 0), text = String(entry.text ?? '').trim();
        if (!gift_name || gift_name.length > 100 || !Number.isSafeInteger(gift_id) || gift_id < 0 || gift_id > 999999999 || !text || text.length > 200) throw new Error('请选择礼物，并填写1–200字的作用说明');
        return {gift_name,gift_id,text};
      });
      return {...base,entries};
    }
    if (typeof panel.all_rules !== 'boolean' || !Array.isArray(panel.gift_keys) || panel.gift_keys.length > 100 || panel.gift_keys.some(key => typeof key !== 'string' || !/^(id:\d{1,9}|name:.{1,100})$/u.test(key))) throw new Error('请选择加班机面板的展示礼物');
    return {...base,all_rules:panel.all_rules,gift_keys:[...new Set(panel.gift_keys)]};
  });
}
// 加班机外观：背景颜色、背景不透明度（0 = 完全透明）、文字颜色、下班时显示的文字。
// skin：加班机皮肤。default 用下面的背景/文字颜色和不透明度，其他皮肤自带配色。
// custom：自定义，用默认的颜色设置，再叠上自己上传的图片（images：位置和宽度都按浮窗大小的百分比存）。
const SKINS = ['default','punch','led','sticky','radish','neon','outline','custom'];
const LOOK_IMAGE = /^[a-f0-9]{64}\.(png|jpg|gif|webp)$/;
function normalizeLookImages(images = []) {
  if (!Array.isArray(images) || images.length > 10) throw new Error('自定义图片最多10张');
  return images.map(image => {
    if (!image || typeof image !== 'object' || !LOOK_IMAGE.test(image.asset || '')) throw new Error('自定义图片无效，请重新上传');
    const number = (value,min,max) => { if (!Number.isFinite(value) || value < min || value > max) throw new Error('自定义图片的位置或大小无效'); return Math.round(value * 100) / 100; };
    return { asset:image.asset, x:number(image.x,-100,200), y:number(image.y,-100,200), w:number(image.w,2,300) };
  });
}
const DEFAULT_LOOK = { skin:'default', background:'#526e82', opacity:93, text_color:'#fff8e7', done_text:'下班！' };
function normalizeLook(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('加班机外观设置无效');
  const look = { ...DEFAULT_LOOK, ...input };
  for (const key of ['background','text_color']) if (typeof look[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(look[key])) throw new Error('请选择有效的颜色');
  if (!Number.isInteger(look.opacity) || look.opacity < 0 || look.opacity > 100) throw new Error('背景不透明度须为0到100的整数');
  const done_text = typeof look.done_text === 'string' ? look.done_text.trim() : '';
  if (!done_text || [...done_text].length > 20) throw new Error('下班文字需要1～20个字');
  if (!SKINS.includes(look.skin)) throw new Error('请选择有效的加班机皮肤');
  const images = normalizeLookImages(look.images);
  // clock：自定义皮肤里时钟的位置和大小（占浮窗宽高的百分比）；null = 默认位置。
  let clock = null;
  if (look.clock != null) {
    const box = look.clock, number = (value,min,max) => { if (!Number.isFinite(value) || value < min || value > max) throw new Error('时钟的位置或大小无效'); return Math.round(value * 100) / 100; };
    if (typeof box !== 'object' || Array.isArray(box)) throw new Error('时钟的位置或大小无效');
    clock = { x:number(box.x,-50,150), y:number(box.y,-50,150), w:number(box.w,5,200), h:number(box.h,5,200) };
  }
  // fonts：倒计时数字 / 下班文字 / 送礼特效文字各用什么字体，空 = 皮肤自带的
  return { skin:look.skin, images, clock, background:look.background.toLowerCase(), opacity:look.opacity, text_color:look.text_color.toLowerCase(), done_text, fonts:fontMap(look.fonts, Object.keys(LOOK_FONTS)) };
}
function normalizeConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('加班机配置无效');
  const initial_text = String(input.initial_text ?? input.initial_minutes ?? '60').trim();
  const time_unit = input.time_unit ?? '分钟';
  const initial = parseMinutes(initial_text, time_unit);
  if (!Array.isArray(input.gift_rules) || input.gift_rules.length > 100) throw new Error('最多配置100条礼物规则');
  const ids = new Set(), names = new Set();
  const gift_rules = input.gift_rules.map(rule => {
    if (!rule || typeof rule !== 'object') throw new Error('礼物规则无效');
    const gift_name = String(rule.gift_name ?? '').trim(), gift_id = Number(rule.gift_id || 0);
    const operation = ({ lock:'lock_toggle', '+':'add', '*':'multiply', x:'multiply', '×':'multiply', '/':'divide', '÷':'divide' })[rule.operation] || rule.operation;
    const value = ['clear','lock_toggle','media'].includes(operation) ? 1 : Number(rule.value);
    if (!gift_name || gift_name.length > 100 || !Number.isSafeInteger(gift_id) || gift_id < 0 || gift_id > 999999999 || !Object.hasOwn(operations, operation) || !Number.isSafeInteger(value) || value < (operation === 'random_both' ? -1e12 : ['multiply','divide'].includes(operation) ? 2 : 1) || value > 1e12) throw new Error('礼物名称、ID、操作或数值无效');
    if (gift_id ? ids.has(gift_id) : names.has(gift_name)) throw new Error('同一个礼物只能绑定一条加班规则');
    (gift_id ? ids : names).add(gift_id || gift_name);
    // 随机加/减/加减：每份礼物在「最少～最多」分钟里随机抽一次；随机加减的范围可以是负数（比如 -30～30）。
    const random = operation.startsWith('random_');
    const value_max = random ? Number(rule.value_max ?? value) : undefined;
    if (random && (!Number.isSafeInteger(value_max) || value_max < value || value_max > 1e12)) throw new Error('随机范围无效：最多分钟数要不小于最少分钟数');
    const media = rule.media ? normalizeMedia(rule.media) : undefined;
    if (operation === 'media' && !media) throw new Error('播放素材规则需要选择图片或视频');
    const unit = rule.unit ?? '分钟';
    if (!RULE_UNITS.includes(unit)) throw new Error('时间单位只能是秒、分钟或小时');
    return { gift_name, gift_id, operation, value, ...(random ? {value_max} : {}), ...(TIMED.includes(operation) && unit !== '分钟' ? {unit} : {}), ...(media ? {media} : {}) };
  });
  if (input.clear_lock_default_unlocked !== undefined && typeof input.clear_lock_default_unlocked !== 'boolean') throw new Error('清空锁配置无效');
  // 随机加减怎么算：each 每份礼物单独抽（老规矩，一笔里可能有加有减）；together 先抽这一笔是加还是减，整笔都按这个方向算。
  const random_mode = input.random_mode ?? 'each';
  if (!['each','together'].includes(random_mode)) throw new Error('随机加减的计算方式无效');
  return { initial_text, time_unit, initial_minutes:initial.toString(), clear_lock_default_unlocked:input.clear_lock_default_unlocked !== false, random_mode, media_volume:normalizeVolume(input.media_volume ?? 100), gift_rules, gift_panels:normalizePanels(input.gift_panels), look:normalizeLook(input.look), combo:normalizeCombo(input.combo) };
}

// 每份礼物各抽一次；连送超过1000份时抽1000次再按比例放大，避免大额连送卡住。
function rollMinutes(rule, count, random = Math.random) {
  const span = rule.value_max - rule.value + 1, rolls = Math.min(count, 1000);
  let total = 0n;
  for (let i = 0; i < rolls; i++) total += BigInt(rule.value + Math.floor(random() * span));
  return rolls === count ? total : total * BigInt(count) / BigInt(rolls);
}

// 「先判断加减再一起算」：先在「最少～最多」里抽一次定方向（抽到正数 = 这一笔全加，负数 = 全减，0 = 不变），
// 再让每份礼物在这个方向那一半的范围里各抽一次。比如 -30～30 送 10 个：先抽到加，10 个都在 1～30 里抽，加起来。
function rollTogether(rule, count, random = Math.random) {
  const low = rule.value, high = rule.value_max;
  const pick = low + Math.floor(random() * (high - low + 1));
  if (pick === 0) return 0n;
  const half = pick > 0 ? { value:Math.max(1,low), value_max:high } : { value:low, value_max:Math.min(-1,high) };
  return rollMinutes(half, count, random);
}

class OvertimeMachine extends EventEmitter {
  constructor(dataDir, { seedDir, legacyFiles = [], clock = () => performance.now() } = {}) {
    super(); this.file = path.join(dataDir, 'overtime.json'); this.seedDir = seedDir; this.legacyFiles = legacyFiles; this.clock = clock;
    this.mediaDir = path.join(dataDir,'overtime-media'); this.mediaQueue = []; this.mediaCue = null;
    this.floats = []; this.floatLanes = [];
  }
  async init() {
    let stored = await readJson(this.file, null);
    if (!stored) {
      let legacy;
      for (const file of this.legacyFiles) { legacy = await readJson(file, null); if (legacy) break; }
      const config = normalizeConfig(legacy || await readJson(path.join(this.seedDir || path.join(__dirname, '..', 'data'), 'overtime.json'), null) || await readJson(path.join(__dirname, '..', 'data', 'overtime.json'), null));
      stored = { config, remaining:(BigInt(config.initial_minutes) * 60n).toString(), mode:'idle', clear_locked:!config.clear_lock_default_unlocked, people:[], history:[], seen:[] };
    }
    const config = normalizeConfig(stored.config);
    seconds(stored.remaining);
    if (!['idle','running','paused','finished'].includes(stored.mode) || typeof stored.clear_locked !== 'boolean' || !Array.isArray(stored.people) || !Array.isArray(stored.history) || !Array.isArray(stored.seen)) throw new Error('加班记录无效，原文件已保留');
    for (const person of stored.people) { seconds(person.added); seconds(person.reduced); if (typeof person.key !== 'string' || typeof person.user !== 'string') throw new Error('观众记录无效'); }
    for (const record of stored.history) { seconds(record.added); seconds(record.reduced); }
    this.state = { ...stored, config, people:stored.people.map(person => ({...person,face:safeFace(person.face)})), history:stored.history.map(record => ({...record,face:safeFace(record.face)})), mode:stored.mode === 'running' ? 'paused' : stored.mode };
    this.anchor = this.clock();
    await atomicJson(this.file, this.state, {compact:true});
    return this;
  }
  remaining(state = this.state, anchor = this.anchor) {
    const elapsed = state.mode === 'running' ? BigInt(Math.max(0, Math.floor((this.clock() - anchor) / 1000))) : 0n;
    const value = BigInt(state.remaining) - elapsed;
    return value > 0n ? value : 0n;
  }
  snapshot() {
    const remaining = this.remaining().toString();
    return { ...this.state, seen:undefined, floats:this.floats, media_cue:this.mediaCue ? {...this.mediaCue,volume:this.state.config.media_volume} : null, remaining, mode:this.state.mode === 'running' && remaining === '0' ? 'finished' : this.state.mode, now:Date.now() };
  }
  async checkMedia(media) { await fs.access(path.join(this.mediaDir,media.asset)).catch(() => { throw new Error(`找不到素材“${media.name}”，请重新选择文件`); }); }
  // always：不管加班机开没开都播（直播间机器人的专属进场视频），和礼物素材排同一个队，不会叠在一起。
  playMedia(media, count = 1, preview = false, always = false) {
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('礼物数量无效');
    if (!preview && !always && this.snapshot().mode !== 'running') return;
    // 同素材的连续礼物只累计次数，避免大额连送创建海量播放对象。
    const last = this.mediaQueue.at(-1);
    if (last && last.preview === preview && last.always === always && JSON.stringify(last.media) === JSON.stringify(media)) last.count += BigInt(count);
    else this.mediaQueue.push({media,count:BigInt(count),preview,always});
    this.nextMedia();
  }
  async playEntrance(media) { await this.checkMedia(media); this.playMedia(media, 1, false, true); }
  // 加班机没在跑：礼物触发的素材不再播，预览和进场视频照播。
  dropInactiveMedia() { if (this.snapshot().mode !== 'running' || this.remaining() === 0n) this.mediaQueue = this.mediaQueue.filter(batch => batch.preview || batch.always); }
  nextMedia() {
    if (this.mediaCue || !this.mediaQueue.length) return;
    this.dropInactiveMedia();
    if (!this.mediaQueue.length) return;
    const batch = this.mediaQueue[0], media = batch.media, started_at = Date.now();
    if (--batch.count === 0n) this.mediaQueue.shift();
    this.mediaCue = {...media,preview:batch.preview,always:batch.always,volume:this.state.config.media_volume,id:randomUUID(),started_at,ends_at:started_at+Math.ceil(media.duration*1000)};
    this.emit('media',this.mediaCue);
    this.mediaTimer = setTimeout(() => { this.mediaCue = null; this.emit('media',null); this.nextMedia(); },Math.ceil(media.duration*1000));
    this.mediaTimer.unref();
  }
  stopMedia() { clearTimeout(this.mediaTimer); this.mediaCue = null; this.mediaQueue = []; this.emit('media',null); }
  stopInactiveMedia() {
    if (this.state.mode === 'running' && this.remaining() > 0n) return;
    this.dropInactiveMedia();
    if (this.mediaCue && !this.mediaCue.preview && !this.mediaCue.always) { clearTimeout(this.mediaTimer); this.mediaCue = null; this.emit('media',null); this.nextMedia(); }
  }
  close() { this.stopMedia(); }
  // 合体模式的飘字：哪条道、几点出发都由服务器排好，控制台预览、打开的窗口、OBS 照着放，画面才一致。
  // 只放内存，不存档；后打开的画面接着播还没飘完的。
  addFloat(input, now = Date.now()) {
    const combo = this.state.config.combo;
    if (!combo.enabled || !combo.float.enabled || input.added === '0' && input.reduced === '0') return;
    const sum = (item, count) => { item.count += count; item.added = (BigInt(item.added) + BigInt(input.added)).toString(); item.reduced = (BigInt(item.reduced) + BigInt(input.reduced)).toString(); };
    this.floats = this.floats.filter(item => item.at > now - 90000).map(item => ({...item}));
    const waiting = this.floats.filter(item => item.at > now + 300);
    // 还没飘出来的：同一个人连送同一个礼物合成一条。
    const same = waiting.find(item => item.source === input.source && item.key === input.key && item.gift_id === input.gift_id && item.gift_name === input.gift_name && (item.added === '0') === (input.added === '0'));
    if (same) return sum(same,input.count);
    const layout = floatLayout(combo), free = Array.from({length:layout.lanes},(_,lane) => Math.max(now,this.floatLanes[lane] || 0));
    const lane = free.indexOf(Math.min(...free));
    // 排队超过 12 秒：后面的合成一条「还有 N 笔礼物」，避免送礼高峰过后飘字还在没完没了地补。
    if (free[lane] > now + 12000) {
      const more = waiting.find(item => item.source === 'more');
      if (more) return sum(more,1);
      input = {...input,source:'more',key:'',user:'',gift_id:'',gift_name:'',count:1};
    }
    const item = { id:randomUUID(), at:free[lane], lane, source:input.source, key:input.key, user:input.user, gift_id:input.gift_id, gift_name:input.gift_name, count:input.count, added:input.added, reduced:input.reduced };
    this.floatLanes = free; this.floatLanes[lane] += Math.ceil(floatClear(item,combo) * 1000);
    this.floats.push(item);
  }
  clearFloats() { this.floats = []; this.floatLanes = []; }
  async commit(next, anchor) {
    await atomicJson(this.file, next, {compact:true});
    this.state = next; this.anchor = anchor; this.stopInactiveMedia(); this.emit('state', this.snapshot());
    return this.snapshot();
  }
  async checkpoint() {
    const next = { ...this.state, remaining:this.remaining().toString() }, anchor = this.clock();
    await atomicJson(this.file, next, {compact:true}); this.state = next; this.anchor = anchor;
  }
  async action(input) {
    if (!input || typeof input !== 'object') throw new Error('操作无效');
    if (input.action === 'stop_media') { this.stopMedia(); return this.snapshot(); }
    if (input.action === 'preview_media') { const media = normalizeMedia(input.media); await this.checkMedia(media); this.stopMedia(); this.playMedia(media, 1, true); return this.snapshot(); }
    if (['volume','panels','look','combo'].includes(input.action)) {
      const config = input.action === 'volume' ? {...this.state.config,media_volume:normalizeVolume(input.volume)} : input.action === 'look' ? {...this.state.config,look:normalizeLook(input.look)} : input.action === 'combo' ? {...this.state.config,combo:normalizeCombo(input.combo)} : {...this.state.config,gift_panels:normalizePanels(input.panels)};
      // 展示配置只改配置，保留倒计时的秒内进度与当前清空锁。
      await atomicJson(this.file,{...this.state,config,remaining:this.remaining().toString()},{compact:true});
      if (input.action === 'combo') {
        // 关掉飘字就清空；飘字区域改了样子，道重新排，也清空。
        if (!config.combo.enabled || !config.combo.float.enabled) this.clearFloats();
        else if (JSON.stringify(floatLayout(this.state.config.combo)) !== JSON.stringify(floatLayout(config.combo))) this.clearFloats();
      }
      this.state = {...this.state,config}; this.emit('state',this.snapshot()); return this.snapshot();
    }
    // 试飘：用一条礼物规则演示飘字，不加减时间、不进统计，没开机也能看。
    if (input.action === 'float_demo') {
      const { combo, gift_rules } = this.state.config;
      if (!combo.enabled || !combo.float.enabled) throw new Error('请先开启合体模式和飘字');
      const rules = gift_rules.filter(rule => TIMED.includes(rule.operation)), count = this.demoCount = (this.demoCount || 0) + 1;
      const rule = rules[(count - 1) % (rules.length || 1)] || { gift_name:'小花花', gift_id:'', operation:count % 2 ? 'add' : 'subtract', value:count % 2 ? 5 : 1 };
      const value = BigInt(Math.max(1,Math.abs(rule.value_max ?? rule.value))) * UNIT_SECONDS[rule.unit || '分钟'], down = ['subtract','random_subtract'].includes(rule.operation);
      this.addFloat({ source:'gift', key:`demo:${count}`, user:'演示观众', gift_id:rule.gift_id || '', gift_name:rule.gift_name, count:1, added:down ? '0' : value.toString(), reduced:down ? value.toString() : '0' });
      this.emit('state',this.snapshot()); return this.snapshot();
    }
    if (input.action === 'simulate') {
      const rule = this.state.config.gift_rules[input.rule];
      if (!rule || !Number.isSafeInteger(input.count) || input.count < 1 || !String(input.user || '').trim() || String(input.user).length > 100) throw new Error('请选择礼物并填写观众和数量');
      await this.receive({ type:'gift', user:input.user, giftId:rule.gift_id, giftName:rule.gift_name, count:input.count, simulated:true });
      return this.snapshot();
    }
    const anchor = this.clock(), next = { ...this.state, remaining:this.remaining().toString() };
    let manual;
    switch (input.action) {
      case 'configure': case 'import':
        next.config = normalizeConfig(input.config);
        if (input.config.gift_panels === undefined) next.config.gift_panels = this.state.config.gift_panels;
        if (input.config.look === undefined) next.config.look = this.state.config.look;
        if (input.config.combo === undefined) next.config.combo = this.state.config.combo;
        next.clear_locked = !next.config.clear_lock_default_unlocked;
        for (const rule of next.config.gift_rules) if (rule.media) await this.checkMedia(rule.media);
        break;
      case 'start': if (next.remaining === '0') next.remaining = (BigInt(next.config.initial_minutes) * 60n).toString(); next.mode = 'running'; break;
      case 'pause': next.mode = 'paused'; break;
      case 'reset':
        next.remaining = (BigInt(next.config.initial_minutes) * 60n).toString(); next.people = []; next.history = []; next.clear_locked = !next.config.clear_lock_default_unlocked;
        // 保留交易去重，防止重置后迟到的同一礼物被再次结算。
        if (next.mode === 'finished') next.mode = 'paused'; break;
      case 'clear': next.remaining = '0'; next.mode = 'finished'; break;
      case 'lock': next.clear_locked = !next.clear_locked; break;
      case 'manual': {
        if (!['add','subtract'].includes(input.operation)) throw new Error('手动操作无效');
        // 手动加减：可以选单位（秒 / 分钟 / 小时 / 天），不选就是分钟。
        const amount = parseSeconds(input.minutes, input.unit ?? '分钟');
        const value = BigInt(next.remaining) + (input.operation === 'add' ? amount : -amount);
        if (value > LIMIT) throw new Error('时间超过1000位，操作未执行');
        const before = BigInt(next.remaining), after = value > 0n ? value : 0n;
        next.remaining = after.toString();
        manual = { source:'manual', key:'manual', user:'', gift_id:'', gift_name:'', count:1, added:(after > before ? after - before : 0n).toString(), reduced:(before > after ? before - after : 0n).toString() };
        if (next.mode === 'finished' && value > 0n) next.mode = 'paused';
        break;
      }
      case 'clear_stats': next.people = []; next.history = []; break;
      default: throw new Error('加班机操作不存在');
    }
    const state = await this.commit(next, anchor);
    if (manual) { this.addFloat(manual); return this.snapshot(); }
    if (input.action === 'reset') this.clearFloats();
    if (['pause','reset','clear'].includes(input.action)) { this.stopMedia(); return this.snapshot(); }
    return state;
  }
  async receive(event) { return this.receiveBatch([event]); }
  async receiveBatch(input, onError = error => { throw error; }) {
    // 盲盒算两个礼物：开出来的礼物和盲盒本身各按自己的规则结算
    const events = input.flatMap(giftParts);
    let state = this.state, anchor = this.anchor;
    const now = Date.now(), seen = new Map(this.state.seen.filter(item => now - item.time < 300000).map(item => [item.key,item.time]));
    // One working copy of the viewer list per batch: copying and scanning it for every gift was O(viewers) per gift.
    const media = [], records = [], draft = {};
    for (const event of events) {
      try {
        const playEffects = state.mode === 'running' && this.remaining(state, anchor) > 0n;
        const result = this.prepareGift(event, state, anchor, seen, draft);
        if (!result) continue;
        state = result.next; anchor = result.anchor;
        if (result.transaction) {
          seen.set(result.transaction,result.time);
          if (seen.size > 50000) seen.delete(seen.keys().next().value);
        }
        records.push(result.record);
        if (playEffects && result.rule.media) media.push({media:result.rule.media,count:event.count});
      } catch (error) { onError(error); }
    }
    if (state === this.state) return;
    state.seen = Array.from(seen, ([key,time]) => ({key,time}));
    // Publish and play only after the entire batch is safely saved.
    await this.commit(state, anchor);
    for (const { key, user, gift_id, gift_name, count, added, reduced } of records) this.addFloat({ source:'gift', key, user, gift_id, gift_name, count, added, reduced });
    const checked = new Map();
    for (const item of media) {
      try {
        if (!checked.has(item.media.asset)) checked.set(item.media.asset,this.checkMedia(item.media));
        await checked.get(item.media.asset);
        this.playMedia(item.media,item.count);
      } catch (error) { onError(error); }
    }
  }
  prepareGift(event, state, previousAnchor, seen, draft) {
    if (event.type !== 'gift' || state.mode === 'idle') return;
    const rule = state.config.gift_rules.find(rule => rule.gift_id ? rule.gift_id === event.giftId || event.giftAliases?.includes(rule.gift_id) : rule.gift_name === event.giftName);
    if (!rule) return;
    const count = event.count;
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('礼物数量无效');
    const uid = Number.isSafeInteger(event.uid) && event.uid > 0 || typeof event.uid==='string' && /^\d{1,30}$/.test(event.uid) ? event.uid : 0;
    const user = String(event.user || '未知观众').trim().slice(0,100) || '未知观众';
    const key = event.simulated ? `test:${user}` : uid ? `uid:${uid}` : `name:${user}`;
    const transaction = event.transactionId ? `${key}:${event.giftId}:${String(event.transactionId).slice(0,200)}` : '';
    const time = Date.now();
    if (transaction && seen.has(transaction)) return;
    const anchor = this.clock(), before = this.remaining(state, previousAnchor), next = { ...state }, value = BigInt(rule.value);
    const unit = rule.unit || '分钟', unitSeconds = UNIT_SECONDS[unit];
    let after = before, effect = '', blocked = false;
    if (!before && !['add','random_add','random_both','lock_toggle','media'].includes(rule.operation)) effect = '加班已结束，操作无效';
    else switch (rule.operation) {
      case 'add': after += value * BigInt(count) * unitSeconds; break;
      case 'subtract': after -= value * BigInt(count) * unitSeconds; if (after < 0n) after = 0n; break;
      case 'random_add': case 'random_subtract': case 'random_both': {
        let amount = rule.operation === 'random_both' && state.config.random_mode === 'together' ? rollTogether(rule, count) : rollMinutes(rule, count);
        if (rule.operation === 'random_subtract') amount = -amount;
        after += amount * unitSeconds; if (after < 0n) after = 0n;
        effect = amount > 0n ? `随机加 ${amount} ${unit}` : amount < 0n ? (before ? `随机减 ${-amount} ${unit}` : `随机减 ${-amount} ${unit}，加班已结束没有生效`) : `随机到 0 ${unit}，时间没变`;
        break;
      }
      case 'multiply':
        if (count * Math.log10(rule.value) + before.toString().length > 1000) throw new Error('倍增后超过1000位，礼物未结算');
        after *= value ** BigInt(count); break;
      case 'divide': {
        const floor = before < 60n ? before : 60n;
        for (let i = 0; i < count && after > floor; i++) { after /= value; if (after < floor) after = floor; }
        break;
      }
      case 'clear': if (next.clear_locked) { blocked = true; effect = '清空被禁止 🚫'; } else after = 0n; break;
      case 'lock_toggle': if (count % 2) next.clear_locked = !next.clear_locked; effect = next.clear_locked ? '清空已上锁 🔒' : '清空已解锁 🔓'; break;
      case 'media': effect = state.mode === 'running' && before > 0n ? '播放素材' : '加班机未运行，未播放素材'; break;
    }
    const added = after > before ? after - before : 0n, reduced = before > after ? before - after : 0n;
    if (after > LIMIT) throw new Error('时间超过1000位，礼物未结算');
    // A batch draft is shared by the gifts of one batch and only replaces this.state after the batch is saved.
    // Every check runs before the draft changes, so a rejected gift leaves it untouched.
    if (draft && !draft.people) {
      draft.people = state.people.slice(); draft.history = state.history.slice(0,200); draft.index = new Map();
      draft.people.forEach((person,i) => { if (!draft.index.has(person.key)) draft.index.set(person.key,i); });
    }
    const people = draft ? draft.people : state.people.slice();
    let index = draft ? draft.index.get(key) ?? -1 : people.findIndex(person => person.key === key);
    if (added || reduced) {
      const base = index < 0 ? { key, uid, user, simulated:!!event.simulated, face:'', added:'0', reduced:'0' } : people[index];
      const totalAdded = BigInt(base.added) + added, totalReduced = BigInt(base.reduced) + reduced;
      if (totalAdded > LIMIT || totalReduced > LIMIT) throw new Error('累计统计超过1000位，礼物未结算');
      const person = {...base, user, face:safeFace(event.face) || base.face, added:totalAdded.toString(), reduced:totalReduced.toString()};
      if (index < 0) { index = people.length; people.push(person); draft?.index.set(key,index); } else people[index] = person;
    }
    next.people = people;
    const record = { id:randomUUID(), time, key, uid, user, gift_id:rule.gift_id || '', face:safeFace(event.face) || (index < 0 ? '' : people[index].face) || '', gift_name:rule.gift_name, count, operation:rule.operation, added:added.toString(), reduced:reduced.toString(), effect:effect || (added ? '加班' : reduced ? '减班' : '时间未改变'), blocked, simulated:!!event.simulated };
    // shortcut: 保留最近200条明细与五分钟内5万笔去重记录；全量历史需求再增加独立流水文件。
    if (draft) { draft.history.unshift(record); if (draft.history.length > 200) draft.history.pop(); next.history = draft.history; }
    else next.history = [record, ...state.history].slice(0,200);
    next.remaining = after.toString();
    if (state.mode === 'finished' && added) next.mode = 'running';
    return {next,anchor,rule,record,transaction,time};
  }
}
// 一条盲盒礼物消息拆成两份：开出的礼物（giftId/giftName）+ 盲盒本身（blindGiftId/blindGiftName）。
// 盲盒那份的去重键前面加 box:，和开出的礼物分开。
function giftParts(event) {
  if (event?.type !== 'gift' || !event.blindGiftName || event.blindGiftName === event.giftName) return [event];
  const box = { ...event, giftId:Number(event.blindGiftId) || 0, giftAliases:event.blindGiftAliases || [], giftName:event.blindGiftName, blindGiftName:'', blindGiftPart:true };
  delete box.blindGiftId; delete box.blindGiftAliases;
  if (event.transactionId) box.transactionId = `box:${event.transactionId}`;
  return [event, box];
}
module.exports = { OvertimeMachine, normalizeConfig, normalizeLook, rollMinutes, rollTogether };
