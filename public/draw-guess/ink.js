// 你画我猜的画板：直播画面、观众链接共用。笔画坐标是 800×600 的逻辑坐标，画到多大的 canvas 都按比例缩放。
// 笔画操作：full（整幅重放）/ reset、c（清空）/ s（新一笔）/ p（接着画）/ u（撤销一笔）。
(() => {
  const W = 800, H = 600;
  class DrawInk {
    constructor(canvas) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.strokes = [];
      this.observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.resize()) : null;
      this.observer?.observe(canvas); this.resize();
    }
    resize() {
      const rect = this.canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr));
      if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
      this.redraw();
    }
    // 屏幕坐标 → 逻辑坐标
    point(event) {
      const rect = this.canvas.getBoundingClientRect();
      return [Math.round(Math.max(0, Math.min(W, (event.clientX - rect.left) / rect.width * W))), Math.round(Math.max(0, Math.min(H, (event.clientY - rect.top) / rect.height * H)))];
    }
    apply(op) {
      if (!op) return;
      switch (op.t) {
        case 'full': this.strokes = (op.strokes || []).map(s => ({ ...s, p: [...s.p] })); this.redraw(); break;
        case 'reset': case 'c': this.strokes = []; this.redraw(); break;
        case 's': { const stroke = { id: op.id, c: op.c, w: op.w, p: [...op.p] }; this.strokes.push(stroke); this.paint(stroke, 0); break; }
        case 'p': { const stroke = this.strokes.at(-1); if (!stroke || stroke.id !== op.id) return; const from = stroke.p.length; stroke.p.push(...op.p); this.paint(stroke, from); break; }
        case 'u': this.strokes.pop(); this.redraw(); break;
      }
    }
    redraw() {
      const { ctx, canvas } = this;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (const stroke of this.strokes) this.paint(stroke, 0);
    }
    // 从第 from 个坐标（偶数下标）开始补画；接上前一个点，笔画才连贯。
    paint(stroke, from) {
      const { ctx, canvas } = this, p = stroke.p;
      if (!p.length) return;
      ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
      ctx.strokeStyle = ctx.fillStyle = stroke.c; ctx.lineWidth = stroke.w; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (p.length === 2) { ctx.beginPath(); ctx.arc(p[0], p[1], stroke.w / 2, 0, Math.PI * 2); ctx.fill(); return; }
      const start = Math.max(0, from - 2);
      ctx.beginPath(); ctx.moveTo(p[start], p[start + 1]);
      for (let i = start + 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
      ctx.stroke();
    }
  }
  window.DrawInk = DrawInk;
})();
