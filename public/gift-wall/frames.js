// 礼物墙头像框：总督 / 提督 / 舰长三张透明 PNG（scripts/build-avatar-frames.py 从小萝卜给的图抠出来的）。
// GiftFrames.level(记录, 设置.record.frame) → 1 总督框、2 提督框、3 舰长框、0 不套框
// GiftFrames.draw(ctx, 头像圆心x, 圆心y, 头像半径, 档) 在头像上面画框（框图没加载好就不画）
(function (global) {
  'use strict';
  const NAMES = { 1: 'zongdu', 2: 'tidu', 3: 'jianzhang' };
  const LABELS = { 1: '总督', 2: '提督', 3: '舰长' };
  // 框图里圆洞的位置（占图宽高的比例）：头像放进这个圆里
  const HOLE = { x: 0.497, y: 0.5, r: 0.35 };
  const images = {};
  let loading = null;
  function preload() {
    if (!loading) loading = Promise.all(Object.entries(NAMES).map(([k, name]) => new Promise(resolve => {
      const img = new Image();
      img.onload = () => { images[k] = img; resolve(); }; img.onerror = () => resolve();
      img.src = `/gift-wall/frames/${name}.png`;
    })));
    return loading;
  }
  function level(rec, frame) {
    if (!frame || !frame.on || !rec) return 0;
    if (frame.by === 'guard') return [1, 2, 3].includes(Number(rec.guard)) ? Number(rec.guard) : 0;
    const value = Number(frame.by === 'fans' ? rec.fans : frame.by === 'wealth' ? rec.wealth : rec.yuan) || 0;
    for (const k of [1, 2, 3]) { const min = Number(frame[`${frame.by}_${k}`]); if (Number.isFinite(min) && value > 0 && value >= min) return k; }
    return 0;
  }
  // 框的边长 = 头像直径 ÷ 洞的直径比例
  const size = r => r / HOLE.r;
  function draw(ctx, cx, cy, r, k) {
    const img = images[k]; if (!img) return false;
    const s = size(r);
    ctx.drawImage(img, cx - HOLE.x * s, cy - HOLE.y * s, s, s);
    return true;
  }
  preload();
  global.GiftFrames = { NAMES, LABELS, HOLE, preload, level, draw, size, ready: k => !!images[k] };
})(window);
