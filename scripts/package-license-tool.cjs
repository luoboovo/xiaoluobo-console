// 打包「小萝卜授权助手」（只做 Windows 版）：npm run package:license-tool
// 输出 release/小萝卜授权助手/（免安装）+ release/installer/小萝卜授权助手-Setup.exe
// 安装包里不带任何密钥：授权私钥和腾讯云上传密钥都在授权助手里导入。
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const name = '小萝卜授权助手';
const tool = path.join(root, 'tools', 'license');
const installerDir = path.join(root, 'release', 'installer');
const APP_FILES = ['package.json', 'main.cjs', 'preload.cjs', 'index.html', 'app.js', 'app.css', 'icon.ico'];
// 授权助手用到的控制台模块（license.cjs 依赖 feature-switches / storage / updater）。
const LIB_FILES = ['license.cjs', 'license-key.cjs', 'redeem.cjs', 'license-sync.cjs', 'cos.cjs', 'updater.cjs', 'feature-switches.cjs', 'storage.cjs', 'update-key.cjs'];
const { version } = JSON.parse(fsSync.readFileSync(path.join(tool, 'package.json'), 'utf8'));

async function windows() {
  const output = path.join(root, 'release', name);
  if (!path.resolve(output).startsWith(path.resolve(root, 'release') + path.sep)) throw new Error('打包路径无效');
  await fs.rm(output, { recursive: true, force: true });
  const runtime = path.join(root, 'node_modules', 'electron', 'dist'), locales = new Set(['zh-CN.pak', 'en-US.pak']);
  await fs.cp(runtime, output, { recursive: true, filter: source => path.dirname(source) !== path.join(runtime, 'locales') || locales.has(path.basename(source)) });
  const executable = path.join(output, `${name}.exe`);
  await fs.rename(path.join(output, 'electron.exe'), executable);
  await fs.rm(path.join(output, 'resources', 'default_app.asar'), { force: true });
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'set-app-icon.ps1'), '-Executable', executable, '-Icon', path.join(root, 'public', 'app-icon.ico')], { windowsHide: true, stdio: 'inherit' });
  const app = path.join(output, 'resources', 'app');
  await fs.mkdir(path.join(app, 'lib'), { recursive: true });
  for (const file of APP_FILES) await fs.copyFile(path.join(tool, file), path.join(app, file));
  for (const file of LIB_FILES) await fs.copyFile(path.join(root, 'lib', file), path.join(app, 'lib', file));
  await fs.writeFile(path.join(root, 'release', 'license-tool-version.iss'), `#define LicenseToolVersion "${version}"\n`);
  console.log(executable);
  const iscc = [process.env.ISCC, path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'), path.join(process.env['ProgramFiles(x86)'] || '', 'Inno Setup 6', 'ISCC.exe')].find(file => file && fsSync.existsSync(file));
  if (!iscc) return console.log('没找到 Inno Setup，只生成了免安装文件夹');
  execFileSync(iscc, ['/Q', path.join(__dirname, 'license-tool.iss')], { stdio: 'inherit' });
  console.log(path.join(installerDir, `${name}-Setup.exe`));
}

windows().catch(error => { console.error(error.message); process.exitCode = 1; });
