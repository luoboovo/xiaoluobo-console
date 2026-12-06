// 礼物特效画面：连上控制台，收到礼物按设置放特效（连刷时按新送的那一下放）；控制台点「试一下」时单独放某一种。
(function () {
  'use strict';
  const fx = new GiftEffects(document.getElementById('fx'));
  let enabled = false;
  const url = src => src && /^https:\/\//.test(src) ? '/api/avatar?url=' + encodeURIComponent(src) : src || '';
  const withImages = async gift => ({ ...gift, faceImg: await GiftEffects.loadImage(url(gift.face)), iconImg: await GiftEffects.loadImage(url(gift.iconUrl)) });
  const source = new LuoboEvents('/api/events?giftwall=1');
  source.addEventListener('gift-wall', event => {
    const state = JSON.parse(event.data);
    fx.rules = state.settings.fx;
    enabled = !!state.enabled;
    if (!enabled) fx.clear();
  });
  source.addEventListener('gift-wall-gift', async event => {
    if (!enabled) return;
    const rec = JSON.parse(event.data), add = rec.add || { count: rec.count, yuan: rec.yuan };
    fx.play(await withImages({ ...rec, count: add.count, yuan: add.yuan }));
  });
  source.addEventListener('gift-wall-try', async event => {
    const { kind, gift } = JSON.parse(event.data), full = await withImages(gift);
    if (kind === 'rise') fx.rise(full, 8);
    if (kind === 'pile') fx.pile(full, 80);
    if (kind === 'fireworks') fx.fireworks(full, Math.round(6 * (fx.rules.fireworks.amount || 1)));
  });
  source.addEventListener('gift-wall-clear', () => fx.clear());
})();
