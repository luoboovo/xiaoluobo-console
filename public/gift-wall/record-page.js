// 礼物记录画面：连上控制台，先补上最近几条记录，之后每来一份礼物加一张卡片（连刷就更新原卡片的数量）。
// ?preview=1：控制台里的预览，礼物墙关着时显示一行提示（OBS 里的画面关着就什么都不显示）。
(function () {
  'use strict';
  const preview = new URLSearchParams(location.search).has('preview');
  const list = new GiftRecord.List(document.getElementById('records'), { max: 9 });
  const off = document.getElementById('off');
  let enabled = null;
  function applyState(state) {
    list.setOptions({ max: state.settings.record.max, showAvatar: state.settings.record.showAvatar });
    const wasOn = enabled;
    enabled = !!state.enabled;
    off.hidden = enabled || !preview;
    off.textContent = state.locked ? '🔒 礼物墙需要授权，在控制台「配置 → 授权」里激活后才能用' : '礼物墙已关闭 · 在控制台打开总开关后才接直播间礼物';
    if (!enabled) { list.clear(); return; }
    // 刚连上 / 刚打开总开关：把最近的几条补上（老的先放，新的在最上面）
    if (wasOn !== true) {
      list.clear();
      for (const rec of state.records.slice(0, state.settings.record.max).reverse()) list.add(GiftRecord.proxied(rec), { quiet: true });
    }
  }
  const source = new LuoboEvents('/api/events?giftwall=1');
  source.addEventListener('gift-wall', event => applyState(JSON.parse(event.data)));
  source.addEventListener('gift-wall-gift', event => { if (enabled) list.add(GiftRecord.proxied(JSON.parse(event.data))); });
  source.addEventListener('gift-wall-clear', () => list.clear());
  // 断线重连后服务器会重新发一次状态，那时再整个补一遍
  source.addEventListener('error', () => { enabled = null; });
})();
