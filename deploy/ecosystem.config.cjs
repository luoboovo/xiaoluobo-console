// pm2 配置：按 <数据目录>/accounts.json 里的账号，一个账号一个进程。
// accounts.json 由 deploy/xlb.sh add / remove 维护，格式：{ "accounts": [ { "name": "bot1", "port": 3201 } ] }
const fs = require('node:fs');
const path = require('node:path');

const root = process.env.XLB_DATA_ROOT || '/srv/xiaoluobo';
let accounts = [];
try { accounts = JSON.parse(fs.readFileSync(path.join(root, 'accounts.json'), 'utf8')).accounts || []; } catch {}

module.exports = {
  apps: accounts.map(({ name, port }) => ({
    name: `xlb-${name}`,
    script: path.join(__dirname, '..', 'bot-server.cjs'),
    args: ['--profile', name, '--port', String(port), '--data-root', root],
    cwd: path.join(__dirname, '..'),
    env: { NODE_ENV: 'production', TZ: 'Asia/Shanghai' },
    max_memory_restart: '600M',
    restart_delay: 5000,
    exp_backoff_restart_delay: 2000,
    kill_timeout: 15000,
    time: true,
  })),
};
