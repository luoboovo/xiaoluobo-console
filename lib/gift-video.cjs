// 大礼物特效：有人真的送了已下载的礼物，或弹幕发「🥕礼物名」（或控制台里点一下），就在「礼物特效」画面上放这个礼物的全屏特效。
// 特效视频不跟着安装包走：主播在控制台里挑，挑中哪个才从平台自己的素材服务器下载哪个，存在本机，不要了可以删。
// B站：GetEffectConfListV2 里每个特效有 web_mp4 + web_mp4_json（hdslb.com），giftConfig 给礼物名和价格。
// 抖音：gift/list 里每个礼物有 primary_effect_id，assets/effects 里同一个 id 给出 zip 包地址（douyinstatic.com / huoshanstatic.com）和 md5；
//   zip 里是 config.json + output.mp4，和 B站同一种格式。
// 两边的特效都是「一半彩色、一半黑白」拼在一起的 MP4，黑白那半是透明度；两半各在哪里写在配套的 json 里，画面那边照着拼回透明（public/gift-wall/video.js）。
// 换算成元（礼物墙也是这么算的）：B站价格是金瓜子，1000 金瓜子 = 10 电池 = 1 元；抖音价格是抖币，10 抖币 = 1 元（抖音充值 1 元得 10 抖币）。
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { readJson, atomicJson } = require('./storage.cjs');

const GIFT_URL = 'https://api.live.bilibili.com/xlive/web-room/v1/giftPanel/giftConfig?platform=pc';
const EFFECT_URL = 'https://api.live.bilibili.com/xlive/general-interface/v1/fullScSpecialEffect/GetEffectConfListV2?platform=pc';
const DY_GIFT_URL = 'https://live.douyin.com/webcast/gift/list/?aid=6383&device_platform=webapp&live_id=1';
const DY_EFFECT_URL = 'https://live.douyin.com/webcast/assets/effects/?aid=6383&device_platform=webapp';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const HEADERS = { bilibili: { 'User-Agent': UA }, douyin: { 'User-Agent': UA, Referer: 'https://live.douyin.com/' } };
const NAMES = { bilibili: 'B站', douyin: '抖音' }, PLATFORMS = Object.keys(NAMES);
const CARROT = '🥕', WHO = ['off', 'anchor', 'admin', 'all'];
const CATALOG_MS = 12 * 3600000, MAX_VIDEO = 30 * 1024 * 1024, MAX_ZIP = 40 * 1024 * 1024, MAX_JSON = 30 * 1024 * 1024, MAX_ITEMS = 600;
// 一键下载：价格到这么多元的礼物；同时下几个；不知道大小时按多大估
const BULK_YUAN = 500, BULK_WORKERS = 3, GUESS_SIZE = 3 * 1024 * 1024, KEEP_FREE = 300 * 1024 * 1024;
const VIDEO_ID = /^[a-f0-9]{40}$/;

