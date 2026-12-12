const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Windows 上杀毒软件、索引服务会短暂占着刚写的文件，改名被拒（EPERM）：等一下再试，大约 1 秒还不行才报错
async function replace(temp, file) {
  for (let wait = 20; ; wait *= 2) {
    try { return await fs.rename(temp, file); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || wait > 640) throw error;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

async function atomicJson(file, data, { compact = false } = {}) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, compact ? JSON.stringify(data) : JSON.stringify(data, null, 2));
    await replace(temp, file);
  } catch (error) {
    // A failed write must not leave half-written temp files next to the save.
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(`无法读取 ${path.basename(file)}，原文件已保留`);
  }
}

module.exports = { atomicJson, readJson };
