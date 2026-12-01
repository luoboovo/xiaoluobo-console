// 专属进场视频画面：只播视频/图片，没有任何文字；音量跟着机器人里每个视频的设置（一键静音时是 0），调了马上变。
(() => {
  const stage = document.querySelector('#stage'), video = document.querySelector('#video'), picture = document.querySelector('#image'), canvas = document.querySelector('#canvas');
  let active, lastId, drawing, expiry, keyer;
  const setVolume = value => { if (Number.isInteger(value) && value >= 0 && value <= 100) video.volume = value / 100; };
  function stop() {
    active = null; cancelAnimationFrame(drawing); clearTimeout(expiry);
    video.pause(); video.removeAttribute('src'); video.load(); picture.removeAttribute('src'); stage.hidden = true;
  }
  function fail() { stop(); window.dispatchEvent(new CustomEvent('luobo-diagnostic', { detail: { event: 'resource_error', message: '进场视频无法播放' } })); }
  function draw() {
    if (!active || !active.green_screen) return;
    try { if (video.readyState >= 2) keyer(video); } catch { fail(); return; }
    drawing = requestAnimationFrame(draw);
  }
  async function play(cue) {
    if (!cue) { stop(); lastId = null; return; }
    // 同一条再推过来：只是改了音量。
    if (lastId === cue.id) { if (active?.id === cue.id) setVolume(cue.volume); return; }
    stop(); lastId = cue.id; if (cue.ends_at <= Date.now()) return;
    active = cue; stage.hidden = false;
    picture.hidden = cue.kind !== 'image'; video.hidden = cue.kind !== 'video' || cue.green_screen; canvas.hidden = cue.kind !== 'video' || !cue.green_screen;
    expiry = setTimeout(stop, Math.max(0, cue.ends_at - Date.now()));
    const src = `/api/overtime/media/${cue.asset}`;
    if (cue.kind === 'image') { picture.src = src; return; }
    try {
      if (cue.green_screen && !keyer) keyer = GreenScreen.createKeyer(canvas);
      setVolume(cue.volume); video.muted = false; video.src = src;
      await video.play().catch(async error => { if (error.name !== 'NotAllowedError') throw error; video.muted = true; await video.play(); });
      if (active?.id !== cue.id) return;
      const offset = Math.max(0, (Date.now() - cue.started_at) / 1000);
      if (offset > 0.2 && Number.isFinite(video.duration)) video.currentTime = Math.min(offset, video.duration);
      if (cue.green_screen) draw();
    } catch (error) { if (active?.id === cue.id && error.name !== 'AbortError') fail(); }
  }
  video.addEventListener('ended', stop); video.addEventListener('error', () => { if (active) fail(); }); picture.addEventListener('error', () => { if (active) fail(); });
  window.addEventListener('pagehide', stop);
  new LuoboEvents('/api/events?entrance=1').addEventListener('entrance', event => play(JSON.parse(event.data)));
})();
