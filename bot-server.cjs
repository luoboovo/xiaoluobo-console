// 服务器版：不带 Electron，一个账号一个进程，只开在服务器本机（127.0.0.1），用 SSH 隧道在自己电脑上管理。
// Windows 服务器上也可以用「小萝卜机器人多开」（tools/bot-manager）在桌面上管理，它就是一个个这样的进程。
//   node bot-server.cjs --profile bot1 --port 3201 [--data-root /srv/xiaoluobo]
// 每个账号的数据在 <data-root>/<profile>/，登录凭证加密保存；密钥在 <data-root>/.secret-key（所有账号共用）。
const path = require('node:path');
const fs = require('node:fs');
const { startServer } = require('./server.cjs');
const { createDiagnostics } = require('./lib/diagnostics.cjs');
const { createFileSecrets } = require('./lib/file-secrets.cjs');

function parseArgs(argv, env = process.env) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m) throw new Error(`看不懂的参数：${argv[i]}`);
    args[m[1]] = m[2] ?? argv[++i];
  }
  const profile = String(args.profile || env.XLB_PROFILE || '');
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(profile)) throw new Error('--profile 要填账号名（英文字母、数字、- 或 _，最多 32 个字）');
  const port = Number(args.port || env.XLB_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port 要填 1024～65535 的端口');
  const root = path.resolve(args['data-root'] || env.XLB_DATA_ROOT || path.join(__dirname, 'profiles'));
  return { profile, port, root, dataDir: path.join(root, profile) };
}

async function startBot({ profile, port, root, dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const diagnostics = createDiagnostics(dataDir);
  const secrets = createFileSecrets({ file: path.join(dataDir, 'credentials.enc'), keyFile: path.join(root, '.secret-key') });
  try {
    // 服务器上没有电脑在放的歌，CD 唱片机不读。
    const runtime = await startServer({ dataDir, secrets, diagnostics, port, autoSyncGifts: true, licenseOnline: true, nowPlaying: false });
    console.log(`[${profile}] 小萝卜机器人已启动：${runtime.url}（数据：${dataDir}）`);
    return { runtime, diagnostics };
  } catch (error) {
    diagnostics.log('error', 'startup.failed', { error });
    await diagnostics.close();
    throw error;
  }
}

if (require.main === module) {
  let options;
  try { options = parseArgs(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exit(2); }
  startBot(options).then(({ runtime, diagnostics }) => {
    let stopping = false;
    const stop = async () => {
      if (stopping) return; stopping = true;
      try { await runtime.close(); } finally { await diagnostics.close(); process.exit(0); }
    };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    // 由「小萝卜机器人多开」带起来时：它发 stop 就好好收尾；它自己没了（崩溃、被结束）也跟着退，不留占着端口的进程。
    if (process.send) { process.on('message', message => { if (message === 'stop') stop(); }); process.once('disconnect', stop); process.send('ready'); }
  }).catch(error => { console.error(`[${options.profile}] 启动失败：${error.message}`); process.exitCode = 1; });
}

module.exports = { parseArgs, startBot };
