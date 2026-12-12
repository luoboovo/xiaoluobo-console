// Windows 服务器上的启动入口（由计划任务「XiaoluoboRelay」开机运行）：跑中转程序，并看着 Caddy（管 HTTPS 证书）。
// 设置在 config.json：{ "domain": "play.example.com" }。日志在 logs/，超过 5 MB 换新文件，只留上一份。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname, logs = path.join(root, 'logs');
fs.mkdirSync(logs, { recursive: true });
function logger(name) {
  const file = path.join(logs, name);
  return text => {
    try {
      if ((fs.statSync(file, { throwIfNoEntry: false })?.size || 0) > 5 << 20) fs.renameSync(file, file + '.old');
      fs.appendFileSync(file, text);
    } catch {}
  };
}
const write = logger('relay.log'), caddyLog = logger('caddy.log');
const log = (event, data = {}) => write(`${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`);

const { domain } = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8').replace(/^﻿/, ''));
if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) { log('bad-domain', { domain }); process.exit(2); }

const { startFromEnv } = require('./relay.cjs');
let caddy = null, stopping = false, wait = 2000;
function startCaddy() {
  const since = Date.now();
  caddy = spawn(path.join(root, 'caddy.exe'), ['run', '--config', path.join(root, 'Caddyfile'), '--adapter', 'caddyfile'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, XLB_DOMAIN: domain, XLB_CADDY_DATA: path.join(root, 'caddy-data').replace(/\\/g, '/'), XDG_CONFIG_HOME: path.join(root, 'caddy-data'), XDG_DATA_HOME: path.join(root, 'caddy-data') },
  });
  caddy.stdout.on('data', caddyLog); caddy.stderr.on('data', caddyLog);
  caddy.on('error', error => log('caddy-error', { message: error.message }));
  caddy.on('close', code => {
    if (stopping) return;
    wait = Date.now() - since > 60000 ? 2000 : Math.min(60000, wait * 2);
    log('caddy-exit', { code, retryMs: wait }); setTimeout(startCaddy, wait);
  });
}
function stop() { if (stopping) return; stopping = true; caddy?.kill(); process.exit(0); }
process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('exit', () => caddy?.kill());
process.on('uncaughtException', error => { log('crash', { message: error.stack }); process.exit(1); });

startFromEnv({ RELAY_BASE: `https://${domain}`, RELAY_PORT: '3390', RELAY_HOST: '127.0.0.1', RELAY_DATA: path.join(root, 'data'), RELAY_TRUST_PROXY: '1' }, log)
  .then(port => { log('started', { domain, port }); startCaddy(); })
  .catch(error => { log('start-failed', { message: error.message }); process.exit(1); });
