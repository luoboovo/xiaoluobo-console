// 授权签名公钥。控制台只认用对应私钥签的激活码和收费清单。
// LICENSE_PUBLIC_KEY：授权助手那把（scripts/license-keygen.cjs 生成），激活码 + 收费清单 + 功能列表。
// LICENSE_CLOUD_PUBLIC_KEY：兑换码云函数那把（scripts/redeem-keygen.cjs 生成），只认激活码。
module.exports = { LICENSE_PUBLIC_KEY: 'MCowBQYDK2VwAyEAW3JgndnOkUHopzvPTI6AgMvcg/zFat/gsxRdgEevvts=', LICENSE_CLOUD_PUBLIC_KEY: 'MCowBQYDK2VwAyEAMZIaHI5Rj2hVoInozJZbf2RNenITl2hfYOu5NTCMZw0=' };