// 只认 B站素材服务器的 https 地址
function biliUrl(value) {
  try { const url = new URL(String(value)); return url.protocol === 'https:' && /(^|\.)hdslb\.com$/.test(url.hostname) && !url.port ? url.href : ''; } catch { return ''; }
}
// 抖音：特效包只认抖音自己的素材服务器，图标只认抖音图床
function douyinUrl(value, hosts = /(^|\.)(douyinstatic|huoshanstatic)\.com$/) {
  try { const url = new URL(String(value)); return url.protocol === 'https:' && hosts.test(url.hostname) && !url.port && !url.username && !url.password ? url.href : ''; } catch { return ''; }
}
const douyinIcon = value => douyinUrl(value, /(^|\.)(douyinpic|byteimg)\.com$/);
const platformOf = value => PLATFORMS.includes(value) ? value : 'bilibili';
const checkPlatform = value => { if (!PLATFORMS.includes(value)) throw new Error('平台只能是 B站 或 抖音'); return value; };
// 比较礼物名时不管空格、大小写、全角半角括号
const nameKey = value => String(value || '').normalize('NFKC').replace(/[\s​-‍︎️]/g, '').toLowerCase();
// 「🥕浪漫城堡」→「浪漫城堡」；不是 🥕 开头返回空
function spell(text) {
  const value = String(text || '').trim();
  return value.startsWith(CARROT) ? nameKey(value.slice(CARROT.length)) : '';
}
// 同名的礼物只留最贵那个，从贵到便宜
function keepBest(rows) {
  const best = new Map();
  for (const row of rows) { const old = best.get(nameKey(row.gift)); if (!old || old.yuan < row.yuan) best.set(nameKey(row.gift), row); }
  return [...best.values()].sort((a, b) => b.yuan - a.yuan);
}
// B站：礼物清单 + 特效清单 → 有特效视频的礼物。价格是金瓜子：1000 金瓜子 = 1 元
function buildCatalog(gifts, effects) {
  const usable = (Array.isArray(effects) ? effects : []).filter(e => biliUrl(e?.web_mp4) && biliUrl(e?.web_mp4_json));
  const byId = new Map(usable.map(e => [e.id, e])), byGift = new Map(), rows = [];
  for (const e of usable) for (const id of Array.isArray(e.bind_gift_ids) ? e.bind_gift_ids : []) byGift.set(id, e);
  for (const g of Array.isArray(gifts) ? gifts : []) {
    const e = byGift.get(g?.id) || (g?.effect_id ? byId.get(g.effect_id) : null), gift = String(g?.name || '').trim().slice(0, 40);
    if (!e || !gift || g.coin_type === 'silver') continue;
    rows.push({ gift, yuan: Math.round((Number(g.price) || 0) / 10) / 100, giftId: Number.isSafeInteger(g.id) ? g.id : 0, icon: biliUrl(g.img_basic), mp4: biliUrl(e.web_mp4), json: biliUrl(e.web_mp4_json), md5: /^[a-f0-9]{32}$/.test(e.web_mp4_md5) ? e.web_mp4_md5 : '', size: Number(e.web_mp4_file_size) || 0 });
  }
  return keepBest(rows);
}
// 抖音：礼物的 primary_effect_id 对到特效清单里的 zip 包。价格是抖币：10 抖币 = 1 元。
// 只收 resource_type 4（全屏视频特效），别的类型（主播头顶小特效、互动玩法）不是一个视频，放不了。
const DOUYIN_VIDEO_TYPES = [4];
function buildDouyinCatalog(gifts, assets) {
  const byId = new Map(), rows = [];
  for (const a of Array.isArray(assets) ? assets : []) {
    const zip = [...new Set([...(Array.isArray(a?.resource_url?.url_list) ? a.resource_url.url_list : []), a?.resource_uri].map(u => douyinUrl(u)).filter(Boolean))].slice(0, 4);
    if (zip.length && DOUYIN_VIDEO_TYPES.includes(a.resource_type) && Number.isSafeInteger(a.id)) byId.set(a.id, { zip, md5: /^[a-f0-9]{32}$/.test(a.md5) ? a.md5 : '', size: Number(a.size) > 0 ? Number(a.size) : 0 });
  }
  for (const g of Array.isArray(gifts) ? gifts : []) {
    const e = byId.get(Number(g?.primary_effect_id)), gift = String(g?.name || '').trim().slice(0, 40), coins = Number(g?.diamond_count);
    if (!e || !gift || !Number.isSafeInteger(coins) || coins < 1) continue;
    rows.push({ gift, yuan: coins / 10, giftId: Number.isSafeInteger(g.id) ? g.id : 0, icon: douyinIcon(g.icon?.url_list?.[0] || g.image?.url_list?.[0]), ...e });
  }
  return keepBest(rows);
}
// 配套 json 里两半画面的位置：数字不对就不用，免得画出花屏。B站写在 info 里，抖音写在 portrait（竖屏）/ landscape（横屏）里
function layoutOf(doc) {
  const i = doc?.info || doc?.portrait || doc?.landscape || {}, int = n => Number.isSafeInteger(n) && n >= 0 && n <= 8192;
  const rect = r => Array.isArray(r) && r.length === 4 && r.every(int) && r[2] > 0 && r[3] > 0 && r[0] + r[2] <= i.videoW && r[1] + r[3] <= i.videoH;
  if (![i.w, i.h, i.videoW, i.videoH].every(n => int(n) && n > 0) || !rect(i.rgbFrame) || !rect(i.aFrame)) throw new Error('这个礼物的特效格式认不出来，换一个试试');
  return { w: i.w, h: i.h, videoW: i.videoW, videoH: i.videoH, rgb: i.rgbFrame, alpha: i.aFrame };
}
// 读 zip（只要里面的 config.json 和视频，不落盘）：返回 文件名 → 取内容的函数
function unzip(buffer) {
  const bad = () => new Error('这个礼物的特效包打不开，换一个试试');
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > buffer.length) throw bad();
  const count = buffer.readUInt16LE(end + 10), files = new Map();
  if (count > 64) throw bad();
  for (let i = 0, p = buffer.readUInt32LE(end + 16); i < count; i++) {
    if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== 0x02014b50) throw bad();
    const method = buffer.readUInt16LE(p + 10), packed = buffer.readUInt32LE(p + 20), size = buffer.readUInt32LE(p + 24);
    const nameLength = buffer.readUInt16LE(p + 28), local = buffer.readUInt32LE(p + 42), name = buffer.toString('utf8', p + 46, p + 46 + nameLength);
    p += 46 + nameLength + buffer.readUInt16LE(p + 30) + buffer.readUInt16LE(p + 32);
    if (name.endsWith('/')) continue;
    files.set(name, () => {
      if (size > MAX_VIDEO) throw new Error('文件太大了');
      if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) throw bad();
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28), data = buffer.subarray(start, start + packed);
      if (data.length !== packed) throw bad();
      const body = method === 0 ? data : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_VIDEO }) : null;
      if (!body || body.length !== size) throw bad();
      return body;
    });
  }
  return files;
}
// MP4 里视频轨的宽高（tkhd 里的 16.16 定点数）；找不到返回 null
function mp4Size(body) {
  for (let i = body.indexOf('tkhd'); i >= 4; i = body.indexOf('tkhd', i + 4)) {
    const at = body[i + 4] === 1 ? i + 92 : i + 80;
    if (at + 8 > body.length) break;
    const w = body.readUInt32BE(at) >>> 16, h = body.readUInt32BE(at + 4) >>> 16;
    if (w > 0 && h > 0) return { w, h };
  }
  return null;
}
// 抖音特效包 → 透明度布局 + 视频
// 2020 年前后的老特效包 config.json 里只写了视频文件名、没写两半在哪：这种都是左半边透明度、右半边彩色（和新包默认的摆法一样），按视频宽高算出来
function unpackDouyin(zip) {
  const files = unzip(zip), config = files.has('config.json') ? 'config.json' : [...files.keys()].find(n => /(^|\/)config\.json$/.test(n));
  if (!config) throw new Error('这个礼物的特效不是一段视频，放不了，换一个试试');
  let doc; try { doc = JSON.parse(files.get(config)().toString('utf8')); } catch { throw new Error('这个礼物的特效格式认不出来，换一个试试'); }
  const info = doc?.info || doc?.portrait || doc?.landscape;
  const video = config.slice(0, config.lastIndexOf('/') + 1) + String(info?.path || 'output.mp4');
  if (!info || !files.has(video)) throw new Error('这个礼物的特效不是一段视频，放不了，换一个试试');
  const body = files.get(video)();
  if (info.aFrame || info.rgbFrame) return { layout: layoutOf(doc), body };
  const size = mp4Size(body), half = size && size.w / 2;
  if (!size || !Number.isInteger(half) || half < 16 || size.h < 16) throw new Error('这个礼物的特效格式认不出来，换一个试试');
  return { layout: layoutOf({ info: { w: half, h: size.h, videoW: size.w, videoH: size.h, aFrame: [0, 0, half, size.h], rgbFrame: [half, 0, half, size.h] } }), body };
}
const cancelled = () => Object.assign(new Error('已取消'), { cancelled: true });

