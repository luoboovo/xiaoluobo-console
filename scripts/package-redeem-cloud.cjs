// 打包兑换码云函数：npm run package:redeem-cloud [-- --out 目录]
// 生成「兑换码云函数」文件夹：redeem-cloud.zip（传到腾讯云云函数）+ 部署说明.txt + 环境变量（保密）.txt。
// 云端授权钥匙在 %USERPROFILE%\.xiaoluobo-release\license-cloud-key.pem（没有先跑 npm run redeem:keygen）。
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { LICENSE_CLOUD_PUBLIC_KEY } = require('../lib/license-key.cjs');

const root = path.join(__dirname, '..');
const outArg = process.argv.indexOf('--out');
const out = path.join(outArg > 0 ? process.argv[outArg + 1] : path.join(root, 'release', 'installer'), '兑换码云函数');

// —— 一个很小的 zip 写入器（云函数要 scf_bootstrap 有执行权限，所以自己写 Unix 权限位）——
function zip(entries) {
  const files = [], central = [];
  let offset = 0;
  const dosTime = (() => { const d = new Date(); return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; })();
  for (const { name, data, mode = 0o644 } of entries) {
    const raw = Buffer.from(data), packed = zlib.deflateRawSync(raw), crc = zlib.crc32(raw), fileName = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime.time, 10); local.writeUInt16LE(dosTime.date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(fileName.length, 26); local.writeUInt16LE(0, 28);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE((3 << 8) | 20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(0x0800, 8); head.writeUInt16LE(8, 10);
    head.writeUInt16LE(dosTime.time, 12); head.writeUInt16LE(dosTime.date, 14); head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(packed.length, 20); head.writeUInt32LE(raw.length, 24); head.writeUInt16LE(fileName.length, 28);
    head.writeUInt32LE(((0o100000 | mode) << 16) >>> 0, 38); head.writeUInt32LE(offset, 42);
    files.push(local, fileName, packed); central.push(head, fileName);
    offset += local.length + fileName.length + packed.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, dir, end]);
}

const keyFile = path.join(os.homedir(), '.xiaoluobo-release', 'license-cloud-key.pem');
if (!fs.existsSync(keyFile)) throw new Error(`没有云端授权钥匙：${keyFile}，先运行 npm run redeem:keygen`);
const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile));
const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
if (publicKey !== LICENSE_CLOUD_PUBLIC_KEY) throw new Error('云端授权钥匙和 lib/license-key.cjs 里的 LICENSE_CLOUD_PUBLIC_KEY 对不上（重新跑过 redeem:keygen --force？）');
const keyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');

const read = file => fs.readFileSync(path.join(root, file));
const bootstrap = '#!/bin/bash\n# 腾讯云 Web 函数的启动脚本：用云函数里装的最新 Node 启动，监听 9000 端口。\nNODE=$(ls -d /var/lang/node*/bin/node 2>/dev/null | sort -V | tail -n 1)\nexec "${NODE:-node}" index.cjs\n';
const archive = zip([
  { name: 'scf_bootstrap', data: bootstrap, mode: 0o755 },
  { name: 'index.cjs', data: read('cloud/redeem/index.cjs') },
  { name: 'package.json', data: JSON.stringify({ name: 'xiaoluobo-redeem', private: true, main: 'index.cjs' }, null, 2) + '\n' },
  { name: 'lib/redeem.cjs', data: read('lib/redeem.cjs') },
  { name: 'lib/cos.cjs', data: read('lib/cos.cjs') },
  { name: 'lib/updater.cjs', data: read('lib/updater.cjs') },
]);

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'redeem-cloud.zip'), archive);
fs.writeFileSync(path.join(out, '环境变量（保密）.txt'), [
  '兑换码云函数的环境变量。这个文件里有云端授权钥匙，谁拿到谁就能签激活码：',
  '填进腾讯云以后就删掉这个文件，不要发给别人、不要传网盘。',
  '',
  'LICENSE_CLOUD_KEY',
  keyBase64,
  '',
  'COS_SECRET_ID',
  '（填发版助手 / 授权助手里用的那个 SecretId，AKID 开头）',
  '',
  'COS_SECRET_KEY',
  '（填对应的 SecretKey）',
  '',
].join('\r\n'));
fs.copyFileSync(path.join(root, 'cloud', 'redeem', '部署说明.txt'), path.join(out, '部署说明.txt'));
console.log(`已生成：${out}`);
console.log(`  redeem-cloud.zip ${archive.length} 字节`);
