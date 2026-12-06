// 生成「云端授权钥匙」（只需运行一次）：npm run redeem:keygen
// 兑换码云函数用它签激活码。和授权助手那把分开：云端万一泄露，只换这一把（控制台发新版不再认它），手签的授权不受影响。
// 私钥放在本机 %USERPROFILE%\.xiaoluobo-release\license-cloud-key.pem，打包云函数时（npm run package:redeem-cloud）会用到。
// 公钥写进 lib/license-key.cjs 的 LICENSE_CLOUD_PUBLIC_KEY，控制台下一版起认它签的激活码。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { writeKeyFile } = require('./license-key-file.cjs');

const dir = path.join(os.homedir(), '.xiaoluobo-release');
const keyFile = path.join(dir, 'license-cloud-key.pem');
fs.mkdirSync(dir, { recursive: true });
if (fs.existsSync(keyFile) && !process.argv.includes('--force')) {
  console.log(`已经有云端授权钥匙：${keyFile}（要换新的加 --force；换了以后控制台要发新版才认新钥匙，旧钥匙签的激活码在新版里会失效）`);
} else {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(`已生成云端授权钥匙：${keyFile}`);
}
const cloud = crypto.createPublicKey(fs.readFileSync(keyFile)).export({ type: 'spki', format: 'der' }).toString('base64');
console.log(`公钥已写入 ${path.relative(process.cwd(), writeKeyFile({ cloud }))}`);
