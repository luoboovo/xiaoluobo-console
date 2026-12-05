const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {SongRequest,normalizeConfig,songFrom}=require('../lib/song-request.cjs');
const {startServer}=require('../server.cjs');

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-song-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=1_000_000;
  const game=await new SongRequest(dir,{now:()=>now}).init();
  return {dir,game,advance:ms=>{now+=ms;}};
}
const chat=(uid,user,text)=>({type:'chat',uid,user,text});

test('点歌口令：各种写法都认，别的弹幕不理', ()=>{
  assert.equal(songFrom('点歌 稻香','点歌'),'稻香');
  assert.equal(songFrom('点歌：稻香','点歌'),'稻香');
  assert.equal(songFrom('点歌《稻香》','点歌'),'稻香');
  assert.equal(songFrom('点歌稻香','点歌'),'稻香');
  assert.equal(songFrom('  点歌  晴 天  ','点歌'),'晴 天');
  assert.equal(songFrom('我想点歌 稻香','点歌'),null);
  assert.equal(songFrom('点歌','点歌'),'');
  for(const bad of [{keyword:''},{keyword:'点 歌'},{title:''},{cooldown_seconds:-1},{per_user:0},{max_queue:201},{style:'neon'},{transparent:'yes'},{cooldown_seconds:1.5}])assert.throws(()=>normalizeConfig(bad));
  assert.equal(normalizeConfig({}).style,'carrot');
});

test('点歌排队：间隔、每人上限、同一首不重复、队列上限；没点上的不存盘只记录', async t=>{
  const {dir,game,advance}=await fixture(t);
  await game.action({action:'configure',config:{cooldown_seconds:60,per_user:2,max_queue:4}});
  await game.receiveChat(chat(1,'小红','点歌 晴天'));
  await game.receiveChat(chat(1,'小红','点歌 七里香'));
  assert.deepEqual(game.snapshot().songs.map(s=>s.song),['晴天'],'60 秒内不能再点');
  assert.match(game.snapshot().log[0].text,/小红：还要等60秒/);
  advance(60000);
  await game.receiveChat(chat(1,'小红','点歌 七里香'));
  advance(60000);
  await game.receiveChat(chat(1,'小红','点歌 稻香'));
  assert.match(game.snapshot().log[0].text,/已经排了2首/);
  await game.receiveChat(chat(2,'小蓝','点歌《晴 天》'));
  assert.match(game.snapshot().log[0].text,/《晴 天》已经在队里了/);
  await game.receiveChat(chat(2,'小蓝','点歌 小幸运'));
  await game.receiveChat(chat(3,'阿白','点歌 起风了'));
  await game.receiveChat(chat(4,'糖糖','点歌 后来'));
  assert.match(game.snapshot().log[0].text,/队列满了（4首）/);
  await game.receiveChat(chat(5,'路人','今天唱什么'));
  await game.receiveChat(chat(5,'路人','点歌'));
  assert.match(game.snapshot().log[0].text,/口令后面要跟歌名/);
  const s=game.snapshot();
  assert.deepEqual(s.songs.map(x=>`${x.song}/${x.user}`),['晴天/小红','七里香/小红','小幸运/小蓝','起风了/阿白']);
  const saved=JSON.parse(await fs.readFile(path.join(dir,'song-request.json'),'utf8'));
  assert.equal(saved.log[0].kind,'add','没点上的只在内存里，下次存盘才带上');
});

