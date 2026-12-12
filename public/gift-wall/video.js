// 大礼物特效播放：B站的特效视频一半是彩色、一半是黑白（透明度），用显卡把两半拼回透明画面。
// 用法：const v = new GiftVideoPlayer(canvas, { muted }); v.play({ url, layout }); v.clear();
// 一个放完再放下一个，最多排 5 个；没在放的时候视频和画布都放掉，不占电脑。
(function (global) {
  'use strict';
  const VERTEX = 'attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x, 1.0 - p.y); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }';
  const FRAGMENT = 'precision mediump float; varying vec2 uv; uniform sampler2D tex; uniform vec4 rgbBox; uniform vec4 alphaBox; uniform vec2 fade;'
    + 'float edge(float v, float f){ return f > 0.0 ? smoothstep(0.0, f, min(v, 1.0 - v)) : 1.0; }'
    + 'void main(){ vec3 c = texture2D(tex, rgbBox.xy + uv * rgbBox.zw).rgb; float a = texture2D(tex, alphaBox.xy + uv * alphaBox.zw).r * edge(uv.x, fade.x) * edge(uv.y, fade.y); gl_FragColor = vec4(c * a, a); }';
  class GiftVideoPlayer {
    constructor(canvas, { muted = false, saved = null } = {}) { this.canvas = canvas; this.muted = muted; this.saved = saved; this.queue = []; this.now = null; canvas.hidden = true; }
    setup() {
      if (this.gl && !this.gl.isContextLost()) return this.gl;
      const gl = this.gl || this.canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
      if (!gl || gl.isContextLost()) throw new Error('这里不支持显卡加速，放不了大礼物特效（直播软件里打开「浏览器源硬件加速」）');
      const shader = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; };
      const program = gl.createProgram();
      gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT)); gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('大礼物特效初始化失败');
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
      const p = gl.getAttribLocation(program, 'p'); gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      this.boxes = { rgb: gl.getUniformLocation(program, 'rgbBox'), alpha: gl.getUniformLocation(program, 'alphaBox'), fade: gl.getUniformLocation(program, 'fade') };
      return this.gl = gl;
    }
    // 画面比特效宽（横屏放竖屏特效）左右会空出来，硬边不好看：空出来的那两边慢慢变透明；刚好铺满的那两边不动
    softEdges({ w, h }) {
      const wide = (this.canvas.clientWidth / this.canvas.clientHeight || w / h) / (w / h);
      this.gl.uniform2f(this.boxes.fade, wide > 1.02 ? 0.16 : 0, wide < 0.98 ? 0.16 : 0);
    }
    play(item) { if (this.queue.length >= 5) return; this.queue.push(item); if (!this.now) this.next(); }
    // saved(id)：这台电脑上存好的视频（Blob），有就播本地的，没有就在线边下边播
    next() {
      const item = this.queue.shift();
      if (!item) return;
      let gl;
      try { gl = this.setup(); } catch (error) { console.error(error.message); this.queue = []; return; }
      const { w, h, videoW, videoH, rgb, alpha } = item.layout, video = document.createElement('video');
      const run = this.now = { video, timer: 0, blobUrl: '', limit: 20000 };
      this.canvas.width = w; this.canvas.height = h; gl.viewport(0, 0, w, h);
      // 各往里收半个像素，两半交界的地方不会串色
      const box = ([x, y, bw, bh]) => [(x + 0.5) / videoW, (y + 0.5) / videoH, (bw - 1) / videoW, (bh - 1) / videoH];
      gl.uniform4fv(this.boxes.rgb, box(rgb)); gl.uniform4fv(this.boxes.alpha, box(alpha));
      video.muted = this.muted; video.playsInline = true; video.preload = 'auto';
      const done = error => { if (this.now !== run) return; if (error) console.error('大礼物特效放不出来：' + item.gift, error); this.stop(); this.next(); };
      // 卡住太久没有新画面就跳过（本地的 10 秒、在线播的 20 秒），别挡住后面的
      const alive = () => { clearTimeout(run.timer); run.timer = setTimeout(() => done('等太久了'), run.limit); };
      const frame = () => {
        if (this.now !== run) return;
        if (video.readyState >= 2) {
          // 先显示出来才量得到画布有多大
          this.canvas.hidden = false;
          try { this.softEdges(item.layout); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); } catch (error) { return done(error); }
        }
        wait();
      };
      const wait = () => video.requestVideoFrameCallback ? video.requestVideoFrameCallback(frame) : requestAnimationFrame(frame);
      video.addEventListener('timeupdate', alive); video.addEventListener('ended', () => done()); video.addEventListener('error', () => done(video.error?.message || '视频打不开'));
      alive(); wait();
      const start = blob => {
        if (this.now !== run) return;
        if (blob) { run.blobUrl = URL.createObjectURL(blob); run.limit = 10000; alive(); }
        video.src = run.blobUrl || item.url;
        // 普通浏览器没点过页面不让出声：改成静音放
        video.play().catch(error => { if (this.now !== run) return; if (error.name !== 'NotAllowedError') return done(error); video.muted = true; video.play().catch(done); });
      };
      Promise.resolve(this.saved?.(item.id)).then(start, () => start(null));
    }
    stop() {
      const run = this.now; if (!run) return;
      this.now = null; clearTimeout(run.timer);
      run.video.pause(); run.video.removeAttribute('src'); run.video.load(); if (run.blobUrl) URL.revokeObjectURL(run.blobUrl);
      this.canvas.hidden = true;
      if (this.gl) { this.gl.clearColor(0, 0, 0, 0); this.gl.clear(this.gl.COLOR_BUFFER_BIT); }
    }
    clear() { this.queue = []; this.stop(); }
  }
  global.GiftVideoPlayer = GiftVideoPlayer;
})(window);
