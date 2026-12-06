// 打包「小萝卜机器人多开」（Windows）：npm run package:bot-manager
// 先按现在的代码打一遍控制台（npm run package，图片压缩那些都在里面），再拿那个文件夹改成多开程序：
//   程序入口换成 tools/bot-manager，带上 bot-server.cjs；每个账号就是用自带的 Node 跑一个 bot-server。
// 输出 release/小萝卜机器人多开/（免安装）+ release/installer/小萝卜机器人多开-vX.Y.Z-Setup.exe
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const name = '小萝卜机器人多开';
const { version } = JSON.parse(fsSync.readFileSync(path.join(root, 'package.json'), 'utf8'));
const consoleBuild = path.join(root, 'release', `小萝卜游戏控制台-v${version}`);
const output = path.join(root, 'release', name);
const MANAGER_FILES = ['main.cjs', 'preload.cjs', 'index.html', 'app.js', 'app.css'];

(async () => {
  if (!process.argv.includes('--skip-console')) execFileSync(process.execPath, [path.join(__dirname, 'package.cjs')], { stdio: 'inherit' });
  if (!fsSync.existsSync(path.join(consoleBuild, '小萝卜游戏控制台.exe'))) throw new Error(`没有 ${consoleBuild}，先运行 npm run package`);
  if (!path.resolve(output).startsWith(path.resolve(root, 'release') + path.sep)) throw new Error('打包路径无效');
  await fs.rm(output, { recursive: true, force: true });
  await fs.cp(consoleBuild, output, { recursive: true });
  await fs.rename(path.join(output, '小萝卜游戏控制台.exe'), path.join(output, `${name}.exe`));
  await fs.rm(path.join(output, '使用说明.md'), { force: true });
  const app = path.join(output, 'resources', 'app');
  for (const file of ['desktop.cjs', 'overtime-preload.cjs']) await fs.rm(path.join(app, file), { force: true });
  await fs.copyFile(path.join(root, 'bot-server.cjs'), path.join(app, 'bot-server.cjs'));
  await fs.mkdir(path.join(app, 'bot-manager'), { recursive: true });
  for (const file of MANAGER_FILES) await fs.copyFile(path.join(root, 'tools', 'bot-manager', file), path.join(app, 'bot-manager', file));
  // 版本号跟控制台走（设置页、诊断日志里显示的版本就是控制台代码的版本）。
  await fs.writeFile(path.join(app, 'package.json'), JSON.stringify({ name: 'xiaoluobo-bot-manager', productName: name, version, private: true, main: 'bot-manager/main.cjs', dependencies: { qrcode: '^1.5.4', ws: '^8.22.0' } }, null, 2));
  await fs.writeFile(path.join(root, 'release', 'bot-manager-version.iss'), `#define BotManagerVersion "${version}"\n`);
  console.log(path.join(output, `${name}.exe`));
  const iscc = [process.env.ISCC, path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'), path.join(process.env['ProgramFiles(x86)'] || '', 'Inno Setup 6', 'ISCC.exe')].find(file => file && fsSync.existsSync(file));
  if (!iscc) return console.log('没找到 Inno Setup，只生成了免安装文件夹');
  execFileSync(iscc, ['/Q', path.join(__dirname, 'bot-manager.iss')], { stdio: 'inherit' });
  console.log(path.join(root, 'release', 'installer', `${name}-v${version}-Setup.exe`));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