class GiftVideo extends EventEmitter {
  constructor(dataDir, { fetchImpl = globalThis.fetch, now = Date.now, retryMs = 1500, freeBytes } = {}) {
    super();
    this.dataDir = dataDir; this.dir = path.join(dataDir, 'gift-videos'); this.file = path.join(dataDir, 'gift-video.json');
    Object.assign(this, { fetchImpl, now, retryMs });
    if (freeBytes) this.freeBytes = freeBytes;
    this.jobs = new Map(); this.played = new Map(); this.catalogs = Object.fromEntries(PLATFORMS.map(p => [p, { list: null, at: 0, loading: null }]));
    this.bulk = null;
  }
  async init() {
    const saved = await readJson(this.file, null).catch(() => null);
    this.who = WHO.includes(saved?.who) ? saved.who : 'all';
    this.cooldown = Number.isInteger(saved?.cooldown) && saved.cooldown >= 0 && saved.cooldown <= 3600 ? saved.cooldown : 15;
    this.onGift = typeof saved?.onGift === 'boolean' ? saved.onGift : true;
    // 以前下载的都是 B站的，没写平台
    this.items = (Array.isArray(saved?.items) ? saved.items : []).filter(i => i && VIDEO_ID.test(i.id) && typeof i.gift === 'string' && i.layout).slice(0, MAX_ITEMS).map(i => ({ ...i, platform: platformOf(i.platform) }));
    return this;
  }
  snapshot() { return { who: this.who, cooldown: this.cooldown, onGift: this.onGift, bulkYuan: BULK_YUAN, items: this.items.map(({ id, gift, yuan, icon, size, platform }) => ({ id, gift, yuan, icon, size, platform })) }; }
  // 播放画面（可能在外网另一台电脑上）要提前存到本地的视频；几个礼物共用同一个视频只列一次
  async assets() {
    const list = [];
    for (const id of new Set(this.items.map(i => i.id))) { const stat = await fs.stat(this.videoFile(id)).catch(() => null); if (stat) list.push({ id, bytes: stat.size }); }
    return list;
  }
  save() { this.saving = Promise.resolve(this.saving).catch(() => {}).then(() => atomicJson(this.file, { version: 2, who: this.who, cooldown: this.cooldown, onGift: this.onGift, items: this.items })); return this.saving; }
  async configure({ who = this.who, cooldown = this.cooldown, onGift = this.onGift } = {}) {
    if (!WHO.includes(who)) throw new Error('谁能用弹幕放特效的设置无效');
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 3600) throw new Error('间隔要填 0 ~ 3600 秒');
    if (typeof onGift !== 'boolean') throw new Error('送礼时放不放的设置无效');
    Object.assign(this, { who, cooldown, onGift });
    await this.save(); return this.snapshot();
  }
  // 平台的服务器偶尔会断开，失败了再试两次（有备用地址就换着试）；超过 timeout 毫秒一点数据都没来算断开
  async download(urls, limit, { timeout = 30000, platform = 'bilibili', signal, onProgress } = {}) {
    const list = [].concat(urls), name = NAMES[platform];
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw cancelled();
      const stop = new AbortController(), cancel = () => stop.abort(); let timer;
      const idle = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), timeout); };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        idle();
        const response = await this.fetchImpl(list[attempt % list.length], { headers: HEADERS[platform], signal: stop.signal, redirect: 'error' });
        if (!response.ok) throw new Error(`${name}返回 ${response.status}`);
        const chunks = [], expected = Number(response.headers?.get?.('content-length')) || 0; let size = 0;
        for await (const chunk of response.body) {
          idle(); size += chunk.length;
          if (size > limit) throw Object.assign(new Error('文件太大了'), { final: true });
          chunks.push(chunk); onProgress?.(size, expected);
        }
        return Buffer.concat(chunks);
      } catch (error) {
        if (signal?.aborted) throw cancelled();
        if (error.final || attempt >= 2) throw new Error(error.final ? error.message : `从${name}下载失败，请检查网络后再试一次`, { cause: error });
        await new Promise(resolve => setTimeout(resolve, this.retryMs));
      } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
    }
  }
  async api(url, platform = 'bilibili') {
    const doc = JSON.parse((await this.download(url, MAX_JSON, { timeout: 90000, platform })).toString('utf8'));
    if ((platform === 'douyin' ? doc?.status_code : doc?.code) !== 0 || !doc.data) throw new Error(`${NAMES[platform]}特效清单暂时拿不到，请稍后再试`);
    return doc.data;
  }
  async fetchCatalog(platform) {
    if (platform === 'douyin') { const [gifts, effects] = await Promise.all([this.api(DY_GIFT_URL, 'douyin'), this.api(DY_EFFECT_URL, 'douyin')]); return buildDouyinCatalog(gifts.gifts, effects.assets); }
    const [gifts, effects] = await Promise.all([this.api(GIFT_URL), this.api(EFFECT_URL)]);
    return buildCatalog(gifts.list, effects.full_sc_resource?.conf_list);
  }
  cacheFile(platform) { return path.join(this.dir, platform === 'douyin' ? 'catalog-douyin.json' : 'catalog.json'); }
  saveCatalog(platform) { const c = this.catalogs[platform]; return fs.mkdir(this.dir, { recursive: true }).then(() => atomicJson(this.cacheFile(platform), { version: 1, at: c.at, list: c.list })); }
  // 有特效的礼物清单：存在本机，半天更新一次；更新失败就先用旧的
  async catalog(refresh = false, platform = 'bilibili') {
    const c = this.catalogs[checkPlatform(platform)];
    if (!c.list) { const saved = await readJson(this.cacheFile(platform), null).catch(() => null); if (Array.isArray(saved?.list)) { c.list = saved.list; c.at = saved.at || 0; } }
    if (c.list?.length && !refresh && this.now() - c.at < CATALOG_MS) return c.list;
    c.loading ??= (async () => {
      const list = await this.fetchCatalog(platform);
      if (!list.length) throw new Error(`${NAMES[platform]}特效清单是空的，请稍后再试`);
      // 抖音清单里没写大小，之前问到的大小留着
      const sizes = new Map((c.list || []).map(g => [nameKey(g.gift), g.size]));
      for (const g of list) if (!g.size && sizes.get(nameKey(g.gift))) g.size = sizes.get(nameKey(g.gift));
      c.list = list; c.at = this.now();
      await this.saveCatalog(platform);
    })().finally(() => { c.loading = null; });
    try { await c.loading; } catch (error) { if (refresh || !c.list?.length) throw error; }
    return c.list;
  }
  async catalogView(refresh, platform = 'bilibili') { return (await this.catalog(refresh, platform)).map(({ gift, yuan, icon, size }) => ({ gift, yuan, icon, size })); }
  // 同一个平台、同名的礼物
  find(key, platform = 'bilibili') { return key ? this.items.find(i => i.platform === platform && nameKey(i.gift) === key) : undefined; }
  // 弹幕和控制台：先找这个平台的，没有再用另一个平台下载的同名特效
  pick(key, platform) { return key ? this.find(key, platformOf(platform)) || this.items.find(i => nameKey(i.gift) === key) : undefined; }
  // 下载一个：同一个礼物同时点两次只下一次
  add(gift, platform = 'bilibili', options = {}) {
    const key = nameKey(gift);
    if (!key) return Promise.reject(new Error('请选一个礼物'));
    try { checkPlatform(platform); } catch (error) { return Promise.reject(error); }
    const job = platform + ':' + key;
    if (!this.jobs.has(job)) this.jobs.set(job, this.fetchOne(key, platform, options).finally(() => this.jobs.delete(job)));
    return this.jobs.get(job);
  }
  async fetchOne(key, platform, { signal, onProgress } = {}) {
    const have = this.find(key, platform); if (have) return have;
    if (this.items.length >= MAX_ITEMS) throw new Error(`最多下载 ${MAX_ITEMS} 个特效，先删掉几个不用的`);
    const entry = (await this.catalog(false, platform)).find(g => nameKey(g.gift) === key);
    if (!entry) throw new Error(`${NAMES[platform]}的特效清单里没有这个礼物`);
    const get = (urls, limit, timeout, progress) => this.download(urls, limit, { timeout, platform, signal, onProgress: progress });
    let layout, body, id;
    if (platform === 'douyin') {
      const zip = await get(entry.zip, MAX_ZIP, 45000, onProgress);
      if (entry.md5 && crypto.createHash('md5').update(zip).digest('hex') !== entry.md5) throw new Error('特效包没下载完整，请再试一次');
      ({ layout, body } = unpackDouyin(zip));
      id = crypto.createHash('sha1').update('douyin:' + (entry.md5 || entry.zip[0])).digest('hex');
    } else {
      layout = layoutOf(JSON.parse((await get(entry.json, 2 * 1024 * 1024, 30000)).toString('utf8')));
      body = await get(entry.mp4, MAX_VIDEO, 45000, onProgress);
      if (entry.md5 && crypto.createHash('md5').update(body).digest('hex') !== entry.md5) throw new Error('视频没下载完整，请再试一次');
      id = crypto.createHash('sha1').update(entry.mp4).digest('hex');
    }
    if (body.length < 1000 || body.toString('latin1', 4, 8) !== 'ftyp') throw new Error('下载到的不是视频，请再试一次');
    if (signal?.aborted) throw cancelled();
    await fs.mkdir(this.dir, { recursive: true });
    const temp = path.join(this.dir, `${id}.${crypto.randomUUID()}.tmp`);
    try { await fs.writeFile(temp, body); await fs.rename(temp, this.videoFile(id)); } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
    // 等文件写好的这一会儿，别的任务可能已经把同一个礼物加进来了
    const again = this.find(key, platform); if (again) return again;
    const item = { id, gift: entry.gift, yuan: entry.yuan, icon: entry.icon, size: body.length, layout, platform, giftId: entry.giftId || 0 };
    this.items.push(item); await this.save(); this.emit('assets', await this.assets());
    return item;
  }
  async remove(gift, platform = 'bilibili') {
    const item = this.find(nameKey(gift), checkPlatform(platform));
    if (item) {
      this.items = this.items.filter(i => i !== item); await this.save();
      // 有的礼物共用同一个视频，别人还在用就不删文件
      if (!this.items.some(i => i.id === item.id)) await fs.rm(this.videoFile(item.id), { force: true }).catch(() => {});
      this.emit('assets', await this.assets());
    }
    return this.snapshot();
  }
  videoFile(id) { if (!VIDEO_ID.test(id)) throw new Error('特效编号无效'); return path.join(this.dir, id + '.mp4'); }
  show(item) { this.emit('play', { id: item.id, gift: item.gift, url: `/api/gift-video/file/${item.id}.mp4`, layout: item.layout }); return item; }
  // 控制台：「🥕浪漫城堡」「浪漫城堡」都认
  play(text, platform) {
    const key = spell(text) || nameKey(text), item = this.pick(key, platform);
    if (!key) throw new Error('请输入 🥕 加礼物名，比如 🥕浪漫城堡');
    if (!item) throw new Error('还没有下载这个礼物的特效，先在右边「大礼物」里搜索下载');
    return this.show(item);
  }
  // 弹幕：整条就是「🥕礼物名」才算。主播和房管不受间隔限制；没下载的、没权限的安静忽略。
  // 真送礼：送了这个平台已下载的礼物就放（花了钱的，不受间隔限制；开通大航海不算）
  receive(event, { anchor = false } = {}) {
    if (event?.type === 'gift') {
      if (!this.onGift || event.guardName) return null;
      const platform = platformOf(event.platform), giftId = Number(event.giftId) || 0;
      const item = (giftId && this.items.find(i => i.platform === platform && i.giftId === giftId)) || this.find(nameKey(event.giftName), platform);
      return item ? this.show(item) : null;
    }
    if (event?.type !== 'chat' || this.who === 'off') return null;
    const item = this.pick(spell(event.text), event.platform), manager = anchor || !!event.admin;
    if (!item || this.who === 'anchor' && !anchor || this.who === 'admin' && !manager) return null;
    const last = this.played.get(item.id);
    if (!manager && last !== undefined && this.now() - last < this.cooldown * 1000) return null;
    this.played.set(item.id, this.now());
    return this.show(item);
  }

  // —— 一键下载 500 元以上 ——
  // 还没下载、价格够、有特效视频的礼物（清单里的都有视频），最多补到上限
  bulkList(platform, list) { return list.filter(g => g.yuan >= BULK_YUAN && !this.find(nameKey(g.gift), platform)).slice(0, Math.max(0, MAX_ITEMS - this.items.length)); }
  // 数据所在的盘还剩多少空间（拿不到就当够用）
  async freeBytes() { try { const s = await fs.statfs(this.dataDir); return s.bavail * s.bsize; } catch { return Infinity; } }
  // 抖音清单里没写大小：用 HEAD 问一下（只问头，不下载）。网慢的时候别让主播干等：最多问 15 秒，问不到的按别的平均大小估；问到的记下来，下次不用再问
  async fillSizes(platform, list, budget = 15000) {
    const queue = list.filter(g => !g.size && g.zip), until = Date.now() + budget; if (!queue.length) return;
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let g; Date.now() < until && (g = queue.shift());) {
        try { const r = await this.fetchImpl(g.zip[0], { method: 'HEAD', headers: HEADERS[platform], signal: AbortSignal.timeout(Math.max(1, Math.min(8000, until - Date.now()))), redirect: 'error' }); const n = Number(r.headers?.get?.('content-length')); if (r.ok && n > 0 && n <= MAX_ZIP) g.size = n; } catch {}
      }
    }));
    await this.saveCatalog(platform).catch(() => {});
  }
  async bulkPlan(platform) {
    checkPlatform(platform);
    const list = this.bulkList(platform, await this.catalog(false, platform));
    await this.fillSizes(platform, list);
    const known = list.filter(g => g.size > 0), guess = known.length ? known.reduce((s, g) => s + g.size, 0) / known.length : GUESS_SIZE;
    return { platform, yuan: BULK_YUAN, count: list.length, bytes: Math.round(list.reduce((s, g) => s + (g.size || guess), 0)), guessed: list.length - known.length, free: await this.freeBytes(), full: this.items.length >= MAX_ITEMS };
  }
  bulkView() {
    if (!this.bulk) return { running: false };
    const { controller, progress, ...rest } = this.bulk;
    return { ...rest, current: [...progress.keys()], received: [...progress.values()].reduce((s, n) => s + n, 0), failed: rest.failed.slice(-50) };
  }
  // 排队下载，同时下 3 个；一个失败不影响别的；可以取消（正在下的会断开，已经下好的留着）
  bulkStart(platform) {
    checkPlatform(platform);
    if (this.bulk?.running) throw new Error('已经在批量下载了，等它下完或者先取消');
    const controller = new AbortController(), state = this.bulk = { platform, yuan: BULK_YUAN, running: true, cancelled: false, error: '', total: 0, done: 0, ok: 0, failed: [], bytes: 0, finished: 0, startedAt: this.now(), controller, progress: new Map() };
    this.bulkTask = (async () => {
      try {
        const list = this.bulkList(platform, await this.catalog(false, platform));
        state.total = list.length; state.bytes = list.reduce((s, g) => s + (g.size || GUESS_SIZE), 0);
        const free = await this.freeBytes();
        if (free < state.bytes + KEEP_FREE) throw new Error(`硬盘空间不够：大约要 ${Math.ceil(state.bytes / 1048576)} MB，数据所在的盘只剩 ${Math.floor(free / 1048576)} MB，先清理一下再下`);
        const queue = [...list];
        await Promise.all(Array.from({ length: BULK_WORKERS }, async () => {
          for (let g; !controller.signal.aborted && (g = queue.shift());) {
            state.progress.set(g.gift, 0);
            try { await this.add(g.gift, platform, { signal: controller.signal, onProgress: n => { if (state.progress.has(g.gift)) state.progress.set(g.gift, n); } }); state.ok++; }
            catch (error) { if (controller.signal.aborted) break; state.failed.push({ gift: g.gift, error: error.message }); }
            finally { state.progress.delete(g.gift); }
            state.done++;
          }
        }));
      } catch (error) { if (!controller.signal.aborted) state.error = error.message; }
      finally { state.running = false; state.cancelled = controller.signal.aborted; state.progress.clear(); state.finished = this.now(); this.emit('bulk', this.bulkView()); }
    })();
    return this.bulkView();
  }
  bulkCancel() { this.bulk?.controller.abort(); return this.bulkView(); }
}

module.exports = { GiftVideo, buildCatalog, buildDouyinCatalog, layoutOf, unzip, unpackDouyin, spell, nameKey, BULK_YUAN };
