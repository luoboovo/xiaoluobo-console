const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {NumberBomb,normalizeConfig,MAX_PLAYERS}=require('../lib/number-bomb.cjs');
const {startServer}=require('../server.cjs');
const {WebSocket}=require('ws');

async function fixture(t,random=()=>41){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-bomb-'));
  t.after(()=>removeDir(dir));
  let now=100000;
  return {dir,game:await new NumberBomb(dir,{random,now:()=>now}).init(),advance:ms=>now+=ms};
}
async function removeDir(dir){assert.ok(path.resolve(dir).startsWith(path.join(path.resolve(os.tmpdir()),'luobo-bomb-')));await fs.rm(dir,{recursive:true,force:true});}
const chat=(game,uid,text,user='观众',face='')=>game.receiveChat({uid,text,user,face});
test('范围、口令和操作验证，空名单不能开始',async t=>{
  assert.deepEqual(normalizeConfig(),{keyword:'参与数字炸弹',min:1,max:100,user_cooldown_seconds:3,guess_mode:'free',scene:'classic',layout:{},restart_command:'重开',restart_users:[]});
  for(const input of [{keyword:''},{keyword:'x'.repeat(41)},{min:-1},{min:100},{max:1},{max:1000000},{max:1.5},{min:'1'},{user_cooldown_seconds:-1},{user_cooldown_seconds:61},{user_cooldown_seconds:'3'},{guess_mode:'unknown'},{guess_mode:true},null])assert.throws(()=>normalizeConfig(input));
  const {game}=await fixture(t);
  await assert.rejects(game.action({action:'start'}),/至少需要/);
  await assert.rejects(game.action({action:'resume'}),/没有暂停/);
  await assert.rejects(game.action({action:'unknown'}));
  await game.action({action:'configure',config:{keyword:' 炸弹 ',min:0,max:999999}});
  assert.equal(game.snapshot().config.keyword,'炸弹');
});
test('自动报名、准确匹配、长账号去重、同名不合并与头像过滤',async t=>{
  const {game}=await fixture(t);
  await chat(game,'1','我要参与数字炸弹');assert.equal(game.state.players.length,0);
  await Promise.all([chat(game,'1234567890123456788','参与数字炸弹'),chat(game,'1234567890123456789','参与数字炸弹'),chat(game,'1234567890123456789','参与数字炸弹')]);
  assert.equal(game.state.players.length,2);
  await chat(game,0,'参与数字炸弹','无ID');await chat(game,0,'参与数字炸弹','无ID');
  assert.equal(game.state.players.length,3);
  await chat(game,'evil','参与数字炸弹','<img onerror=alert(1)>','http://127.0.0.1/secret');
  assert.equal(game.state.players.at(-1).face,'');
  await chat(game,'evil','你好','观众','http://i0.hdslb.com/face.png');
  assert.equal(game.state.players.at(-1).face,'https://i0.hdslb.com/face.png');
  await game.rememberFace({uid:'evil',face:'https://i0.hdslb.com/late.png'});assert.equal(game.state.players.at(-1).face,'https://i0.hdslb.com/late.png');
  await game.rememberFace({uid:'evil',face:'https://evil.com/a.png'});assert.equal(game.state.players.at(-1).face,'https://i0.hdslb.com/late.png');
  await Promise.all(Array.from({length:MAX_PLAYERS+1},(_,i)=>chat(game,'more'+i,'参与数字炸弹')));
  assert.equal(game.state.players.length,MAX_PLAYERS);
});
test('名单锁定、纯数字解析、范围收紧、并发按到达顺序、只爆炸一次',async t=>{
  const {game}=await fixture(t);await game.action({action:'configure',config:{user_cooldown_seconds:0}});await chat(game,'a','参与数字炸弹','甲');await chat(game,'b','参与数字炸弹','乙');
  await game.action({action:'start'});assert.equal(game.state.round.secret,42);assert.equal('secret' in game.snapshot().round,false);
  await chat(game,'c','参与数字炸弹');await chat(game,'c','42');assert.equal(game.state.players.length,2);assert.equal(game.state.round.count,0);
  for(const text of ['42abc','4.2','1e2','-1','1000000','猜42','４２'])await chat(game,'a',text);
  assert.equal(game.state.round.count,0);
  await chat(game,'a','30');assert.equal(game.state.round.min,31);
  await Promise.all([chat(game,'a','60'),chat(game,'b','70'),chat(game,'b','41')]);
  assert.equal(game.state.round.max,59);assert.equal(game.state.round.min,42);assert.equal(game.state.round.count,3);
  await chat(game,'a','30');assert.equal(game.state.players[0].message.kind,'outside');assert.equal(game.state.round.count,3);
  await assert.rejects(game.action({action:'configure',config:{max:500}}));await assert.rejects(game.action({action:'start'}));
  await Promise.all([chat(game,'b',' 42 '),chat(game,'a','42')]);
  const s=game.snapshot();assert.equal(s.phase,'exploded');assert.equal(s.round.secret,42);assert.equal(s.round.loser_id,'uid:b');assert.equal(s.round.count,4);
  assert.equal(s.players[1].message.kind,'hit');
  await chat(game,'a','88');assert.equal(game.state.round.count,4);
  await game.action({action:'reset'});assert.equal(game.state.phase,'enrolling');assert.equal(game.state.round,null);assert.equal(game.state.players.length,0);
});
test('范围包含两端且均可成为炸弹，最窄范围仍能结算',async t=>{
  for(const offset of [0,1]){
    const {game}=await fixture(t,()=>offset);await game.action({action:'configure',config:{min:0,max:1,user_cooldown_seconds:0}});
    await chat(game,'a','参与数字炸弹');await game.action({action:'start'});
    await chat(game,'a',String(1-offset));assert.equal(game.state.round.min,offset);assert.equal(game.state.round.max,offset);
    await chat(game,'a',String(offset));assert.equal(game.snapshot().phase,'exploded');
  }
});
test('暂停、重启恢复、平台停用与写入失败回滚',async t=>{
  const {game,dir}=await fixture(t);await game.action({action:'configure',config:{user_cooldown_seconds:0}});await chat(game,'a','参与数字炸弹');await game.action({action:'start'});await chat(game,'a','20');
  const restored=await new NumberBomb(dir).init();assert.equal(restored.state.phase,'paused');assert.equal(restored.state.round.secret,42);assert.equal(restored.state.round.min,21);
  await chat(restored,'a','42');assert.equal(restored.state.round.count,1);
  await restored.action({action:'resume'});await restored.deactivate();assert.equal(restored.state.phase,'paused');
  const original=restored.file;restored.file=dir;await assert.rejects(restored.action({action:'reset'}));assert.equal(restored.state.phase,'paused');assert.equal(restored.state.players.length,1);
  restored.file=original;await restored.action({action:'resume'});await chat(restored,'a','42');assert.equal(restored.state.phase,'exploded');
});
test('本地API、真实消息入口、独立网页事件与平台隔离',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-bomb-http-'));
  const runtime=await startServer({featuresOn:true, dataDir:dir,seedDir:path.join(__dirname,'../data')});
  t.after(async()=>{await runtime.close();await removeDir(dir);});
  const get=route=>fetch(runtime.url+route),post=(route,body,platform)=>fetch(runtime.url+route,{method:'POST',headers:{'Content-Type':'application/json',...(platform?{'X-Luobo-Platform':platform}:{})},body:JSON.stringify(body)});
  for(const route of ['/number-bomb/','/number-bomb/game.js','/number-bomb/game.css','/number-bomb-console.js','/number-bomb-console.css'])assert.equal((await get(route)).status,200,route);
  const socket=new WebSocket(runtime.url.replace('http:','ws:')+'/api/events/socket?bomb=1',{origin:runtime.url}),frames=[];
  socket.on('message',message=>frames.push(String(message)));t.after(()=>socket.terminate());
  await new Promise((resolve,reject)=>{socket.once('message',resolve);socket.once('error',reject);});
  runtime.services.emit('event',{type:'chat',uid:'a',user:'甲',text:'参与数字炸弹',face:'https://i0.hdslb.com/a.png'});
  await post('/api/number-bomb/action',{action:'start'});
  const snapshot=await (await get('/api/number-bomb/state')).json();assert.equal(snapshot.players.length,1);assert.equal(snapshot.phase,'running');assert.equal('secret' in snapshot.round,false);
  assert.equal((await post('/api/number-bomb/action',{action:'pause'},'douyin')).status,409);
  await post('/api/platform',{platform:'douyin'});
  assert.equal((await (await get('/api/number-bomb/state')).json()).players.length,0);
  await post('/api/platform',{platform:'bilibili'});
  assert.equal((await (await get('/api/number-bomb/state')).json()).phase,'paused');
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.ok(frames.every(frame=>!/^event: (state|noodle|lottery|feeding|message)$/m.test(frame)));
  assert.equal(frames.some(frame=>frame.includes('"secret"')),false);
  socket.terminate();
});
test('桌面独立窗口仅允许本地数字炸弹画面',async()=>{
  const source=await fs.readFile(path.join(__dirname,'../desktop.cjs'),'utf8');
  const body=source.split('window.webContents.setWindowOpenHandler(({ url }) => {')[1].split('\n    });')[0];
  const runtime={url:'http://127.0.0.1:3181',overtime:{state:{config:{gift_panels:[]}}}},policy=vm.runInNewContext('({url})=>{'+body+'}',{runtime});
  const accepted=policy({url:runtime.url+'/number-bomb/'});assert.equal(accepted.action,'allow');assert.equal(accepted.overrideBrowserWindowOptions.webPreferences.sandbox,true);
  for(const url of ['https://evil.com/number-bomb/',runtime.url+'.evil/number-bomb/',runtime.url+'/number-bomb/evil'])assert.equal(policy({url}).action,'deny');
});
test('每个账号可多次猜数，默认CD三秒、各自计时、聊天和越界不消耗或延长CD',async t=>{
  const {game,advance,dir}=await fixture(t);
  await chat(game,'a','参与数字炸弹');await chat(game,'b','参与数字炸弹');await game.action({action:'start'});
  await chat(game,'a','10');assert.equal(game.state.round.count,1);
  await chat(game,'a','20');assert.equal(game.state.players[0].message.kind,'cooldown');assert.equal(game.state.round.count,1);
  await chat(game,'b','90');assert.equal(game.state.round.count,2);
  advance(2999);await chat(game,'a','20');assert.equal(game.state.round.count,2);
  await chat(game,'a','你好');await chat(game,'a','100');assert.equal(game.state.players[0].message.kind,'outside');
  advance(1);await chat(game,'a','20');assert.equal(game.state.round.count,3);assert.equal(game.state.round.min,21);
  const restored=await new NumberBomb(dir,{now:()=>103000}).init();await restored.action({action:'resume'});
  await chat(restored,'a','30');assert.equal(restored.state.round.count,3);assert.equal(restored.state.players[0].message.kind,'cooldown');
  advance(3000);await chat(game,'a','30');assert.equal(game.state.round.count,4);
  await game.action({action:'reset'});await game.action({action:'configure',config:{user_cooldown_seconds:0.5}});
  await chat(game,'a','参与数字炸弹');await game.action({action:'start'});await chat(game,'a','10');
  advance(499);await chat(game,'a','20');assert.equal(game.state.round.count,1);advance(1);await chat(game,'a','20');assert.equal(game.state.round.count,2);
});
test('数字格保留每次猜数对应的头像，超过最近20条与重启后仍保留，兼容旧存档',async t=>{
  const {game,dir}=await fixture(t,()=>98);await game.action({action:'configure',config:{user_cooldown_seconds:0}});
  await chat(game,'a','参与数字炸弹');await game.action({action:'start'});
  for(let value=1;value<=25;value++)await chat(game,'a',String(value));
  assert.equal(game.state.round.guesses.length,20);assert.equal(Object.keys(game.state.round.guessed_by).length,25);
  assert.equal(game.state.round.guessed_by[1],'uid:a');assert.equal(game.state.round.guessed_by[25],'uid:a');
  const restored=await new NumberBomb(dir).init();assert.equal(restored.state.round.guessed_by[1],'uid:a');
  const legacy=structuredClone(game.state);delete legacy.round.guessed_by;await fs.writeFile(game.file,JSON.stringify(legacy));
  const migrated=await new NumberBomb(dir).init();assert.equal(migrated.state.round.guessed_by[25],'uid:a');
  await migrated.action({action:'reset'});assert.equal(migrated.snapshot().round,null);
});
test('排队按排序后的名单开始，只有当前玩家能猜数，依次轮转且不能抢猜炸弹',async t=>{
  const {game}=await fixture(t);await game.action({action:'configure',config:{guess_mode:'queue',user_cooldown_seconds:0}});
  for(const uid of ['a','b','c'])await chat(game,uid,'参与数字炸弹');
  await game.action({action:'reorder',ids:['uid:c','uid:a','uid:b']});await game.action({action:'start'});
  assert.equal(game.snapshot().round.turn_id,'uid:c');
  await chat(game,'a','42');assert.equal(game.state.phase,'running');assert.equal(game.state.round.count,0);assert.equal(game.state.players.find(p=>p.id==='uid:a').message.kind,'turn');
  await Promise.all([chat(game,'c','10'),chat(game,'c','20')]);assert.equal(game.state.round.count,1);assert.equal(game.state.round.turn_id,'uid:a');
  await chat(game,'a','90');assert.equal(game.state.round.turn_id,'uid:b');
  await chat(game,'b','20');assert.equal(game.state.round.turn_id,'uid:c');
  await chat(game,'c','42');assert.equal(game.state.phase,'exploded');assert.equal(game.state.round.loser_id,'uid:c');
  await assert.rejects(game.action({action:'reorder',ids:['uid:a','uid:b','uid:c']}),/已结束/);
});
test('排队时越界、非数字、CD和未轮到均不换人，只有有效数字推进',async t=>{
  const {game,advance}=await fixture(t);await game.action({action:'configure',config:{guess_mode:'queue'}});
  await chat(game,'a','参与数字炸弹');await chat(game,'b','参与数字炸弹');await game.action({action:'start'});
  await chat(game,'a','10');await chat(game,'b','90');assert.equal(game.state.round.turn_id,'uid:a');
  await chat(game,'a','20');assert.equal(game.state.players[0].message.kind,'cooldown');assert.equal(game.state.round.count,2);
  await chat(game,'a','你好');await chat(game,'a','100');await chat(game,'b','42');assert.equal(game.state.round.turn_id,'uid:a');assert.equal(game.state.phase,'running');
  advance(2999);await chat(game,'a','20');assert.equal(game.state.round.count,2);
  advance(1);await chat(game,'a','20');assert.equal(game.state.round.turn_id,'uid:b');
  await chat(game,'b','42');assert.equal(game.state.phase,'exploded');assert.equal(game.state.round.count,4);
});
test('拖动排序验证完整名单，保留当前玩家，暂停重启和保存失败均不丢顺序',async t=>{
  const {game,dir}=await fixture(t);await assert.rejects(game.action({action:'reorder',ids:[]}),/排队模式/);
  await game.action({action:'configure',config:{guess_mode:'queue',user_cooldown_seconds:0}});
  for(const uid of ['a','b','c'])await chat(game,uid,'参与数字炸弹');
  for(const ids of [null,['uid:a','uid:a','uid:c'],['uid:a','uid:b'],['uid:a','uid:b','uid:unknown']])await assert.rejects(game.action({action:'reorder',ids}),/完整名单/);
  assert.deepEqual(game.state.players.map(p=>p.id),['uid:a','uid:b','uid:c']);
  await game.action({action:'start'});await game.action({action:'reorder',ids:['uid:c','uid:a','uid:b']});assert.equal(game.state.round.turn_id,'uid:a');
  await chat(game,'a','10');assert.equal(game.state.round.turn_id,'uid:b');
  await game.action({action:'pause'});await game.action({action:'reorder',ids:['uid:b','uid:c','uid:a']});
  const restored=await new NumberBomb(dir).init();assert.equal(restored.state.config.guess_mode,'queue');assert.equal(restored.state.round.turn_id,'uid:b');assert.deepEqual(restored.state.players.map(p=>p.id),['uid:b','uid:c','uid:a']);
  restored.file=dir;await assert.rejects(restored.action({action:'reorder',ids:['uid:a','uid:b','uid:c']}));assert.deepEqual(restored.state.players.map(p=>p.id),['uid:b','uid:c','uid:a']);assert.equal(restored.state.round.turn_id,'uid:b');
  restored.file=game.file;await restored.action({action:'resume'});await chat(restored,'b','20');assert.equal(restored.state.round.turn_id,'uid:c');
  const legacy=structuredClone(restored.state);delete legacy.config.guess_mode;delete legacy.round.turn_id;await fs.writeFile(game.file,JSON.stringify(legacy));
  const migrated=await new NumberBomb(dir).init();assert.equal(migrated.state.config.guess_mode,'free');assert.equal(migrated.state.round.turn_id,'uid:b');
});
test('排队单人仍可循环猜数，遵守CD',async t=>{
  const {game,advance}=await fixture(t);await game.action({action:'configure',config:{guess_mode:'queue'}});
  await chat(game,'a','参与数字炸弹');await game.action({action:'start'});await chat(game,'a','10');
  assert.equal(game.state.round.turn_id,'uid:a');await chat(game,'a','20');assert.equal(game.state.round.count,1);
  advance(3000);await chat(game,'a','20');assert.equal(game.state.round.count,2);assert.equal(game.state.round.turn_id,'uid:a');
});
test('重开本轮保留名单换新炸弹，报名阶段不能重开',async t=>{
  let next=41;const {game}=await fixture(t,()=>next);await game.action({action:'configure',config:{guess_mode:'queue',user_cooldown_seconds:0}});
  await assert.rejects(game.action({action:'restart'}),/开始游戏/);
  for(const uid of ['a','b'])await chat(game,uid,'参与数字炸弹');
  await game.action({action:'start'});await chat(game,'a','10');await chat(game,'b','42');assert.equal(game.state.phase,'exploded');
  next=69;await game.action({action:'restart'});
  assert.equal(game.state.phase,'running');assert.equal(game.state.round.secret,70);assert.equal(game.state.round.count,0);assert.deepEqual(game.state.round.guesses,[]);
  assert.equal(game.state.round.loser_id,null);assert.equal(game.state.round.turn_id,'uid:a');assert.deepEqual(game.state.players.map(p=>p.id),['uid:a','uid:b']);
  assert.ok(game.state.players.every(p=>!p.message));
  await chat(game,'a','50');await game.action({action:'pause'});await game.action({action:'restart'});assert.equal(game.state.phase,'running');assert.equal(game.state.round.count,0);assert.equal(game.state.round.min,1);
});
test('踢人：移出名单、轮到的人被踢自动换人、重新报名前不能再加入',async t=>{
  const {game,dir}=await fixture(t);await game.action({action:'configure',config:{guess_mode:'queue',user_cooldown_seconds:0}});
  for(const uid of ['a','b','c'])await chat(game,uid,'参与数字炸弹');
  await game.action({action:'kick',id:'uid:b'});assert.deepEqual(game.state.players.map(p=>p.id),['uid:a','uid:c']);
  await chat(game,'b','参与数字炸弹');assert.equal(game.state.players.length,2);
  await assert.rejects(game.action({action:'kick',id:'uid:b'}),/不在名单/);
  assert.equal('kicked' in game.snapshot(),false);
  await game.action({action:'start'});await game.action({action:'kick',id:'uid:a'});assert.equal(game.state.round.turn_id,'uid:c');
  await chat(game,'a','10');assert.equal(game.state.round.count,0);
  await chat(game,'d','参与数字炸弹');assert.equal(game.state.players.length,1);assert.equal(game.state.waiting.length,1);
  const restored=await new NumberBomb(dir).init();assert.deepEqual(restored.state.kicked,['uid:b','uid:a']);assert.equal(restored.state.round.turn_id,'uid:c');
  await game.action({action:'kick',id:'uid:c'});assert.equal(game.state.phase,'enrolling');assert.equal(game.state.round,null);
  await chat(game,'a','参与数字炸弹');assert.deepEqual(game.state.players.map(p=>p.id),['uid:d']);
  await game.action({action:'reset'});await chat(game,'a','参与数字炸弹');assert.equal(game.state.players.length,1);
});
test('踢人：最后一位被踢时轮到第一位，爆炸后不能踢踩中的人',async t=>{
  const {game}=await fixture(t);await game.action({action:'configure',config:{guess_mode:'queue',user_cooldown_seconds:0}});
  for(const uid of ['a','b','c'])await chat(game,uid,'参与数字炸弹');
  await game.action({action:'start'});await chat(game,'a','10');await chat(game,'b','20');assert.equal(game.state.round.turn_id,'uid:c');
  await game.action({action:'kick',id:'uid:c'});assert.equal(game.state.round.turn_id,'uid:a');
  await chat(game,'a','42');assert.equal(game.state.phase,'exploded');
  await assert.rejects(game.action({action:'kick',id:'uid:a'}),/重开/);
  await game.action({action:'kick',id:'uid:b'});assert.deepEqual(game.state.players.map(p=>p.id),['uid:a']);
});
test('主播点数字介入：不占排队、不受CD、踩中由主播爆炸',async t=>{
  const {game,dir}=await fixture(t);await game.action({action:'configure',config:{guess_mode:'queue'}});
  await assert.rejects(game.action({action:'guess',value:10}),/还没开始/);
  for(const uid of ['a','b'])await chat(game,uid,'参与数字炸弹');
  await game.action({action:'start'});await chat(game,'a','10');assert.equal(game.state.round.turn_id,'uid:b');
  await game.action({action:'guess',value:90});await game.action({action:'guess',value:20});
  assert.equal(game.state.round.turn_id,'uid:b');assert.equal(game.state.round.min,21);assert.equal(game.state.round.max,89);
  assert.equal(game.state.round.guessed_by[90],'host');assert.equal(game.state.round.guesses[0].name,'主播');
  for(const value of [20,90,10.5,'50',null])await assert.rejects(game.action({action:'guess',value}),/排除/);
  await game.action({action:'pause'});await assert.rejects(game.action({action:'guess',value:50}),/暂停/);await game.action({action:'resume'});
  const snap=await game.action({action:'guess',value:42});
  assert.equal(snap.phase,'exploded');assert.equal(snap.round.loser_id,'host');assert.equal(snap.host.name,'主播');assert.equal(snap.round.secret,42);
  const restored=await new NumberBomb(dir).init();assert.equal(restored.state.phase,'exploded');assert.equal(restored.state.round.loser_id,'host');
  await assert.rejects(game.action({action:'guess',value:50}),/还没开始/);
});
test('主播点数字走本地接口，平台切换后拒绝',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-bomb-http2-'));
  const runtime=await startServer({featuresOn:true,dataDir:dir,seedDir:path.join(__dirname,'../data')});
  t.after(async()=>{await runtime.close();await removeDir(dir);});
  runtime.numberBomb.random=()=>41;
  const post=(body,platform)=>fetch(runtime.url+'/api/number-bomb/action',{method:'POST',headers:{'Content-Type':'application/json',...(platform?{'X-Luobo-Platform':platform}:{})},body:JSON.stringify(body)});
  runtime.services.emit('event',{type:'chat',uid:'a',user:'甲',text:'参与数字炸弹'});
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal((await post({action:'start'})).status,200);
  const ok=await (await post({action:'guess',value:30},'bilibili')).json();assert.equal(ok.state.round.min,31);assert.equal(ok.state.round.guesses[0].id,'host');
  assert.equal((await post({action:'guess',value:50},'douyin')).status,409);
  assert.equal((await post({action:'guess',value:5})).status,400);
  const kicked=await (await post({action:'kick',id:'uid:a'})).json();assert.equal(kicked.state.phase,'enrolling');
});
test('场景和布局随时可改、会存档，配置时不会被覆盖',async t=>{
  const {game,dir}=await fixture(t);
  for(const input of [{scene:'disco'},{layout:{left:{x:'1',y:0}}},{layout:[]}])assert.throws(()=>normalizeConfig(input));
  assert.deepEqual(normalizeConfig({layout:{left:{x:9999,y:-12.4},right:{x:0,y:0},other:{x:1,y:1}}}).layout,{left:{x:1280,y:-12}});
  await chat(game,'a','参与数字炸弹');await game.action({action:'start'});
  await game.action({action:'scene',scene:'tavern'});
  await game.action({action:'layout',layout:{board:{x:30,y:-10},range:{x:0,y:600}}});
  await assert.rejects(game.action({action:'scene',scene:'nope'}),/场景无效/);
  assert.equal(game.snapshot().config.scene,'tavern');assert.deepEqual(game.snapshot().config.layout,{board:{x:30,y:-10},range:{x:0,y:600}});
  await game.action({action:'reset'});await game.action({action:'configure',config:{min:5,scene:'ocean',layout:{}}});
  const restored=await new NumberBomb(dir).init();
  assert.equal(restored.state.config.min,5);assert.equal(restored.state.config.scene,'tavern');assert.deepEqual(restored.state.config.layout,{board:{x:30,y:-10},range:{x:0,y:600}});
});
test('主播报名后点数字算主播账号：排队要等轮到、会推进顺序、算 CD',async t=>{
  const {game,advance}=await fixture(t,()=>41);
  await game.action({action:'configure',config:{guess_mode:'queue',user_cooldown_seconds:3}});
  await chat(game,'a','参与数字炸弹','甲');
  await game.action({action:'host_join',anchor:{uid:'777'}});
  assert.equal(game.state.host_id,'uid:777');assert.deepEqual(game.state.players.map(p=>p.id),['uid:a','uid:777']);
  await game.action({action:'host_join',anchor:{uid:'777'}});assert.equal(game.state.players.length,2);
  await game.action({action:'start'});
  await assert.rejects(game.action({action:'guess',value:10}),/还没轮到主播，现在轮到 甲/);
  await chat(game,'a','20');assert.equal(game.state.round.turn_id,'uid:777');
  await game.action({action:'guess',value:60});
  const host=game.state.players.find(p=>p.id==='uid:777');
  assert.equal(game.state.round.max,59);assert.equal(game.state.round.guessed_by[60],'uid:777');assert.equal(host.message.kind,'high');
  assert.equal(game.state.round.turn_id,'uid:a');
  // 主播打字也是同一个人
  advance(5000);await chat(game,'a','30');await chat(game,'777','50','主播本人');assert.equal(game.state.round.max,49);assert.equal(game.state.round.turn_id,'uid:a');
  // 自由模式算 CD
  await game.action({action:'reset'});assert.equal(game.state.host_id,null);
  await game.action({action:'configure',config:{guess_mode:'free'}});
  await chat(game,'a','参与数字炸弹','甲');await game.action({action:'host_join'});assert.equal(game.state.host_id,'host:self');
  await game.action({action:'start'});await game.action({action:'guess',value:10});
  await assert.rejects(game.action({action:'guess',value:11}),/主播 CD 中/);
  advance(3000);await game.action({action:'guess',value:11});assert.equal(game.state.round.min,12);
  // 取消主播标记：回到随时介入
  await game.action({action:'set_host',id:null});await game.action({action:'guess',value:12});assert.equal(game.state.round.guessed_by[12],'host');
  await assert.rejects(game.action({action:'set_host',id:'uid:nobody'}));
  await game.action({action:'set_host',id:'uid:a'});await game.action({action:'kick',id:'uid:a'});assert.equal(game.state.host_id,null);
});
test('B站主播用自己账号打口令报名，自动认出是主播',async t=>{
  const {game,dir}=await fixture(t);
  await game.receiveChat({uid:'9',text:'参与数字炸弹',user:'萝卜主播',face:'',anchor:true});
  assert.equal(game.state.host_id,'uid:9');
  const restored=await new NumberBomb(dir).init();assert.equal(restored.state.host_id,'uid:9');
});
test('按直播间主播账号认主播：已报名的人发弹幕会被认出，抖音隐藏 uid 也能对回主播',async t=>{
  const {game}=await fixture(t,()=>41);
  await game.action({action:'configure',config:{guess_mode:'queue',user_cooldown_seconds:0}});
  await chat(game,'5','参与数字炸弹','路人');await chat(game,'9','参与数字炸弹','主播小号');
  assert.equal(game.state.host_id,null);
  await game.receiveChat({uid:'9',text:'大家好',user:'主播小号',face:'',anchor:true});
  assert.equal(game.state.host_id,'uid:9');
  await game.action({action:'reset'});
  await game.action({action:'host_join',anchor:{uid:'123',name:'萝卜主播',face:'https://evil.example/a.png'}});
  assert.deepEqual(game.state.players,[{id:'uid:123',name:'萝卜主播',face:''}]);assert.equal(game.state.host_id,'uid:123');
  await chat(game,'5','参与数字炸弹','路人');await game.action({action:'start'});
  // 抖音没给真实 uid，但账号比对认出是主播：算主播那一位
  await game.receiveChat({uid:'111111',text:'30',user:'萝卜主播',face:'',anchor:true});
  assert.equal(game.state.round.guessed_by[30],'uid:123');assert.equal(game.state.players.length,2);assert.equal(game.state.round.turn_id,'uid:5');
});
test('游戏中发口令进候补，下一局（重开）自动加入名单末尾，被踢的人不能候补',async t=>{
  const {game,dir}=await fixture(t);await game.action({action:'configure',config:{user_cooldown_seconds:0}});
  await chat(game,'a','参与数字炸弹','甲');await chat(game,'b','参与数字炸弹','乙');await game.action({action:'start'});
  await chat(game,'c','参与数字炸弹','丙','https://i0.hdslb.com/c.png');await chat(game,'c','参与数字炸弹','丙');
  assert.deepEqual(game.snapshot().waiting.map(p=>p.name),['丙']);assert.equal(game.state.players.length,2);
  await chat(game,'c','42');assert.equal(game.state.round.count,0);
  await game.action({action:'kick',id:'uid:b'});await chat(game,'b','参与数字炸弹');assert.equal(game.state.waiting.length,1);
  await game.action({action:'pause'});await chat(game,'d','参与数字炸弹','丁');assert.equal(game.state.waiting.length,2);
  const restored=await new NumberBomb(dir).init();assert.equal(restored.state.waiting.length,2);
  await game.action({action:'resume'});await chat(game,'a','42');assert.equal(game.state.phase,'exploded');
  await chat(game,'e','参与数字炸弹','戊');assert.equal(game.state.waiting.length,3);
  await game.action({action:'kick',id:'uid:e'});assert.equal(game.state.waiting.length,2);
  await game.action({action:'restart'});
  assert.deepEqual(game.state.players.map(p=>p.name),['甲','丙','丁']);assert.equal(game.state.waiting.length,0);assert.equal(game.state.players[1].face,'https://i0.hdslb.com/c.png');
  await chat(game,'f','参与数字炸弹');await game.action({action:'reset'});assert.equal(game.state.waiting.length,0);
});
test('只剩候补的人也能重开；名单满额时候补也算人数',async t=>{
  const {game}=await fixture(t);
  await chat(game,'a','参与数字炸弹');await game.action({action:'start'});await chat(game,'b','参与数字炸弹');
  await game.action({action:'kick',id:'uid:a'});assert.equal(game.state.phase,'enrolling');
  // 最后一位被踢回到报名阶段：候补的人直接转成已报名
  assert.deepEqual(game.state.players.map(p=>p.id),['uid:b']);assert.equal(game.state.waiting.length,0);
  await game.action({action:'start'});
  await Promise.all(Array.from({length:MAX_PLAYERS+5},(_,i)=>chat(game,'w'+i,'参与数字炸弹')));
  assert.equal(game.state.players.length+game.state.waiting.length,MAX_PLAYERS);
});
test('弹幕重开：只有名单里的昵称和主播本人能重开，任何阶段都能开下一局，3秒内不重复',async t=>{
  const {game,advance}=await fixture(t);
  assert.throws(()=>normalizeConfig({restart_command:'42'}),/纯数字/);assert.throws(()=>normalizeConfig({restart_command:'参与数字炸弹'}),/一样/);
  assert.throws(()=>normalizeConfig({restart_users:Array.from({length:21},(_,i)=>'u'+i)}),/最多/);
  await chat(game,'a','参与数字炸弹','甲');
  await chat(game,'x','重开','房管');assert.equal(game.state.phase,'enrolling');
  await game.action({action:'restart_rule',restart_users:[' 房管 ','房管','']});assert.deepEqual(game.state.config.restart_users,['房管']);
  await chat(game,'x','重开','房管');assert.equal(game.state.phase,'running');assert.equal(game.state.round.started_by,'房管');
  await chat(game,'a','30','甲');assert.equal(game.state.round.count,1);
  await chat(game,'x','重开','房管');assert.equal(game.state.round.count,1);
  advance(3000);await chat(game,'y','重开','路人');assert.equal(game.state.round.count,1);
  await chat(game,'b','参与数字炸弹','乙');await chat(game,'x','重开','房管');
  assert.equal(game.state.round.count,0);assert.deepEqual(game.state.players.map(p=>p.name),['甲','乙']);
  await chat(game,'a','42','甲');assert.equal(game.state.phase,'exploded');
  advance(3000);await game.receiveChat({uid:'z',user:'主播自己',text:'重开',anchor:true});assert.equal(game.state.phase,'running');assert.equal(game.state.round.started_by,'主播自己');
  await game.action({action:'restart_rule',restart_command:'再来'});advance(3000);
  await chat(game,'x','重开','房管');assert.equal(game.state.round.started_by,'主播自己');
  await chat(game,'x','再来','房管');assert.equal(game.state.round.started_by,'房管');
  await game.action({action:'configure',config:{keyword:'炸'}}).catch(()=>{});assert.equal(game.state.config.restart_command,'再来');
});
