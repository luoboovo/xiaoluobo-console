// 本机字体库：扫描 Windows 的系统字体文件夹和当前用户自己装的字体，读出每个字体的名字（中文名优先给人看）。
// 控制台里选字体时列出来；OBS 浏览器源里如果认不出这个字体（比如在别的电脑上打开），
// 画面会改用 /api/fonts/file/<编号> 从控制台下载这个字体文件来显示（public/fonts.js）。
// 只读文件头和 name 表，不把整个字体读进内存，几百个字体也很快。
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const EXT = /\.(ttf|otf|ttc|otc)$/i;
const MAX_FILES = 3000;
const TYPES = { '.ttf': 'font/ttf', '.otf': 'font/otf', '.ttc': 'font/collection', '.otc': 'font/collection' };
// 字体名只收这些字（存进设置、拼进 CSS 时都不会出事）：不要引号、反斜杠、分号、尖括号、花括号和控制字符
const FONT_NAME = /^[^"'`\\;{}<>\u0000-\u001f\u007f]{1,80}$/u;

function fontDirs(env = process.env) {
  if (process.platform !== 'win32' && !env.XLB_FONT_DIRS) return [];
  if (env.XLB_FONT_DIRS) return env.XLB_FONT_DIRS.split(path.delimiter).filter(Boolean);
  return [path.join(env.WINDIR || env.SystemRoot || 'C:\\Windows', 'Fonts'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')].filter(Boolean);
}

// 设置里的字体名：空 = 用默认；不合法就报错
function fontName(value, label = '字体') {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error(`${label}无效`);
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) return '';
  if (!FONT_NAME.test(name)) throw new Error(`${label}名字里有不支持的符号`);
  return name;
}

// 一组字体设置（比如 {title:'', list:'微软雅黑'}）：只收 keys 里的，空 = 默认
function fontMap(input, keys, label = '字体') {
  if (input === undefined || input === null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error(`${label}设置无效`);
  return Object.fromEntries(keys.map(key => [key, fontName(input[key], label)]));
}

async function readAt(handle, position, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead < length) throw new Error('字体文件不完整');
  return buffer;
}
function decode(bytes, platform, encoding) {
  if (platform === 0 || platform === 3 && (encoding === 1 || encoding === 10 || encoding === 0)) {
    const swapped = Buffer.from(bytes); if (swapped.length % 2) return '';
    swapped.swap16(); return swapped.toString('utf16le');
  }
  if (platform === 1 && encoding === 0) return bytes.toString('latin1');
  return '';
}
// 一个字体（集合里的一个）在 offset 处：读表目录，找到 name 表，取出各种名字
async function readFace(handle, offset) {
  const head = await readAt(handle, offset, 12), tables = head.readUInt16BE(4);
  if (tables > 200) throw new Error('字体表太多');
  const dir = await readAt(handle, offset + 12, tables * 16);
  let name;
  for (let i = 0; i < tables; i++) if (dir.toString('latin1', i * 16, i * 16 + 4) === 'name') name = { at: dir.readUInt32BE(i * 16 + 8), length: dir.readUInt32BE(i * 16 + 12) };
  if (!name || name.length > 2 * 1024 * 1024) return null;
  const table = await readAt(handle, name.at, name.length);
  const count = table.readUInt16BE(2), strings = table.readUInt16BE(4), names = [];
  for (let i = 0; i < count && 6 + i * 12 + 12 <= table.length; i++) {
    const r = 6 + i * 12, platform = table.readUInt16BE(r), encoding = table.readUInt16BE(r + 2), language = table.readUInt16BE(r + 4), id = table.readUInt16BE(r + 6), length = table.readUInt16BE(r + 8), start = strings + table.readUInt16BE(r + 10);
    if (![1, 2, 16, 17].includes(id) || start + length > table.length) continue;
    const text = decode(table.subarray(start, start + length), platform, encoding).replace(/\u0000/g, '').trim();
    if (text) names.push({ id, platform, language, text });
  }
  const pick = (ids, langs) => {
    for (const id of ids) for (const lang of langs) {
      const found = names.find(n => n.id === id && (lang === null ? true : n.platform === 3 && n.language === lang));
      if (found) return found.text;
    }
    return '';
  };
  const family = pick([16, 1], [0x409, null]);
  if (!family) return null;
  const local = pick([16, 1], [0x804, 0x404, 0xc04, 0x1004, 0x411, 0x412]);
  return { family, local: local && local !== family ? local : '', style: pick([17, 2], [0x409, null]) || 'Regular' };
}
async function readFont(file) {
  const handle = await fs.open(file, 'r');
  try {
    const tag = (await readAt(handle, 0, 4)).toString('latin1');
    if (tag === 'ttcf') {
      const head = await readAt(handle, 0, 12), count = Math.min(head.readUInt32BE(8), 64);
      const offsets = await readAt(handle, 12, count * 4), faces = [];
      for (let i = 0; i < count; i++) { const face = await readFace(handle, offsets.readUInt32BE(i * 4)).catch(() => null); if (face) faces.push({ ...face, index: i }); }
      return faces;
    }
    const face = await readFace(handle, 0);
    return face ? [{ ...face, index: 0 }] : [];
  } finally { await handle.close(); }
}
const REGULAR = /^(regular|normal|book|roman|medium|常规|標準|标准)$/i;
// 扫一遍：同一个字体家族只留一条，代表文件选「常规」那个（没有就第一个）；竖排用的 @ 字体不要。
async function scanFonts(dirs = fontDirs()) {
  const families = new Map();
  let files = 0;
  for (const dir of dirs) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !EXT.test(entry.name) || ++files > MAX_FILES) continue;
      const file = path.join(dir, entry.name);
      let faces;
      try { faces = await readFont(file); } catch { continue; }
      for (const face of faces) {
        if (face.family.startsWith('@') || !FONT_NAME.test(face.family)) continue;
        const key = face.family.toLowerCase(), regular = REGULAR.test(face.style), old = families.get(key);
        if (old && (old.regular || !regular)) { if (!old.local && face.local && FONT_NAME.test(face.local)) old.local = face.local; continue; }
        families.set(key, { family: face.family, local: old?.local || (FONT_NAME.test(face.local) ? face.local : ''), file, index: face.index, regular });
      }
    }
  }
  return [...families.values()].map(f => ({ id: crypto.createHash('sha1').update(f.file.toLowerCase() + '#' + f.index).digest('hex').slice(0, 16), family: f.family, name: f.local || f.family, file: f.file, index: f.index }))
    // 有中文名的排前面（主播多半用中文字体），各自按名字排
    .sort((a, b) => Number(b.name !== b.family) - Number(a.name !== a.family) || a.name.localeCompare(b.name, 'zh-CN'));
}

// 控制台用：扫描结果缓存起来，点「刷新」才重扫；同一时间只扫一次。
class FontLibrary {
  constructor({ dirs = fontDirs(), scan = scanFonts } = {}) { this.dirs = dirs; this.scan = scan; this.list = null; this.running = null; }
  async fonts({ refresh = false } = {}) {
    if (this.list && !refresh) return this.list;
    if (!this.running) this.running = this.scan(this.dirs).then(list => { this.list = list; this.byId = new Map(list.map(f => [f.id, f])); return list; }).finally(() => { this.running = null; });
    return this.running;
  }
  async publicList(options) { return (await this.fonts(options)).map(({ id, family, name }) => ({ id, family, name })); }
  async file(id) {
    if (!/^[a-f0-9]{16}$/.test(id)) return null;
    await this.fonts();
    const font = this.byId.get(id);
    if (!font) return null;
    return { path: font.file, type: TYPES[path.extname(font.file).toLowerCase()] || 'application/octet-stream' };
  }
}

module.exports = { FontLibrary, scanFonts, readFont, fontDirs, fontName, fontMap, FONT_NAME };
