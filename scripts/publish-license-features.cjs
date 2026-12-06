// 把「能授权的功能列表」签名后传到腾讯云（license-features.json）：npm run license:features
// 授权助手启动时读这个列表，以后控制台加了新功能，发版时跑一下这个，授权助手就能勾新功能，不用重装。
//   用 %USERPROFILE%\.xiaoluobo-release\license-signing-key.pem 签名，cos.json 上传；云上和现在一样就不传。
//   --dry-run 只打印要传的列表。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const L = require('../lib/license.cjs');
const { LICENSE_PUBLIC_KEY } = require('../lib/license-key.cjs');
const { putObject } = require('../lib/cos.cjs');
const { UPDATE_BASE_URL } = require('../lib/updater.cjs');

const root = path.join(__dirname, '..');
const secretDir = path.join(os.homedir(), '.xiaoluobo-release');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function online() {
  const response = await fetch(`${UPDATE_BASE_URL}/${L.FEATURES_KEY}?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`读云上功能列表失败：${response.status}`);
  return L.verifyFeatureList(await response.json(), LICENSE_PUBLIC_KEY);
}

async function main() {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const features = L.LICENSE_FEATURES.map(({ id, name, hint, group }) => ({ id, name, ...(hint ? { hint } : {}), group }));
  const current = await online();
  console.log(`功能列表：${features.length} 个（控制台 v${version}）`);
  if (current && same(current.features, features)) return console.log(`云上已经是这份（v${current.version}），不用传`);
  if (current) {
    const old = new Set(current.features.map(f => f.id)), now = new Set(features.map(f => f.id));
    const added = features.filter(f => !old.has(f.id)).map(f => f.name), removed = current.features.filter(f => !now.has(f.id)).map(f => f.name);
    console.log(`  新增：${added.join('、') || '无'}；去掉：${removed.join('、') || '无'}${!added.length && !removed.length ? '（只改了名字或说明）' : ''}`);
  }
  if (process.argv.includes('--dry-run')) return console.log('--dry-run：没有上传');
  const keyFile = path.join(secretDir, 'license-signing-key.pem');
  if (!fs.existsSync(keyFile)) throw new Error(`没找到授权私钥 ${keyFile}`);
  const saved = JSON.parse(fs.readFileSync(path.join(secretDir, 'cos.json'), 'utf8'));
  const credentials = { secretId: process.env.COS_SECRET_ID || saved.SecretId, secretKey: process.env.COS_SECRET_KEY || saved.SecretKey };
  const list = { app: 'xiaoluobo-license-features', version, updated: Math.max(Date.now(), (current?.updated || 0) + 1), features };
  const document = L.signFeatureList(list, fs.readFileSync(keyFile, 'utf8'));
  L.verifyFeatureList(document, LICENSE_PUBLIC_KEY); // 私钥和控制台里的公钥不是一对就别传
  await putObject(credentials, L.FEATURES_KEY, { body: JSON.stringify(document), contentType: 'application/json' });
  const check = await online();
  if (!check || check.updated !== list.updated) throw new Error('上传了，但回读核对没对上，请稍后再跑一次看看');
  console.log(`已上传 ${L.FEATURES_KEY}（v${version}，${features.length} 个功能），授权助手下次打开或点刷新就能看到`);
}

main().catch(error => { console.error(error.message); process.exit(1); });
