// 礼物记录自动存图：控制台主页面一直开着，每份礼物画一张卡片 PNG 传给本机服务器存到电脑上。
// 连刷等 1.5 秒停了再存最终那张（服务器按「记录编号 + 数量」去重，开了好几个控制台也只存一张）。
(function () {
  'use strict';
  let settings = null;
  const timers = new Map();
  async function save(rec) {
    timers.delete(rec.id);
    if (!settings?.record?.save) return;
    try {
      const [full] = await Promise.all([GiftRecord.prepare(GiftRecord.proxied(rec)), GiftRecord.ready(settings)]);
      const png = GiftRecord.drawCard(full, undefined, GiftRecord.options(settings)).toDataURL('image/png');
      const response = await fetch('/api/gift-wall/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: rec.id, count: rec.count, png }) });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '存图失败');
    } catch (error) {
      window.dispatchEvent(new CustomEvent('luobo-diagnostic', { detail: { event: 'operation_error', message: '礼物记录存图：' + error.message } }));
    }
  }
  addEventListener('gift-wall-state', event => { settings = event.detail.settings; });
  addEventListener('gift-wall-gift', event => {
    const rec = event.detail;
    clearTimeout(timers.get(rec.id));
    timers.set(rec.id, setTimeout(() => save(rec), 1500));
  });
})();