test('主播操作：下一首、唱这首、置顶、删除、清空、手动加歌，重启还在', async t=>{
  const {dir,game}=await fixture(t);
  for(const [uid,song] of [[1,'晴天'],[2,'七里香'],[3,'小幸运'],[4,'起风了']])await game.receiveChat(chat(uid,'观众'+uid,'点歌 '+song));
  await game.action({action:'next'});
  assert.equal(game.snapshot().current.song,'晴天');
  const id=s=>game.snapshot().songs.find(x=>x.song===s).id;
  await game.action({action:'top',id:id('起风了')});
  assert.deepEqual(game.snapshot().songs.map(s=>s.song),['起风了','七里香','小幸运']);
  await game.action({action:'play',id:id('小幸运')});
  assert.equal(game.snapshot().current.song,'小幸运');assert.equal(game.snapshot().history[0].song,'晴天');
  await game.action({action:'remove',id:id('七里香')});
  await assert.rejects(game.action({action:'remove',id:'nope'}),/不在队里/);
  // 手动加歌不受每人上限、间隔限制，但不能重复
  await game.action({action:'configure',config:{per_user:1}});
  await game.action({action:'add',song:'孤勇者'});await game.action({action:'add',song:'海阔天空',user:'房管'});
  await assert.rejects(game.action({action:'add',song:'孤勇者'}),/已经在队里/);
  await assert.rejects(game.action({action:'add',song:'  '}),/跟歌名/);
  assert.deepEqual(game.snapshot().songs.map(s=>`${s.song}/${s.user}`),['起风了/观众4','孤勇者/主播','海阔天空/房管']);
  await game.action({action:'configure',config:{style:'bunny',transparent:true}});
  await game.close();
  const again=await new SongRequest(dir).init();
  assert.equal(again.snapshot().current.song,'小幸运');assert.equal(again.snapshot().songs.length,3);
  assert.equal(again.snapshot().config.style,'bunny');assert.equal(again.snapshot().config.per_user,1);
  await again.action({action:'clear'});await again.action({action:'finish'});await again.action({action:'next'});
  assert.equal(again.snapshot().songs.length,0);assert.equal(again.snapshot().current,null);
});

test('服务整合：开关打开后直播间弹幕点歌；画面和控制台页面能打开', async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-song-srv-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const runtime=await startServer({dataDir:dir,seedDir:path.join(__dirname,'..','data')});
  try{
    const post=(url,body)=>fetch(runtime.url+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const state=async()=>(await fetch(runtime.url+'/api/song/state')).json();
    const settle=async check=>{for(let i=0;i<50&&!check(await state());i++)await new Promise(r=>setTimeout(r,20));assert.ok(check(await state()));};
    runtime.services.liveMessage({cmd:'DANMU_MSG',info:[[],'点歌 晴天',[7,'小红']]});
    await new Promise(r=>setTimeout(r,200));
    assert.equal((await state()).songs.length,0,'总开关关着不接弹幕');
    assert.equal((await post('/api/features',{id:'song_request',enabled:true})).status,200);
    runtime.services.liveMessage({cmd:'DANMU_MSG',info:[[],'点歌 晴天',[7,'小红']]});
    await settle(s=>s.songs.length===1&&s.songs[0].user==='小红');
    assert.equal((await post('/api/song/action',{action:'next'})).status,200);
    assert.equal((await state()).current.song,'晴天');
    for(const page of ['/song/','/song/overlay.js','/song/overlay.css','/song-console.js','/song-console.css'])assert.equal((await fetch(runtime.url+page)).status,200,page);
    const main=await (await fetch(runtime.url)).text();assert.match(main,/song-view/);assert.match(main,/data-view="song"/);
  }finally{await runtime.close();}
});

test('主播、房管发「过」切下一首：整条弹幕才算，3 秒内只切一次，观众发没用，口令可以改或关掉', async t=>{
  const {game,advance}=await fixture(t);
  for(const [uid,song] of [[1,'晴天'],[2,'七里香'],[3,'小幸运']])await game.receiveChat(chat(uid,'观众'+uid,'点歌 '+song));
  const boss=(text,user='房管甲')=>({...chat(9,user,text),manager:true});
  await game.receiveChat(chat(5,'路人','过'));
  assert.equal(game.snapshot().current,null,'观众发「过」不切');
  await game.receiveChat(boss('过！'));
  assert.equal(game.snapshot().current.song,'晴天');
  assert.match(game.snapshot().log[0].text,/房管甲 切歌：开始唱《晴天》/);
  await game.receiveChat(boss('下一首','房管乙'));
  assert.equal(game.snapshot().current.song,'晴天','3 秒内第二个房管再发不重复切');
  advance(3000);
  await game.receiveChat(boss('这首过了吗'));
  assert.equal(game.snapshot().current.song,'晴天','不是整条口令不切');
  await game.receiveChat(boss('切歌~'));
  assert.equal(game.snapshot().current.song,'七里香');assert.equal(game.snapshot().history[0].song,'晴天');
  await game.action({action:'configure',config:{control_next:'  换歌，pass  '}});
  assert.equal(game.snapshot().config.control_next,'换歌 pass');
  advance(3000);await game.receiveChat(boss('过'));
  assert.equal(game.snapshot().current.song,'七里香','旧口令不认了');
  await game.receiveChat(boss('PASS'.toLowerCase()));
  assert.equal(game.snapshot().current.song,'小幸运');
  await game.action({action:'configure',config:{control_next:''}});
  advance(3000);await game.receiveChat(boss('换歌'));
  assert.equal(game.snapshot().current.song,'小幸运','口令清空 = 不用弹幕切歌');
  assert.throws(()=>normalizeConfig({control_next:'一二三四五六七八九'}),/最多8个字/);
  assert.throws(()=>normalizeConfig({cd:'on'}),/开或关/);
});

