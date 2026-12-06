// 兑换码云函数（腾讯云云函数 · Web 函数，Node.js 18 及以上）。
// 打包：npm run package:redeem-cloud → release/installer/兑换码云函数/（里面有部署说明）。
//
// POST /redeem { code, machine } → { ok, license, features, expires }  控制台「兑换并激活」和网站兑换页用
// POST /check  { code }          → { ok, info }                         授权助手「查兑换码」用
// GET  /                          → { ok, service }                      看看活着没
//
// 环境变量：
//   LICENSE_CLOUD_KEY   云端授权钥匙（私钥 PEM 去掉头尾和换行后的那一串 base64，打包时写在「环境变量（保密）.txt」里）
//   COS_SECRET_ID / COS_SECRET_KEY   读写兑换记录用的腾讯云密钥（可以用发版的 xiaoluobo-uploader）；
//                                    不填就用云函数「运行角色」给的临时密钥（TENCENTCLOUD_SECRETID 等）
//   COS_HOST            存兑换记录的存储桶域名，不填就是放更新包的那个
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const lib = name => { try { return require(`./lib/${name}`); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; return require(`../../lib/${name}`); } };
const R = lib('redeem.cjs');
const { cosAuthorization } = lib('cos.cjs');
const { UPDATE_BASE_URL } = lib('updater.cjs');

const MAX_BODY = 4096;

// —— 腾讯云 COS 上的兑换记录 ——
function cosStore({ host = new URL(UPDATE_BASE_URL).host, credentials, transport = https } = {}) {
  function request(method, key, { body, headers: extra = {} } = {}) {
    const { secretId, secretKey, token } = credentials();
    const pathname = '/' + key;
    const headers = { host, ...(body != null ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {}), ...extra };
    if (token) headers['x-cos-security-token'] = token;
    const signed = { ...headers };
    headers['cache-control'] = 'no-cache, max-age=0';
    headers.authorization = cosAuthorization({ secretId, secretKey, method, pathname, headers: signed });
    return new Promise((resolve, reject) => {
      const req = transport.request({ host, path: pathname, method, headers }, res => {
        let text = ''; res.setEncoding('utf8'); res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      });
      req.setTimeout(15000, () => req.destroy(new Error('读写兑换记录超时')));
      req.on('error', reject);
      req.end(body);
    });
  }
  async function getJson(key) {
    const result = await request('GET', key);
    if (result.status === 404) return null;
    if (result.status !== 200) throw Object.assign(new Error(`读兑换记录失败（${result.status}）`), { code: 'STORE' });
    try { return JSON.parse(result.text); } catch { throw Object.assign(new Error('兑换记录坏了'), { code: 'STORE' }); }
  }
  return {
    getBatch: id => getJson(R.batchKey(id)),
    getUsed: key => getJson(key),
    async putUsed(key, record, { exclusive }) {
      const result = await request('PUT', key, { body: JSON.stringify(record), headers: exclusive ? { 'x-cos-forbid-overwrite': 'true' } : {} });
      if (result.status === 409) throw Object.assign(new Error('已经被用过了'), { code: 'EXISTS' });
      if (result.status !== 200) throw Object.assign(new Error(`写兑换记录失败（${result.status}）`), { code: 'STORE' });
    },
  };
}
function envCredentials(env = process.env) {
  return () => env.COS_SECRET_ID
    ? { secretId: env.COS_SECRET_ID, secretKey: env.COS_SECRET_KEY }
    : { secretId: env.TENCENTCLOUD_SECRETID, secretKey: env.TENCENTCLOUD_SECRETKEY, token: env.TENCENTCLOUD_SESSIONTOKEN };
}
// 环境变量里的钥匙：只有 base64 那一串（网页上填环境变量容易把换行弄丢），也兼容整段 PEM。
function readKey(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('没有设置 LICENSE_CLOUD_KEY');
  return raw.includes('BEGIN') ? crypto.createPrivateKey(raw) : crypto.createPrivateKey({ key: Buffer.from(raw.replace(/\s+/g, ''), 'base64'), format: 'der', type: 'pkcs8' });
}

// —— HTTP ——
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' };
// 客户能看懂、该告诉他的错误原样给；其他（读写记录失败等）只说「稍后再试」，细节写日志。
const PUBLIC_ERRORS = new Set(['BAD_REQUEST', 'NOT_FOUND', 'USED', 'DISABLED', 'EXPIRED', 'BUSY']);
function createHandler({ store, privateKey, now = Date.now, log = console }) {
  return async function handle(method, pathname, body) {
    if (method === 'OPTIONS') return { status: 204, json: null };
    if (method === 'GET' && (pathname === '/' || pathname === '')) return { status: 200, json: { ok: true, service: 'xiaoluobo-redeem' } };
    if (method !== 'POST' || !['/redeem', '/check'].includes(pathname)) return { status: 404, json: { ok: false, error: '没有这个地址' } };
    let input;
    try { input = JSON.parse(body || '{}'); } catch { return { status: 400, json: { ok: false, error: '请求格式不对' } }; }
    try {
      if (pathname === '/check') return { status: 200, json: { ok: true, info: await R.inspect({ code: input.code, store }) } };
      const result = await R.redeem({ code: input.code, machine: input.machine, store, privateKey: privateKey(), now: now() });
      log.info?.(`redeem ${result.id} ${result.machine} ${result.again ? 'again' : 'new'}`);
      return { status: 200, json: { ok: true, license: result.license, features: result.features, expires: result.expires, again: result.again } };
    } catch (error) {
      if (PUBLIC_ERRORS.has(error.code)) return { status: 400, json: { ok: false, code: error.code, error: error.message } };
      log.error?.('redeem failed', error);
      return { status: 500, json: { ok: false, error: '兑换服务出了点问题，请稍后再试' } };
    }
  };
}
function createServer(handle) {
  return http.createServer((req, res) => {
    const send = ({ status, json }) => { res.writeHead(status, { ...CORS, ...(json ? { 'content-type': 'application/json; charset=utf-8' } : {}) }); res.end(json ? JSON.stringify(json) : undefined); };
    let body = '', size = 0;
    req.setEncoding('utf8');
    req.on('data', chunk => { size += Buffer.byteLength(chunk); if (size > MAX_BODY) { send({ status: 413, json: { ok: false, error: '内容太长' } }); req.destroy(); } else body += chunk; });
    req.on('end', () => { if (size > MAX_BODY) return; handle(req.method, new URL(req.url, 'http://x').pathname.replace(/\/+$/, '') || '/', body).then(send, () => send({ status: 500, json: { ok: false, error: '兑换服务出了点问题' } })); });
  });
}

if (require.main === module) {
  let key = null;
  const handle = createHandler({ store: cosStore({ host: process.env.COS_HOST || undefined, credentials: envCredentials() }), privateKey: () => key ||= readKey(process.env.LICENSE_CLOUD_KEY) });
  // 腾讯云 Web 函数固定监听 9000 端口。
  createServer(handle).listen(Number(process.env.PORT) || 9000, () => console.log('xiaoluobo-redeem ready'));
}

module.exports = { cosStore, envCredentials, readKey, createHandler, createServer };
