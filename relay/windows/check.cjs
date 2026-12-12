// 安装时用：连本机的 443，按正式域名核对 HTTPS 证书，再看中转程序有没有回应。成功退出码 0。
//   node check.cjs play.example.com [端口]
const https = require('node:https');
const [domain, port = '443'] = process.argv.slice(2);
const fail = error => { console.error(error.code || error.message); process.exit(1); };
https.get({ host: '127.0.0.1', port: Number(port), servername: domain, path: '/healthz', headers: { host: domain }, timeout: 8000, agent: false }, res => {
  let text = ''; res.setEncoding('utf8'); res.on('data', part => { text += part; });
  res.on('end', () => { if (res.statusCode === 200 && text.includes('xiaoluobo-relay')) process.exit(0); fail(new Error(`HTTP ${res.statusCode}`)); });
}).on('timeout', function () { this.destroy(new Error('timeout')); }).on('error', fail);