test('CD 唱片机：电脑放的歌对上排队里的就自动开始唱，同一首只换一次，暂停和没开 CD 不换', async t=>{
  const {game}=await fixture(t);
  const {songMatches}=require('../lib/song-request.cjs');
  assert.ok(songMatches('晴天 周杰伦','晴天'));assert.ok(songMatches('晴天','晴天 (Live)'));assert.ok(songMatches('《起风了》','起风了 - 买辣椒也用券'));
  assert.ok(!songMatches('爱你','爱'));assert.ok(!songMatches('稻香','晴天'));
  for(const [uid,song] of [[1,'晴天 周杰伦'],[2,'七里香'],[3,'小幸运']])await game.receiveChat(chat(uid,'观众'+uid,'点歌 '+song));
  const play=(title,playing=true)=>game.setPlayer({available:true,running:true,track:{title,artist:'周杰伦',app:'QQ音乐',playing}});
  await play('七里香');
  assert.equal(game.snapshot().current,null,'CD 没开不自动换');
  assert.equal(game.snapshot().player.track.title,'七里香','但画面能拿到电脑在放的歌');
  await game.action({action:'configure',config:{cd:true}});
  await play('晴天',false);
  assert.equal(game.snapshot().current,null,'暂停着不换');
  await play('晴天 (Live)');
  assert.equal(game.snapshot().current.song,'晴天 周杰伦');
  assert.match(game.snapshot().log[0].text,/听到电脑在放《晴天 \(Live\)》，自动换成正在唱/);
  await game.action({action:'next'});
  assert.equal(game.snapshot().current.song,'七里香');
  await play('晴天 (Live)');
  assert.equal(game.snapshot().current.song,'七里香','同一首还在放，手动切走后不换回来');
  await play('小幸运');
  assert.equal(game.snapshot().current.song,'小幸运');assert.deepEqual(game.snapshot().songs.map(s=>s.song),[]);
  await game.action({action:'configure',config:{auto_match:false}});
  await game.action({action:'add',song:'孤勇者'});await play('孤勇者');
  assert.equal(game.snapshot().current.song,'小幸运','关了自动换歌就不换');
  await game.setPlayer({available:false,running:false,track:null,error:'读不到'});
  assert.equal(game.snapshot().player.error,'读不到');
});

