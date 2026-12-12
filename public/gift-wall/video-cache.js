// 大礼物特效的本地缓存（和专属进场视频同样的办法）：控制台里下载好的特效，这个画面一连上就在后台下载、存在播放的这台电脑上（IndexedDB）。
// 外网映射过来的机器带宽小也只下一次，之后都播本地的；控制台里删掉的，这里也跟着删。第一次下载时显示进度，下完就没有任何文字。
(function (global) {
  'use strict';
  const url = id => `/api/gift-video/file/${id}.mp4`;
  const store = (() => {
    let db;
    const open = () => db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('luobo-gift-video', 1);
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
  const $ = id => document.getElementById(id), megabytes = bytes => (bytes / 1048576).toFixed(1);
  function showProgress(index, count, done, total) {
    const percent = total ? Math.min(100, Math.floor(done / total * 100)) : 0;
    $('loading-text').textContent = `正在加载礼物特效 ${index + 1}/${count}`;
    $('loading-bar').style.width = percent + '%';
    $('loading-detail').textContent = `${percent}% · ${megabytes(done)} / ${megabytes(total)} MB`;
    $('loading').hidden = false;
  }
  function showRetry(seconds) { $('loading-text').textContent = '礼物特效加载中断'; $('loading-detail').textContent = `网络不好，${seconds} 秒后继续`; $('loading').hidden = false; }
  async function download(item, onProgress) {
    const response = await fetch(url(item.id), { cache: 'no-store' });
    if (response.status === 404) return null; // 刚在控制台里删掉了
    if (!response.ok || !response.body) throw new Error(`下载失败 ${response.status}`);
    const reader = response.body.getReader(), chunks = []; let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); received += value.length; onProgress(received);
    }
    if (received !== item.bytes) throw new Error('没下载完整');
    return new Blob(chunks, { type: 'video/mp4' });
  }
  // 清单一变就重新对一遍：删掉不用的，补下缺的；正在下的时候又来了新清单，下完当前这个就按新清单来。
  let wanted = [], syncing = false, again = false, retryTimer;
  async function sync() {
    const list = wanted, have = new Set(await store.keys()), keep = new Set(list.map(item => item.id));
    for (const key of have) if (!keep.has(key)) await store.remove(key);
    const missing = list.filter(item => !have.has(item.id)), total = missing.reduce((sum, item) => sum + item.bytes, 0); let done = 0;
    for (const [index, item] of missing.entries()) {
      if (again) return;
      showProgress(index, missing.length, done, total);
      const blob = await download(item, received => showProgress(index, missing.length, done + received, total));
      if (blob) await store.put(item.id, blob);
      done += item.bytes;
    }
    $('loading').hidden = true;
  }
  async function preload(list) {
    wanted = Array.isArray(list) ? list : []; clearTimeout(retryTimer);
    if (syncing) { again = true; return; }
    syncing = true;
    try { do { again = false; await sync(); } while (again); }
    catch (error) {
      // 存不了（浏览器不给存、硬盘满了）：不再重试，播放时直接在线播
      if (typeof indexedDB === 'undefined' || ['InvalidStateError', 'SecurityError', 'QuotaExceededError'].includes(error?.name)) { $('loading').hidden = true; return; }
      showRetry(10); retryTimer = setTimeout(() => preload(wanted), 10000);
    } finally { syncing = false; }
  }
  // 已经下好的返回本地视频，没有返回 null（在线边下边播）
  const get = id => store.get(id).catch(() => null);
  global.GiftVideoCache = { preload, get };
})(window);
