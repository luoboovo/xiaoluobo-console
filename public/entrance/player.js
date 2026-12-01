// 专属进场视频画面：只播视频/图片；音量跟着机器人里每个视频的设置（一键静音时是 0），调了马上变。
// 名单里的视频会在后台提前下载、存在播放这台电脑上（IndexedDB），外网带宽小也只下一次；第一次下载时显示加载进度，下完就没有任何文字。
(() => {
  const stage = document.querySelector('#stage'), video = document.querySelector('#video'), picture = document.querySelector('#image'), canvas = document.querySelector('#canvas');
  const loading = document.querySelector('#loading'), loadingText = document.querySelector('#loading-text'), loadingBar = document.querySelector('#loading-bar'), loadingDetail = document.querySelector('#loading-detail');
  let active, lastId, drawing, expiry, keyer, objectUrl;
  const setVolume = value => { if (Number.isInteger(value) && value >= 0 && value <= 100) video.volume = value / 100; };
  const mediaUrl = asset => `/api/overtime/media/${asset}`;

  // 本地存的视频：键是素材的 sha256 文件名，内容变了文件名就变，不会拿到旧视频。
  const store = (() => {
    let db;
    const open = () => db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('luobo-entrance', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('media');
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const run = async (mode, work) => {
      const objects = (await open()).transaction('media', mode).objectStore('media');
      return new Promise((resolve, reject) => { const request = work(objects); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    };
    return {
      get: key => run('readonly', objects => objects.get(key)),
      put: (key, blob) => run('readwrite', objects => objects.put(blob, key)),
      keys: () => run('readonly', objects => objects.getAllKeys()),
      remove: key => run('readwrite', objects => objects.delete(key))
    };
  })();

  const megabytes = bytes => (bytes / 1048576).toFixed(bytes >= 104857600 ? 0 : 1);
  function showProgress(index, count, done, total) {
    const percent = total ? Math.min(100, Math.floor(done / total * 100)) : 0;
    loadingText.textContent = `正在加载进场视频 ${Math.min(index + 1, count)}/${count}`;
    loadingBar.style.width = percent + '%';
    loadingDetail.textContent = `${percent}% · ${megabytes(done)} / ${megabytes(total)} MB`;
    loading.hidden = false;
  }
  function showRetry(seconds) { loadingText.textContent = '进场视频加载中断'; loadingDetail.textContent = `网络不好，${seconds} 秒后继续`; loading.hidden = false; }

  async function download(item, onProgress) {
    const response = await fetch(mediaUrl(item.asset), { cache: 'no-store' });
    if (!response.ok || !response.body) throw new Error(`下载失败 ${response.status}`);
    const reader = response.body.getReader(), chunks = []; let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); received += value.length; onProgress(received);
    }
    return new Blob(chunks, { type: response.headers.get('Content-Type') || 'video/mp4' });
  }

  // 名单一变就重新对一遍：删掉不用的，补下缺的；正在下的时候又来了新名单，下完当前这个就按新名单来。
  let wanted = [], syncing = false, again = false, retryTimer;
  async function sync() {
    const list = wanted, have = new Set(await store.keys()), keep = new Set(list.map(item => item.asset));
    for (const key of have) if (!keep.has(key)) await store.remove(key);
    const missing = list.filter(item => !have.has(item.asset));
    const total = missing.reduce((sum, item) => sum + item.bytes, 0); let done = 0;
    for (const [index, item] of missing.entries()) {
      if (again) return;
      showProgress(index, missing.length, done, total);
      const blob = await download(item, received => showProgress(index, missing.length, done + received, total));
      await store.put(item.asset, blob); done += item.bytes;
    }
    loading.hidden = true;
  }
  async function preload(list) {
    wanted = Array.isArray(list) ? list : []; clearTimeout(retryTimer);
    if (syncing) { again = true; return; }
    syncing = true;
    try { do { again = false; await sync(); } while (again); }
    catch (error) {
      if (typeof indexedDB === 'undefined' || error?.name === 'InvalidStateError' || error?.name === 'SecurityError') { loading.hidden = true; return; }
      showRetry(10); retryTimer = setTimeout(() => preload(wanted), 10000);
    } finally { syncing = false; }
  }

  function stop() {
    active = null; cancelAnimationFrame(drawing); clearTimeout(expiry);
    video.pause(); video.removeAttribute('src'); video.load(); picture.removeAttribute('src'); stage.hidden = true;
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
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
    if (cue.kind === 'image') { picture.src = mediaUrl(cue.asset); return; }
    try {
      // 已经下好的直接播本地的；还没下完的先边下边播。
      const saved = await store.get(cue.asset).catch(() => null);
      if (active?.id !== cue.id) return;
      if (saved) objectUrl = URL.createObjectURL(saved);
      if (cue.green_screen && !keyer) keyer = GreenScreen.createKeyer(canvas);
      setVolume(cue.volume); video.muted = false; video.src = objectUrl || mediaUrl(cue.asset);
      await video.play().catch(async error => { if (error.name !== 'NotAllowedError') throw error; video.muted = true; await video.play(); });
      if (active?.id !== cue.id) return;
      const offset = Math.max(0, (Date.now() - cue.started_at) / 1000);
      if (offset > 0.2 && Number.isFinite(video.duration)) video.currentTime = Math.min(offset, video.duration);
      if (cue.green_screen) draw();
    } catch (error) { if (active?.id === cue.id && error.name !== 'AbortError') fail(); }
  }
  video.addEventListener('ended', stop); video.addEventListener('error', () => { if (active) fail(); }); picture.addEventListener('error', () => { if (active) fail(); });
  window.addEventListener('pagehide', stop);
  const events = new LuoboEvents('/api/events?entrance=1');
  events.addEventListener('entrance', event => play(JSON.parse(event.data)));
  events.addEventListener('entrance-assets', event => preload(JSON.parse(event.data)));
})();
