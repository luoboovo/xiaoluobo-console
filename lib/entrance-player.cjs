const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');

// 专属进场视频的独立画面（/entrance/）：只播名单里的人进场的视频，一条接一条排队，不和加班机的礼物素材混在一起。
// 视频文件和加班机素材存在同一个文件夹（overtime-media），音量由主直播间机器人里每个视频单独设、可一键静音。
class EntrancePlayer extends EventEmitter {
  constructor({ mediaDir, volumeOf = () => 100, mediaList = () => [] }) {
    super(); this.mediaDir = mediaDir; this.volumeOf = volumeOf; this.mediaList = mediaList; this.queue = []; this.cue = null; this.uid = 0;
  }
  // 名单里要提前下载的视频（去重、只留文件还在的），带大小好让画面显示加载进度。图片很小，不用提前下。
  async assets() {
    const seen = new Set(), list = [];
    for (const media of this.mediaList()) {
      if (!media || media.kind !== 'video' || seen.has(media.asset)) continue;
      seen.add(media.asset);
      const stat = await fs.stat(path.join(this.mediaDir(), media.asset)).catch(() => null);
      if (stat) list.push({ asset: media.asset, bytes: stat.size });
    }
    return list;
  }
  async play(media, uid = 0) {
    await fs.access(path.join(this.mediaDir(), media.asset)).catch(() => { throw new Error(`找不到素材“${media.name}”，请重新选择文件`); });
    this.queue.push({ media, uid });
    this.next();
  }
  next() {
    if (this.cue || !this.queue.length) return;
    const { media, uid } = this.queue.shift(), started_at = Date.now();
    this.uid = uid;
    this.cue = { id: randomUUID(), asset: media.asset, kind: media.kind, duration: media.duration, green_screen: media.green_screen, volume: this.volumeOf(uid), started_at, ends_at: started_at + Math.ceil(media.duration * 1000) };
    this.emit('cue', this.cue);
    this.timer = setTimeout(() => { this.cue = null; this.emit('cue', null); this.next(); }, Math.ceil(media.duration * 1000));
    this.timer.unref?.();
  }
  // 机器人里调了音量或一键静音：正在播的这条马上跟着变（同一条，不重新播）；排队的轮到时再查。
  refreshVolume() {
    if (!this.cue) return;
    const volume = this.volumeOf(this.uid);
    if (volume === this.cue.volume) return;
    this.cue = { ...this.cue, volume }; this.emit('cue', this.cue);
  }
  snapshot() { return this.cue; }
  stop() { clearTimeout(this.timer); this.queue = []; if (this.cue) { this.cue = null; this.emit('cue', null); } }
}

module.exports = { EntrancePlayer };
