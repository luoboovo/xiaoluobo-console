// 弹幕姬两个画面（手机聊天 overlay.js、飘屏弹幕 float.js）共用的小工具。
(function () {
  const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // 只放行 B站 / 抖音图床的 https 图片（和服务器那边的检查一致）。
  function imageUrl(input) {
    try {
      const url = new URL(String(input || ''));
      if (url.protocol === 'https:' && ['hdslb.com', 'biliimg.com', 'douyinpic.com', 'byteimg.com'].some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return url.href;
    } catch {}
    return '';
  }
  // 文字里的小表情（[dog]、[微笑]…）换成小图，跟文字排在一行。
  function richText(event) {
    if (!Array.isArray(event.rich)) return escapeHtml(event.text);
    return event.rich.map(part => {
      const src = imageUrl(part.img);
      return src ? `<img class="emo" src="${escapeHtml(src)}" alt="${escapeHtml(part.alt || '')}" referrerpolicy="no-referrer">` : escapeHtml(part.text ?? part.alt ?? '');
    }).join('');
  }
  // 礼物总价（元）：B站金瓜子 1000 = 1 元，抖音 1 抖币 = 0.1 元。免费礼物返回 0。
  function giftYuan(event) {
    if (event.guardName) return (Number(event.guardPrice) || 0) / 1000 * (event.count || 1);
    const unit = Number(event.giftUnit) || 0;
    return event.giftCoin === 'douyin' ? unit / 10 * (event.count || 1) : unit / 1000 * (event.count || 1);
  }
  const yuan = value => '¥' + value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function avatar(event) {
    const face = String(event.face || '').replace(/^http:\/\//, 'https://');
    const name = String(event.user || '观众'), color = [...name].reduce((sum, c) => sum + c.codePointAt(0), 0) % 8;
    const letter = `<span class="avatar-letter c${color}">${escapeHtml(Array.from(name)[0] || '·')}</span>`;
    return `<div class="avatar">${letter}${/^https:\/\//.test(face) ? `<img src="${escapeHtml(face)}" alt="" referrerpolicy="no-referrer">` : ''}</div>`;
  }
  window.DanmakuShared = { escapeHtml, imageUrl, richText, giftYuan, yuan, avatar, GUARD: { 1: '总督', 2: '提督', 3: '舰长' } };
})();
