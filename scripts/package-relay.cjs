// 打包「外网扫码中转」服务器端：npm run package:relay → release/外网扫码中转/
// 一个文件夹，传到服务器上直接装（Windows 双击「安装.bat」）。里面没有任何密钥。
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..'), out = path.join(root, 'release', '外网扫码中转');
if (!path.resolve(out).startsWith(path.resolve(root, 'release') + path.sep)) throw new Error('打包路径无效');
// license.cjs 依赖 feature-switches / storage / updater / redeem
const LIB_FILES = ['license.cjs', 'license-key.cjs', 'updater.cjs', 'redeem.cjs', 'feature-switches.cjs', 'storage.cjs', 'update-key.cjs'];
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'lib'), { recursive: true });
fs.copyFileSync(path.join(root, 'relay', 'relay.cjs'), path.join(out, 'relay.cjs'));
for (const file of LIB_FILES) fs.copyFileSync(path.join(root, 'lib', file), path.join(out, 'lib', file));
fs.cpSync(path.join(root, 'node_modules', 'ws'), path.join(out, 'node_modules', 'ws'), { recursive: true });
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name: 'xiaoluobo-relay', version, private: true, main: 'relay.cjs', scripts: { start: 'node relay.cjs' }, engines: { node: '>=22' } }, null, 2) + '\n');
// Windows 服务器：带上 node.exe 和 caddy.exe（自动申请、续期 HTTPS 证书），服务器上不用另外装东西。
// caddy.exe 从官方发布页下载、核对过校验码后放在 %USERPROFILE%\\.xiaoluobo-release\\caddy\\caddy.exe。
for (const file of fs.readdirSync(path.join(root, 'relay', 'windows'))) fs.copyFileSync(path.join(root, 'relay', 'windows', file), path.join(out, file));
fs.copyFileSync(process.execPath, path.join(out, 'node.exe'));
const caddy = path.join(require('node:os').homedir(), '.xiaoluobo-release', 'caddy', 'caddy.exe');
if (fs.existsSync(caddy)) { fs.copyFileSync(caddy, path.join(out, 'caddy.exe')); fs.copyFileSync(path.join(path.dirname(caddy), 'LICENSE'), path.join(out, 'caddy-LICENSE.txt')); } else console.log('还没有 caddy.exe，这个包现在装不了：' + caddy);
console.log(out);
