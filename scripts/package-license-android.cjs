// 打包「小萝卜授权助手」安卓版：npm run package:license-android → release/installer/小萝卜授权助手.apk
// 界面和电脑版共用 tools/license/ 的 index.html / app.js / app.css；手机上的签名逻辑在 tools/license/android/web/。
// 安卓签名钥匙放在 %USERPROFILE%\.xiaoluobo-release\license-android.*（第一次打包时生成；换了钥匙，手机上就装不上新版，要先卸载）。
// 安装包里不带任何密钥：授权私钥和腾讯云上传密钥都在手机上导入。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { LICENSE_FEATURES, POLICY_KEY, FEATURES_KEY } = require('../lib/license.cjs');
const { LICENSE_PUBLIC_KEY } = require('../lib/license-key.cjs');
const { UPDATE_BASE_URL } = require('../lib/updater.cjs');

const root = path.join(__dirname, '..');
const tool = path.join(root, 'tools', 'license');
const project = path.join(tool, 'android');
const assets = path.join(project, 'app', 'src', 'main', 'assets', 'web');
const { version } = JSON.parse(fs.readFileSync(path.join(tool, 'package.json'), 'utf8'));
const [major, minor, patch] = version.split('.').map(Number);
const versionCode = major * 10000 + minor * 100 + patch;

// 1. 界面文件（把「这台电脑」改成「这台手机」，挂上手机版的签名逻辑）
fs.rmSync(assets, { recursive: true, force: true });
fs.mkdirSync(assets, { recursive: true });
const phone = text => text
  .replace('导入后用系统加密存在这台电脑上', '先把它传到手机上（数据线，或微信发给自己），导入后用手机系统加密保存')
  .replace(/这台电脑/g, '这台手机');
let html = phone(fs.readFileSync(path.join(tool, 'index.html'), 'utf8'));
const hook = '<script src="app.js" defer></script>';
if (!html.includes(hook)) throw new Error('index.html 里找不到 app.js，没法挂手机版逻辑');
html = html.replace(hook, `<script src="config.js"></script>\n  <script src="license-core.js"></script>\n  <script src="license-sync.js"></script>\n  <script src="android-bridge.js"></script>\n  ${hook}`);
fs.writeFileSync(path.join(assets, 'index.html'), html);
fs.writeFileSync(path.join(assets, 'app.js'), phone(fs.readFileSync(path.join(tool, 'app.js'), 'utf8')));
fs.copyFileSync(path.join(tool, 'app.css'), path.join(assets, 'app.css'));
for (const file of ['license-core.js', 'android-bridge.js']) fs.copyFileSync(path.join(project, 'web', file), path.join(assets, file));
fs.copyFileSync(path.join(root, 'lib', 'license-sync.cjs'), path.join(assets, 'license-sync.js')); // 同步：电脑版和手机版共用
fs.writeFileSync(path.join(assets, 'config.js'), `window.XLB_CONFIG = ${JSON.stringify({ features: LICENSE_FEATURES, publicKey: LICENSE_PUBLIC_KEY, baseUrl: UPDATE_BASE_URL, policyKey: POLICY_KEY, featuresKey: FEATURES_KEY })};\n`);

// 2. 安卓签名钥匙（没有就生成一把，之后一直用它）
const secrets = path.join(os.homedir(), '.xiaoluobo-release');
const signing = path.join(secrets, 'license-android.properties');
const java = process.env.JAVA_HOME || path.join(os.homedir(), 'Android', 'jdk17');
if (!fs.existsSync(signing)) {
  fs.mkdirSync(secrets, { recursive: true });
  const store = path.join(secrets, 'license-android.jks'), password = crypto.randomBytes(18).toString('base64url');
  if (fs.existsSync(store)) throw new Error(`有 ${store} 但没有 license-android.properties，请找回密码文件，不要重新生成`);
  execFileSync(path.join(java, 'bin', 'keytool.exe'), ['-genkeypair', '-keystore', store, '-storetype', 'PKCS12', '-storepass', password, '-keypass', password,
    '-alias', 'xiaoluobo', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '36500', '-dname', 'CN=xiaoluobo, O=xiaoluobo, C=CN'], { stdio: 'inherit' });
  fs.writeFileSync(signing, `storeFile=${store.replace(/\\/g, '/')}\nstorePassword=${password}\nkeyAlias=xiaoluobo\nkeyPassword=${password}\n`, { mode: 0o600 });
  console.log('已生成安卓签名钥匙：' + store + '（请和授权私钥一起备份）');
}

// 3. gradle 打包（先离线，缺东西再联网）
const gradle = [process.env.GRADLE, path.join(os.homedir(), 'Android', 'gradle-8.7', 'bin', 'gradle.bat')].find(file => file && fs.existsSync(file));
if (!gradle) throw new Error('没找到 gradle（C:\\Users\\<你>\\Android\\gradle-8.7）');
const args = ['-p', project, 'assembleRelease', `-PxlbSigning=${signing}`, `-PxlbVersionName=${version}`, `-PxlbVersionCode=${versionCode}`, '--console=plain', '-q'];
const env = { ...process.env, JAVA_HOME: java, ANDROID_HOME: process.env.ANDROID_HOME || path.join(os.homedir(), 'Android', 'sdk') };
const run = extra => execFileSync('cmd.exe', ['/d', '/c', gradle, ...args, ...extra], { stdio: 'inherit', env });
try { run(['--offline']); } catch { console.log('离线打包没成功，联网再试一次…'); run([]); }

const apk = path.join(project, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const target = path.join(root, 'release', 'installer', '小萝卜授权助手.apk');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.copyFileSync(apk, target);
console.log(target);
