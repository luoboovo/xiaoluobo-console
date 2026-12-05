const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {NowPlaying,pick,tracksOf,appName}=require('../lib/now-playing.cjs');

test('挑电脑在放的歌：正在放的优先，没歌名的不算，播放器名字换成好认的', ()=>{
  assert.equal(pick([]),null);
  assert.equal(pick([{app:'x',title:'  ',status:'Playing'}]),null);
  assert.deepEqual(pick([{app:'Chrome',title:'广告',artist:'',status:'Paused'},{app:'QQMusic.exe',title:'晴天',artist:'周杰伦',status:'Playing'}]),{id:'QQMusic.exe',title:'晴天',artist:'周杰伦',app:'QQ音乐',playing:true,cover:''});
  assert.equal(appName('cloudmusic.exe'),'网易云音乐');assert.equal(appName('Spotify.exe'),'Spotify');assert.equal(appName('C:\\foo\\Player.exe'),'Player');
});

test('读歌名的进程：一行一份 JSON，断了会重开，停了就不再重开；不是 Windows 直接说读不到', async t=>{
  const children=[];
  const spawnProcess=(cmd,args)=>{const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),killed:false,kill(){this.killed=true;}});child.args=args;children.push(child);return child;};
  const np=new NowPlaying({platform:'win32',spawnProcess,retryMs:10});
  const states=[];np.on('state',s=>states.push(s));
  np.start();np.start();
  assert.equal(children.length,1,'重复 start 不开第二个');
  assert.ok(children[0].args.includes('-EncodedCommand'));
  children[0].stdout.write('噪音\n[{"app":"QQMusic.exe","title":"晴');
  children[0].stdout.write('天","artist":"周杰伦","status":"Playing"}]\n');
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(np.state.track,{id:'QQMusic.exe',title:'晴天',artist:'周杰伦',app:'QQ音乐',playing:true,cover:''});
  // 封面单独一行，歌那一行只带编号；换成图片内容的哈希给画面用
  const png=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
  children[0].stdout.write(JSON.stringify({cover:'c1',type:'',data:png.toString('base64')})+'\n');
  children[0].stdout.write('[{"app":"QQMusic.exe","title":"晴天","artist":"周杰伦","status":"Playing","cover":"c1"}]\n');
  await new Promise(r=>setImmediate(r));
  const hash=np.state.track.cover;
  assert.match(hash,/^[0-9a-f]{32}$/);
  assert.deepEqual(np.cover(hash),{type:'image/png',bytes:png});
  children[0].stdout.write(JSON.stringify({cover:'c2',type:'text/html',data:Buffer.from('<html>').toString('base64')})+'\n');
  children[0].stdout.write('[{"app":"QQMusic.exe","title":"稻香","artist":"周杰伦","status":"Playing","cover":"c2"}]\n');
  await new Promise(r=>setImmediate(r));
  assert.equal(np.state.track.cover,'','不是图片的不要');
  assert.equal(np.state.running,true);
  children[0].emit('exit',1);
  assert.equal(np.state.running,false);assert.equal(np.state.track,null);
  await new Promise(r=>setTimeout(r,40));
  assert.equal(children.length,2,'断了过一会儿重开');
  np.stop();
  assert.ok(children[1].killed);
  await new Promise(r=>setTimeout(r,40));
  assert.equal(children.length,2,'停了不再重开');
  const mac=new NowPlaying({platform:'darwin',spawnProcess});
  mac.start();
  assert.equal(mac.state.available,false);assert.match(mac.state.error,/Windows/);
  assert.equal(children.length,2);
});

test('所有报了歌名的播放器都列出来：正在放的在前，状态里 tracks 带全部', async ()=>{
  assert.deepEqual(tracksOf([{app:'chrome.exe',title:'视频',status:'Paused'},{app:'x',title:''},{app:'cloudmusic.exe',title:'稻香',artist:'周杰伦',status:'Playing'}]).map(t=>[t.id,t.app,t.playing]),[['cloudmusic.exe','网易云音乐',true],['chrome.exe','Chrome',false]]);
  const children=[];
  const np=new NowPlaying({platform:'win32',spawnProcess:()=>{const c=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});children.push(c);return c;},retryMs:10});
  np.start();
  children[0].stdout.write('[{"app":"chrome.exe","title":"直播背景音","status":"Playing"},{"app":"QQMusic.exe","title":"晴天","status":"Playing"}]\n');
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(np.state.tracks.map(t=>t.app),['Chrome','QQ音乐']);
  assert.equal(np.state.track.app,'Chrome');
  np.stop();assert.deepEqual(np.state.tracks,[]);
});