test('服务整合：开了 CD 才去读电脑在放的歌和声音，关掉就停；B站房管弹幕能切歌', async t=>{
  const {EventEmitter}=require('node:events');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-song-cd-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const calls=[];
  const nowPlaying=Object.assign(new EventEmitter(),{state:{available:true,running:false,track:null,error:''},start(){calls.push('np-start');},stop(){calls.push('np-stop');}});
  let push=null;
  const audioMeter={start(listener){calls.push('meter-start');push=listener;},stop(){calls.push('meter-stop');push=null;}};
  const runtime=await startServer({dataDir:dir,seedDir:path.join(__dirname,'..','data'),nowPlaying,audioMeter});
  try{
    const post=(url,body)=>fetch(runtime.url+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const state=async()=>(await fetch(runtime.url+'/api/song/state')).json();
    const settle=async check=>{for(let i=0;i<50&&!check(await state());i++)await new Promise(r=>setTimeout(r,20));assert.ok(check(await state()));};
    assert.deepEqual(calls,[],'没开不读');
    await post('/api/features',{id:'song_request',enabled:true});
    assert.deepEqual(calls,[],'总开关开了但 CD 没开也不读');
    assert.equal((await post('/api/song/action',{action:'configure',config:{cd:true}})).status,200);
    assert.deepEqual(calls,['np-start','meter-start']);
    // 画面订阅能收到声音帧
    const controller=new AbortController();
    const res=await fetch(runtime.url+'/api/events?song=1',{signal:controller.signal});
    const reader=res.body.getReader();let text='';
    push({level:.5,bands:[.1,.9]});
    for(let i=0;i<20&&!text.includes('song-audio');i++){const {value}=await reader.read();text+=new TextDecoder().decode(value);if(!text.includes('song-audio')){await new Promise(r=>setTimeout(r,20));push({level:.5,bands:[.1,.9]});}}
    controller.abort();
    assert.match(text,/song-audio/);
    nowPlaying.emit('state',{available:true,running:true,track:{title:'晴天',artist:'周杰伦',app:'QQ音乐',playing:true},error:''});
    await settle(s=>s.player.track?.title==='晴天');
    runtime.services.liveMessage({cmd:'DANMU_MSG',info:[[],'点歌 稻香',[7,'小红']]});
    await settle(s=>s.songs.length===1);
    runtime.services.liveMessage({cmd:'DANMU_MSG',info:[[],'过',[8,'观众',0]]});
    await new Promise(r=>setTimeout(r,150));
    assert.equal((await state()).current,null,'普通观众发「过」不切');
    runtime.services.liveMessage({cmd:'DANMU_MSG',info:[[],'过',[9,'房管',1]]});
    await settle(s=>s.current?.song==='稻香');
    await post('/api/song/action',{action:'configure',config:{cd:false}});
    assert.deepEqual(calls,['np-start','meter-start','np-stop','meter-stop']);
    assert.equal((await fetch(runtime.url+'/song/meter/')).status,200);
    assert.equal((await fetch(runtime.url+'/song/meter.js')).status,200);
  }finally{await runtime.close();}
});

test('字号、字体颜色、鼠标拖的布局：能存能恢复，乱填的不收', async t=>{
  const {dir,game}=await fixture(t);
  const c=game.snapshot().config;
  assert.equal(c.font_scale,100);assert.equal(c.text_color,'');assert.equal(c.sub_color,'');assert.deepEqual(c.layout,{});
  await game.action({action:'configure',config:{font_scale:140,text_color:'#FF6699',sub_color:'#123abc'}});
  await game.action({action:'layout',layout:{cd:{x:12.345,y:-8},now:{x:0,y:0},list:{x:-300,y:5}}});
  const saved=game.snapshot().config;
  assert.equal(saved.font_scale,140);assert.equal(saved.text_color,'#ff6699');
  assert.deepEqual(saved.layout,{cd:{x:12.3,y:-8},list:{x:-100,y:5}},'没动的不存，超出画面的收回来');
  await game.action({action:'configure',config:{title:'唱歌啦'}});
  assert.deepEqual(game.snapshot().config.layout,saved.layout,'改别的设置布局不丢');
  for(const bad of [{font_scale:30},{font_scale:300},{text_color:'red'},{sub_color:'#12345'},{layout:{cd:{x:'1',y:0}}},{layout:[]}])assert.throws(()=>normalizeConfig(bad));
  await assert.rejects(game.action({action:'layout',layout:{now:{x:NaN,y:1}}}),/布局无效/);
  await game.close();
  const again=await new SongRequest(dir).init();
  assert.equal(again.snapshot().config.sub_color,'#123abc');assert.deepEqual(again.snapshot().config.layout,saved.layout);
  await again.action({action:'layout',layout:{}});await again.action({action:'configure',config:{text_color:''}});
  assert.deepEqual(again.snapshot().config.layout,{});assert.equal(again.snapshot().config.text_color,'');
});

test('CD 唱片上的歌曲封面：画面按哈希地址取图，没有的 404', async t=>{
  const {EventEmitter}=require('node:events');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-song-cover-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const png=Buffer.from('89504e470d0a1a0a','hex'),hash='0123456789abcdef0123456789abcdef';
  const nowPlaying=Object.assign(new EventEmitter(),{state:{available:true,running:false,track:null,error:''},start(){},stop(){},cover:h=>h===hash?{type:'image/png',bytes:png}:null});
  const runtime=await startServer({dataDir:dir,seedDir:path.join(__dirname,'..','data'),nowPlaying});
  try{
    const ok=await fetch(runtime.url+'/api/song/cover/'+hash);
    assert.equal(ok.status,200);assert.equal(ok.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await ok.arrayBuffer()),png);
    assert.equal((await fetch(runtime.url+'/api/song/cover/'+'f'.repeat(32))).status,404);
    assert.equal((await fetch(runtime.url+'/api/song/cover/../../x')).status,404);
    await runtime.song.setPlayer({available:true,running:true,track:{title:'晴天',artist:'',app:'QQ音乐',playing:true,cover:hash},error:''});
    assert.equal(runtime.song.snapshot().player.track.cover,hash);
    await runtime.song.setPlayer({available:true,running:true,track:{title:'晴天',cover:'../evil'},error:''});
    assert.equal(runtime.song.snapshot().player.track.cover,'','不像哈希的不要');
  }finally{await runtime.close();}
});

