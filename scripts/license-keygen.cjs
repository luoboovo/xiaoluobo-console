// 生成授权用的签名钥匙（只需运行一次）：npm run license:keygen
// 私钥放在本机 %USERPROFILE%\.xiaoluobo-release\license-signing-key.pem，导入「小萝卜授权助手」后用来签激活码和收费清单。
// 公钥写进 lib/license-key.cjs 打进控制台。私钥丢了，已经卖出去的授权还能用，但再也签不了新的——请另外备份一份。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const dir = path.join(os.homedir(), '.xiaoluobo-release');
const keyFile = path.join(dir, 'license-signing-key.pem');
const target = path.join(__dirname, '..', 'lib', 'license-key.cjs');
fs.mkdirSync(dir, { recursive: true });
if (fs.existsSync(keyFile) && !process.argv.includes('--force')) {
  console.log(`已经有授权私钥：${keyFile}（要换新的加 --force，换了以后所有已签的激活码都会失效）`);
} else {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(`已生成授权私钥：${keyFile}`);
}
const publicKey = crypto.createPublicKey(fs.readFileSync(keyFile)).export({ type: 'spki', format: 'der' }).toString('base64');
fs.writeFileSync(target, `// 授权签名公钥（由 scripts/license-keygen.cjs 生成）。控制台只认用对应私钥签的激活码和收费清单。\nmodule.exports = { LICENSE_PUBLIC_KEY: '${publicKey}' };\n`);
console.log(`公钥已写入 ${path.relative(process.cwd(), target)}`);
