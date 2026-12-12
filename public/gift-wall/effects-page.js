// 礼物特效画面：连上控制台，收到礼物按设置放特效（连刷时按新送的那一下放）；控制台点「试一下」时单独放某一种。
(function () {
  'use strict';
  const fx = new GiftEffects(document.getElementById('fx'));
  // 控制台预览里不出声，免得和直播软件里的重复
  const preview = new URLSearchParams(location.search).has('preview');
  const video = new GiftVideoPlayer(document.getElementById('video'), { muted: preview, saved: preview ? null : GiftVideoCache.get });
  let enabled = false;
  const url = src => src && /^https:\/\//.test(src) ? '/api/avatar?url=' + encodeURIComponent(src) : src || '';
  const withImages = async gift => ({ ...gift, faceImg: await GiftEffects.loadImage(url(gift.face)), iconImg: await GiftEffects.loadImage(url(gift.iconUrl)) });
  const source = new LuoboEvents('/api/events?giftwall=1');
  source.addEventListener('gift-wall', event => {
    const state = JSON.parse(event.data);
    fx.rules = state.settings.fx; fx.avatarFrame = state.settings.record.frame;
    enabled = !!state.enabled;
    if (!enabled) { fx.clear(); video.clear(); GiftEffects.forget(); }
  });
  source.addEventListener('gift-wall-gift', async event => {
    if (!enabled) return;
    const rec = JSON.parse(event.data), add = rec.add || { count: rec.count, yuan: rec.yuan };
    // rec.fx：服务器按专属规则 / 起送金额挑好的特效
    fx.play(await withImages({ ...rec, count: add.count, yuan: add.yuan }));
  });
  source.addEventListener('gift-wall-try', async event => {
    // 单独试一种：按「送了几个」的规则放，上升按 1 个、堆满按 25 个、烟花按 10 个算
    const { kind, gift } = JSON.parse(event.data), full = await withImages(gift);
    fx.play({ ...full, fx: [kind], count: kind === 'pile' ? 25 : kind === 'fireworks' ? 10 : 1 });
  });
  source.addEventListener('gift-wall-clear', () => { fx.clear(); video.clear(); });
  // 大礼物特效：弹幕「🥕礼物名」或控制台点播放
  source.addEventListener('gift-video-play', event => { if (enabled) video.play(JSON.parse(event.data)); });
  // 控制台里下载好的特效提前存到这台电脑上（控制台预览不存）
  source.addEventListener('gift-video-assets', event => { if (!preview) GiftVideoCache.preload(JSON.parse(event.data)); });
  source.addEventListener('gift-video-stop', () => video.clear());
})();