test('点歌的人带头像：只收 B站/抖音 图床地址，晚到的头像补到排队和正在唱上，重启还在', async t=>{
  const {dir,game}=await fixture(t);
  await game.action({action:'configure',config:{cooldown_seconds:0}});
  const face='https://i0.hdslb.com/bfs/face/a.jpg';
  await game.receiveChat({...chat(1,'小兔','点歌 稻香'),face:'http://i0.hdslb.com/bfs/face/a.jpg'});
  await game.receiveChat({...chat(2,'路人','点歌 晴天'),face:'https://evil.example.com/x.jpg'});
  await game.receiveChat(chat(3,'晚到','点歌 七里香'));
  let s=game.snapshot();
  assert.equal(s.songs[0].face,face);
  assert.equal('face' in s.songs[1],false);
  assert.equal('face' in s.songs[2],false);
  await game.action({action:'next'});
  await game.receiveChat({...chat(3,'晚到','点歌 夜曲')});
  const late='https://p3.douyinpic.com/aweme/100x100/b.jpeg';
  await game.rememberFace({uid:3,face:late});
  await game.rememberFace({uid:9,face:late});
  await game.rememberFace({uid:1,face:'javascript:alert(1)'});
  s=game.snapshot();
  assert.equal(s.current.face,face);
  assert.deepEqual(s.songs.filter(x=>x.user==='晚到').map(x=>x.face),[late,late]);
  const again=await new SongRequest(dir).init();
  assert.equal(again.snapshot().songs.find(x=>x.user==='晚到').face,late);
});

test('音源：好几个播放器同时放时可以只跟其中一个，没打开就当没在放；换音源马上按新音源对排队', async t=>{
  const {game}=await fixture(t);
  await game.action({action:'configure',config:{cooldown_seconds:0,cd:true}});
  for(const [u,song] of [[1,'晴天'],[2,'稻香']])await game.receiveChat(chat(u,'观众'+u,'点歌 '+song));
  await game.action({action:'next'});
  const qq={id:'QQMusic.exe',title:'稻香',artist:'周杰伦',app:'QQ音乐',playing:true},chrome={id:'chrome.exe',title:'背景音乐',artist:'',app:'Chrome',playing:true},chrome2={...chrome,title:'另一个标签',playing:false};
  await game.setPlayer({available:true,running:true,tracks:[chrome,chrome2,qq]});
  let s=game.snapshot();
  assert.equal(s.player.track.app,'Chrome','自动：排第一个正在放的');
  assert.deepEqual(s.player.sources.map(x=>[x.id,x.app,x.title]),[['chrome.exe','Chrome','背景音乐'],['QQMusic.exe','QQ音乐','稻香']],'一个播放器一项');
  assert.equal(s.current.song,'晴天','Chrome 放的不在队里，不换');
  s=await game.action({action:'configure',config:{source:'QQMusic.exe',source_name:'QQ音乐'}});
  assert.equal(s.player.track.title,'稻香');
  assert.equal(s.current.song,'稻香','换成 QQ音乐 马上对上队里的稻香');
  await game.setPlayer({available:true,running:true,tracks:[chrome]});
  s=game.snapshot();
  assert.equal(s.player.track,null,'选的播放器关了：当没在放，不拿 Chrome 顶上');
  assert.equal(s.player.sources.length,1);
  assert.equal(s.config.source_name,'QQ音乐');
  s=await game.action({action:'configure',config:{source:''}});
  assert.equal(s.player.track.app,'Chrome');assert.equal(s.config.source_name,'');
  await assert.rejects(game.action({action:'configure',config:{source:'x'.repeat(201)}}));
});

