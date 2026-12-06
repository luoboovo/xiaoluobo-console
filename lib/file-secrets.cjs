const fs = require('node:fs/promises');
const crypto = require('node:crypto');

// 服务器版（没有 Electron 的系统凭证加密）用的登录凭证保存：AES-256-GCM 加密成一个文件。
// 密钥放在所有账号数据的上一级（keyFile），只给当前用户读；也可以用环境变量 XLB_SECRET_KEY（64 位十六进制）指定。
// 只拷走某个账号的数据文件夹时，没有密钥打不开里面的登录信息。
const MAGIC = Buffer.from('XLB1');

async function loadKey(keyFile, envKey = process.env.XLB_SECRET_KEY) {
  if (envKey) {
    if (!/^[0-9a-f]{64}$/i.test(envKey)) throw new Error('XLB_SECRET_KEY 要是 64 位十六进制');
    return Buffer.from(envKey, 'hex');
  }
  try {
    const key = Buffer.from((await fs.readFile(keyFile, 'utf8')).trim(), 'hex');
    if (key.length !== 32) throw new Error(`密钥文件 ${keyFile} 内容不对`);
    return key;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const key = crypto.randomBytes(32);
  // wx：两个账号同时第一次启动时只有一个能写成功，另一个读它写好的。
  try { await fs.writeFile(keyFile, key.toString('hex') + '\n', { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code === 'EEXIST') return loadKey(keyFile, envKey); throw error; }
  return key;
}

function createFileSecrets({ file, keyFile, envKey }) {
  let keyPromise;
  const key = () => (keyPromise ||= loadKey(keyFile, envKey));
  return {
    async load() {
      let raw;
      try { raw = await fs.readFile(file); }
      catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
      try {
        if (raw.length < 32 || !raw.subarray(0, 4).equals(MAGIC)) throw new Error('bad header');
        const decipher = crypto.createDecipheriv('aes-256-gcm', await key(), raw.subarray(4, 16));
        decipher.setAuthTag(raw.subarray(16, 32));
        return JSON.parse(Buffer.concat([decipher.update(raw.subarray(32)), decipher.final()]).toString('utf8'));
      } catch {
        throw new Error('登录凭证文件打不开（密钥不对或文件损坏），原文件已保留');
      }
    },
    async save(data) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', await key(), iv);
      const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
      const temp = `${file}.tmp`;
      await fs.writeFile(temp, Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]), { mode: 0o600 });
      await fs.rename(temp, file);
    },
  };
}

module.exports = { createFileSecrets, loadKey };
