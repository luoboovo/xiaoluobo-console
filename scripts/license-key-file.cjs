// 写 lib/license-key.cjs：授权助手那把公钥 + 云端兑换那把公钥。只改给出的那把，另一把保留。
const fs = require('node:fs');
const path = require('node:path');

const target = path.join(__dirname, '..', 'lib', 'license-key.cjs');
function writeKeyFile({ main, cloud } = {}) {
  let current = {};
  try { delete require.cache[require.resolve(target)]; current = require(target); } catch {}
  const keys = { main: main || current.LICENSE_PUBLIC_KEY || '', cloud: cloud ?? current.LICENSE_CLOUD_PUBLIC_KEY ?? '' };
  fs.writeFileSync(target, [
    '// 授权签名公钥。控制台只认用对应私钥签的激活码和收费清单。',
    '// LICENSE_PUBLIC_KEY：授权助手那把（scripts/license-keygen.cjs 生成），激活码 + 收费清单 + 功能列表。',
    '// LICENSE_CLOUD_PUBLIC_KEY：兑换码云函数那把（scripts/redeem-keygen.cjs 生成），只认激活码。',
    `module.exports = { LICENSE_PUBLIC_KEY: '${keys.main}', LICENSE_CLOUD_PUBLIC_KEY: '${keys.cloud}' };`, '',
  ].join('\n'));
  return target;
}
module.exports = { writeKeyFile };