test('声音来源：可以选机架的虚拟声卡，录音那边的设备列表和错误给控制台看，乱填的不收', async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-song-dev-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const devices=[];let watcher=null;
  const audioMeter={start(){},stop(){},setDevice(name){devices.push(name);},watch(fn){watcher=fn;fn({devices:[],device:'',error:''});}};
  const runtime=await startServer({dataDir:dir,seedDir:path.join(__dirname,'..','data'),nowPlaying:false,audioMeter});
  try{
    const post=(url,body)=>fetch(runtime.url+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const state=async()=>(await fetch(runtime.url+'/api/song/state')).json();
    const settle=async check=>{for(let i=0;i<50&&!check(await state());i++)await new Promise(r=>setTimeout(r,20));assert.ok(check(await state()));};
    await post('/api/features',{id:'song_request',enabled:true});
    await post('/api/song/action',{action:'configure',config:{cd:true}});
    assert.deepEqual(devices,[''],'默认听电脑扬声器');
    watcher({devices:['麦克风 (Realtek)','Line 1 (Virtual Audio Cable)'],device:'',error:''});
    await settle(s=>s.audio.devices.length===2&&s.audio.available);
    assert.equal((await post('/api/song/action',{action:'configure',config:{audio_device:' Line 1 (Virtual Audio Cable) '}})).status,200);
    assert.equal(devices.at(-1),'Line 1 (Virtual Audio Cable)');
    assert.equal((await state()).config.audio_device,'Line 1 (Virtual Audio Cable)');
    watcher({devices:['麦克风 (Realtek)'],device:'Line 1 (Virtual Audio Cable)',error:'找不到录音设备「Line 1 (Virtual Audio Cable)」'});
    await settle(s=>/找不到/.test(s.audio.error));
    assert.equal((await post('/api/song/action',{action:'configure',config:{audio_device:'x'.repeat(101)}})).status,400);
    await post('/api/song/action',{action:'configure',config:{audio_device:''}});
    assert.equal(devices.at(-1),'');
  }finally{await runtime.close();}
});

test('连唱挑战：换下一首自动 +1，控制台加减改清零，主播房管弹幕能改，观众发没用，重启还在', async t=>{
  const {dir,game}=await fixture(t);
  const {goalFrom}=require('../lib/song-request.cjs');
  assert.deepEqual(goalFrom('连唱＋２！','连唱'),{op:'add',n:2});
  assert.equal(goalFrom('连唱好听','连唱'),null);
  await game.action({action:'configure',config:{cooldown_seconds:0}});
  for(const [u,song] of [[1,'晴天'],[2,'稻香'],[3,'夜曲']])await game.receiveChat(chat(u,'观众'+u,'点歌 '+song));
  await game.action({action:'next'});
  assert.equal(game.snapshot().goal_count,0,'没开连唱不计数');
  await game.action({action:'configure',config:{goal:true}});
  await game.action({action:'next'});
  await game.action({action:'play',id:game.snapshot().songs[0].id});
  await game.action({action:'next'});
  assert.equal(game.snapshot().goal_count,2,'换上新歌才 +1，队里没歌了不加');
  await game.action({action:'goal',op:'add',n:5});
  await game.action({action:'goal',op:'add',n:-1});
  assert.equal(game.snapshot().goal_count,6);
  await game.action({action:'goal',op:'set',n:98});
  await assert.rejects(game.action({action:'goal',op:'set',n:1.5}));
  const manager=text=>game.receiveChat({...chat(9,'房管',text),manager:true});
  await manager('连唱+3');assert.equal(game.snapshot().goal_count,101);
  await game.receiveChat(chat(5,'观众','连唱 0'));assert.equal(game.snapshot().goal_count,101,'观众发没用');
  await manager('连唱目标 200');await manager('连唱标题 生日连唱');await manager('连唱 50');await manager('连唱关');
  let s=game.snapshot();
  assert.deepEqual([s.config.goal_target,s.config.goal_title,s.goal_count,s.config.goal],[200,'生日连唱',50,false]);
  assert.match(s.log[0].text,/房管：关掉了连唱显示/);
  await manager('连唱开');await manager('连唱清零');await manager('连唱-1');
  assert.equal(game.snapshot().goal_count,0,'不会减到负数');
  await game.action({action:'goal',op:'set',n:12});
  await game.action({action:'configure',config:{goal_auto:false}});
  await game.receiveChat(chat(6,'观众6','点歌 七里香'));await game.action({action:'next'});
  assert.equal(game.snapshot().goal_count,12,'关了自动就不加');
  for(const bad of [{goal_target:0},{goal_target:10000},{goal_title:'x'.repeat(13)},{goal_command:''},{goal_command:'连 唱'},{goal_command:'点歌'},{goal:'yes'}])await assert.rejects(game.action({action:'configure',config:bad}),String(JSON.stringify(bad)));
  const again=await new SongRequest(dir).init();
  s=again.snapshot();
  assert.deepEqual([s.goal_count,s.config.goal,s.config.goal_target,s.config.goal_title],[12,true,200,'生日连唱']);
  assert.deepEqual(normalizeConfig({}).goal_command,'连唱');
});
