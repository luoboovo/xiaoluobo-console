const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {DrawGuess,normalizeConfig,normalizeText}=require('../lib/draw-guess.cjs');
const {startServer}=require('../server.cjs');
const {WebSocket}=require('ws');

const PREFIX='luobo-draw-';
async function removeDir(dir){assert.ok(path.resolve(dir).startsWith(path.join(path.resolve(os.tmpdir()),PREFIX)));await fs.rm(dir,{recursive:true,force:true});}
async function fixture(t,{host=false}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),PREFIX));t.after(()=>removeDir(dir));
  let now=1000000,tokens=0;
  const game=await new DrawGuess(dir,{random:n=>0,now:()=>now,token:()=>'tok'+(++tokens)}).init();
  if(!host)await game.action({action:'host_join',on:false});
  return {dir,game,advance:ms=>now+=ms,at:()=>now};
}
const chat=(game,uid,text,user='观众'+uid)=>game.receiveChat({uid,text,user});
async function enroll(game,n){for(let i=1;i<=n;i++)await chat(game,String(i),'参加你画我猜');}

test('设置校验与猜词比对',()=>{
  const c=normalizeConfig();
  assert.equal(c.keyword,'参加你画我猜');assert.deepEqual(c.points,[5,3,1]);assert.equal(c.drawer_points,2);
  for(const input of [{keyword:''},{choose_seconds:2},{draw_seconds:1000},{rounds:0},{points:[]},{points:[-1]},{drawer_points:1.5},{topics:['nope']},{topics:[]},{show_qr:'yes'},{custom_words:['x'.repeat(13)]}])assert.throws(()=>normalizeConfig(input));
  // 只选自定义主题但没词 → 报错；有词 → 只剩自定义
  assert.throws(()=>normalizeConfig({topics:['custom']}));
  assert.deepEqual(normalizeConfig({topics:['custom'],custom_words:'小萝卜，加班机\n小萝卜'}).custom_words,['小萝卜','加班机']);
  assert.equal(normalizeText(' 是 苹果吗？！ '),'是苹果吗');
  assert.equal(normalizeText('ＡＢＣ'),'abc');
});

test('弹幕报名按顺序拿号码，口令要完全一致，踢出的号码空出来给新人',async t=>{
  const {game}=await fixture(t);
  await chat(game,'1','我要参加你画我猜');assert.equal(game.state.players.length,0);
  await enroll(game,3);await chat(game,'1','参加你画我猜');
  assert.deepEqual(game.state.players.map(p=>p.seat),[1,2,3]);
  await game.action({action:'kick',id:'uid:2'});
  await chat(game,'2','参加你画我猜');assert.equal(game.state.players.length,2,'踢出的人不能再报名');
  await chat(game,'9','参加你画我猜');
  assert.equal(game.state.players.find(p=>p.id==='uid:9').seat,2);
});

test('入座：号码只能一台手机坐，凭证对上才能操作，主播可以让座',async t=>{
  const {game}=await fixture(t);await enroll(game,2);
  await assert.rejects(game.playerAction({action:'claim',seat:5}),/没有这个号码/);
  const a=await game.playerAction({action:'claim',seat:1});
  assert.match(a.token,/^tok\d+$/);
  await assert.rejects(game.playerAction({action:'claim',seat:1,token:'wrong'}),/已经有人坐了/);
  assert.equal((await game.playerAction({action:'claim',seat:1,token:a.token})).token,a.token,'同一台手机重新坐下拿回同一个凭证');
  assert.equal(game.playerView(1,a.token).me.seat,1);
  assert.equal(game.playerView(1,'wrong').me,null);
  assert.equal(game.snapshot().players[0].claimed,true);
  await game.action({action:'unseat',id:'uid:1'});
  assert.equal(game.playerView(1,a.token).me,null);
  assert.ok((await game.playerAction({action:'claim',seat:1})).token);
});

test('完整一回合：选词、弹幕猜中计分、全员猜中公布答案、轮到下一位、结束排名',async t=>{
  const {game,advance}=await fixture(t);await enroll(game,3);
  await assert.rejects(game.action({action:'skip'}),/没有进行中/);
  const seats={};for(const seat of [1,2,3])seats[seat]=(await game.playerAction({action:'claim',seat})).token;
  await game.action({action:'start'});
  assert.equal(game.state.phase,'choosing');assert.equal(game.state.turn.seat,1);
  const first=game.playerView(1,seats[1]);
  assert.ok(first.me.options.fruit.words.length===4,'画手拿到每个主题 4 个候选词');
  assert.equal(game.playerView(2,seats[2]).me.options,undefined,'别人看不到候选词');
  // 换一批：只换这个主题，和刚才那几个不重复，选词时间不变
  const deadline=game.state.turn.deadline,animals=first.me.options.animal.words;
  await assert.rejects(game.playerAction({action:'refresh',seat:2,token:seats[2],topic:'fruit'}),/不是你选词/);
  await assert.rejects(game.playerAction({action:'refresh',seat:1,token:seats[1],topic:'nope'}),/没有这个主题/);
  await game.playerAction({action:'refresh',seat:1,token:seats[1],topic:'fruit'});
  const view=game.playerView(1,seats[1]);
  assert.equal(view.me.options.fruit.words.length,4);
  assert.ok(view.me.options.fruit.words.every(w=>!first.me.options.fruit.words.includes(w)),'换一批不和刚才的重复');
  assert.deepEqual(view.me.options.animal.words,animals,'别的主题不变');
  assert.equal(game.state.turn.deadline,deadline);
  await assert.rejects(game.playerAction({action:'choose',seat:2,token:seats[2],topic:'fruit',index:0}),/不是你选词/);
  await game.playerAction({action:'choose',seat:1,token:seats[1],topic:'fruit',index:0});
  const word=game.state.turn.word;
  assert.equal(game.state.phase,'drawing');assert.equal(word,view.me.options.fruit.words[0]);
  assert.equal(game.snapshot().turn.word,undefined,'公开状态不带答案');
  assert.equal(game.snapshot().turn.hint,'＿'.repeat([...word].length));
  assert.equal(game.playerView(1,seats[1]).me.word,word);
  // 画手说出答案不算、不显示
  await chat(game,'1','答案是'+word);assert.equal(game.state.turn.guessed.length,0);
  await chat(game,'2','是不是西红柿');assert.equal(game.state.feed[0].kind,'guess');
  await chat(game,'2','我猜 '+word+'！');
  await game.playerAction({action:'guess',seat:3,token:seats[3],text:word});
  const [p1,p2,p3]=game.state.players;
  assert.deepEqual([p1.score,p2.score,p3.score],[4,5,3],'第一个 5 分、第二个 3 分，画手每人 2 分');
  assert.equal(game.state.phase,'reveal','全员猜中马上公布答案');
  assert.equal(game.snapshot().turn.word,word);
  advance(6000);await game.tick();
  assert.equal(game.state.phase,'choosing');assert.equal(game.state.turn.seat,2);
  // 2号选词超时：手机在线就随便选一个词；3号不在线就跳过
  game.setPresence(new Map([[2,1]]));
  advance(20000);await game.tick();
  assert.equal(game.state.phase,'drawing');
  advance(90000);await game.tick();
  assert.equal(game.state.phase,'reveal');assert.match(game.state.feed[0].text,/没人猜中/);
  advance(6000);await game.tick();assert.equal(game.state.turn.seat,3);
  game.setPresence(new Map());
  advance(20000);await game.tick();
  assert.equal(game.state.phase,'finished','最后一位没来，跳过后一轮结束');
  assert.deepEqual(game.snapshot().results.map(r=>r.seat),[2,1,3]);
});

test('第三个以后每人 1 分；画到 60% 给一个字提示；暂停冻结时间；踢掉画手结束回合',async t=>{
  const {game,advance}=await fixture(t);await enroll(game,5);
  await game.action({action:'configure',config:{topics:['custom'],custom_words:['冰淇淋蛋糕']}});
  const token=(await game.playerAction({action:'claim',seat:1})).token;
  await game.action({action:'start'});
  await game.playerAction({action:'choose',seat:1,token,topic:'custom',index:0});
  for(const uid of ['2','3','4'])await chat(game,uid,'冰淇淋蛋糕');
  assert.deepEqual(game.state.turn.guessed.map(g=>g.points),[5,3,1]);
  advance(54000);await game.tick();
  assert.equal(game.state.turn.revealed.length,1);assert.match(game.state.feed[0].text,/提示/);
  await game.action({action:'pause'});
  advance(999999);await game.tick();assert.equal(game.state.phase,'paused');
  await chat(game,'5','冰淇淋蛋糕');assert.equal(game.state.turn.guessed.length,3,'暂停时不收猜词');
  await game.action({action:'resume'});
  assert.equal(game.state.phase,'drawing');assert.equal(game.state.turn.deadline-game.now(),36000);
  await game.action({action:'kick',id:'uid:1'});
  assert.equal(game.state.phase,'reveal');
});

test('笔画：只有画手在画画阶段能画，坐标限制在画板内，撤销和清空',async t=>{
  const {game}=await fixture(t);await enroll(game,2);
  const token=(await game.playerAction({action:'claim',seat:1})).token;
  await game.action({action:'start'});
  assert.throws(()=>game.ink(1,token,{t:'s',id:1,c:'#000000',w:4,p:[1,1]}),/现在不能画/);
  await game.playerAction({action:'choose',seat:1,token,topic:'fruit',index:0});
  const ops=[];game.on('ink',op=>ops.push(op));
  assert.throws(()=>game.ink(2,token,{t:'s',id:1,c:'#000000',w:4,p:[1,1]}),/现在不能画/);
  game.ink(1,token,{t:'s',id:1,c:'#FF0000',w:4,p:[-50,9999]});
  game.ink(1,token,{t:'p',id:1,p:[10.4,20.6,30,40]});
  assert.deepEqual(game.inkSnapshot().strokes,[{id:1,c:'#ff0000',w:4,p:[0,600,10,21,30,40]}]);
  assert.throws(()=>game.ink(1,token,{t:'s',id:2,c:'red',w:4,p:[1,1]}));
  assert.throws(()=>game.ink(1,token,{t:'p',id:1,p:[1]}));
  game.ink(1,token,{t:'s',id:2,c:'#000000',w:4,p:[5,5]});game.ink(1,token,{t:'u'});
  assert.equal(game.inkSnapshot().strokes.length,1);
  game.ink(1,token,{t:'c'});assert.equal(game.inkSnapshot().strokes.length,0);
  assert.deepEqual(ops.map(o=>o.t),['s','p','s','u','c']);
});

test('存档：重开控制台后进行中的回合变成暂停，凭证保留',async t=>{
  const {dir,game}=await fixture(t);await enroll(game,2);
  const token=(await game.playerAction({action:'claim',seat:1})).token;
  await game.action({action:'start'});
  await game.playerAction({action:'choose',seat:1,token,topic:'fruit',index:0});
  const word=game.state.turn.word;await game.close();
  const again=await new DrawGuess(dir,{now:()=>1000000}).init();
  assert.equal(again.state.phase,'paused');assert.equal(again.state.turn.word,word);
  assert.equal(again.playerView(1,token).me.seat,1);
  await again.action({action:'resume'});assert.equal(again.state.phase,'drawing');
});

test('服务器：观众链接 WebSocket 入座、画画实时转给直播画面，公网端口不给答案接口',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),PREFIX));t.after(()=>removeDir(dir));
  const app=await startServer({dataDir:dir,port:0,featuresOn:true});t.after(()=>app.close());
  const game=app.drawGuess;
  await game.action({action:'host_join',on:false});
  await game.receiveChat({uid:'11',text:'参加你画我猜',user:'甲'});await game.receiveChat({uid:'12',text:'参加你画我猜',user:'乙'});
  const base=app.url.replace('http','ws');
  const refused=new WebSocket(base+'/draw/socket?k=wrong',{headers:{host:new URL(app.url).host}});
  await new Promise(resolve=>{refused.on('error',resolve);refused.on('close',resolve);});
  const open=()=>new Promise((resolve,reject)=>{const ws=new WebSocket(base+'/draw/socket?k='+encodeURIComponent(game.state.key));const inbox=[];ws.on('message',raw=>inbox.push(JSON.parse(raw)));ws.on('open',()=>resolve({ws,inbox}));ws.on('error',reject);});
  const wait=async(inbox,check)=>{for(let i=0;i<100;i++){const hit=inbox.find(check);if(hit)return hit;await new Promise(r=>setTimeout(r,20));}throw new Error('没收到消息');};
  const a=await open();t.after(()=>a.ws.terminate());
  await wait(a.inbox,m=>m.type==='state');
  a.ws.send(JSON.stringify({type:'claim',seat:1}));
  const claimed=await wait(a.inbox,m=>m.type==='claimed');
  assert.equal(claimed.seat,1);
  await wait(a.inbox,m=>m.type==='state'&&m.state.me?.seat===1);
  await new Promise(r=>setTimeout(r,50));
  assert.equal(game.snapshot().players[0].online,true);
  // 直播画面订阅 draw 频道，收笔画
  const overlay=new WebSocket(base+'/api/events/socket?draw=1',{headers:{origin:app.url}});const frames=[];
  overlay.on('message',raw=>frames.push(String(raw)));await new Promise(r=>overlay.on('open',r));t.after(()=>overlay.terminate());
  await game.action({action:'start'});
  a.ws.send(JSON.stringify({type:'choose',topic:'fruit',index:0}));
  await wait(a.inbox,m=>m.type==='state'&&m.state.me?.word);
  a.ws.send(JSON.stringify({type:'ink',op:{t:'s',id:1,c:'#123456',w:6,p:[100,100]}}));
  for(let i=0;i<100&&!frames.some(f=>f.includes('#123456'));i++)await new Promise(r=>setTimeout(r,20));
  assert.ok(frames.some(f=>f.startsWith('event: draw-ink')&&f.includes('#123456')),'直播画面收到笔画');
  assert.ok(!frames.some(f=>f.includes(game.state.turn.word)),'直播画面收不到答案');
  const secret=await (await fetch(app.url+'/api/draw-guess/secret')).json();
  assert.equal(secret.word,game.state.turn.word);assert.match(secret.local,/\/draw\/\?k=/);
  const page=await fetch(app.url+'/draw/');assert.equal(page.status,200);
  // 公网端口：观众页面不用访问码就能打开；答案和二维码接口即使有访问码也不给
  const port=40000+Math.floor(Math.random()*20000);
  const pv=await (await fetch(app.url+'/api/public-view',{method:'POST',headers:{'Content-Type':'application/json',origin:app.url},body:JSON.stringify({enabled:true,port})})).json();
  assert.ok(pv.running,pv.error);{
    const remote=`http://127.0.0.1:${port}`;
    assert.equal((await fetch(remote+'/draw/')).status,200);
    assert.equal((await fetch(remote+'/draw-guess/player.js')).status,200);
    assert.equal((await fetch(remote+'/api/draw-guess/secret')).status,401);
    const key=pv.links[0].split('key=')[1];
    assert.equal((await fetch(remote+'/api/draw-guess/secret',{headers:{cookie:'luobo_view='+key}})).status,403);
    assert.equal((await fetch(remote+'/api/draw-guess/qr',{headers:{cookie:'luobo_view='+key}})).status,403);
    const links=(await (await fetch(app.url+'/api/draw-guess/secret')).json()).links;
    assert.ok(links.every(link=>link.includes(`:${port}/draw/?k=`)));
  }
});

test('一个人测试：主播能加测试玩家，号码接着排',async t=>{
  const {game}=await fixture(t);await enroll(game,1);
  await game.action({action:'add_test'});await game.action({action:'add_test'});
  assert.deepEqual(game.state.players.map(p=>[p.seat,p.name]),[[1,'观众1'],[2,'测试玩家1'],[3,'测试玩家2']]);
  await game.action({action:'start'});assert.equal(game.state.phase,'choosing');
});

test('主播默认参加：占 1 号、凭证固定、主播账号的弹幕算主播猜；可以关掉',async t=>{
  const {game}=await fixture(t,{host:true});
  assert.deepEqual(game.state.players.map(p=>[p.id,p.seat]),[['host',1]]);
  assert.equal(game.snapshot().players[0].host,true);
  await enroll(game,2);
  assert.deepEqual(game.state.players.map(p=>p.seat),[1,2,3]);
  await assert.rejects(game.playerAction({action:'claim',seat:1}),/主播的位置/);
  await assert.rejects(game.action({action:'kick',id:'host'}),/主播参加/);
  const hostToken=game.secret().host_token;
  assert.equal(game.playerView(1,hostToken).me.seat,1);
  await game.setHostProfile({name:'小萝卜',face:'https://i0.hdslb.com/a.png'});
  assert.equal(game.state.players[0].name,'小萝卜');
  // 主播账号发口令不会多报名一次
  await game.receiveChat({uid:'999',text:'参加你画我猜',user:'小萝卜',anchor:true});
  assert.equal(game.state.players.length,3);
  await game.action({action:'start'});
  assert.equal(game.state.turn.drawer_id,'host');
  await game.playerAction({action:'choose',seat:1,token:hostToken,topic:'fruit',index:0});
  await game.action({action:'skip'});await game.action({action:'skip'});
  // 轮到 2 号画，主播用自己账号发弹幕猜
  const token2=(await game.playerAction({action:'claim',seat:2})).token;
  await game.playerAction({action:'choose',seat:2,token:token2,topic:'fruit',index:0});
  await game.receiveChat({uid:'999',text:game.state.turn.word,user:'小萝卜',anchor:true});
  assert.equal(game.state.turn.guessed[0].id,'host');
  await assert.rejects(game.action({action:'host_join',on:false}),/进行中/);
  await game.action({action:'finish'});await game.action({action:'host_join',on:false});
  assert.ok(!game.state.players.some(p=>p.id==='host'));
  await game.action({action:'host_join',on:true});
  assert.equal(game.state.players.find(p=>p.id==='host').claim,hostToken,'重新参加还是同一个画板凭证');
  await game.action({action:'reset'});
  assert.deepEqual(game.state.players.map(p=>p.id),['host'],'重新报名后主播还在');
});

test('服务器：填了内网穿透地址，观众链接和二维码都换成外网地址，直播画面收到刷新二维码的通知',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),PREFIX));t.after(()=>removeDir(dir));
  const app=await startServer({dataDir:dir,port:0});t.after(()=>app.close());
  const overlay=new WebSocket(app.url.replace('http','ws')+'/api/events/socket?draw=1',{headers:{origin:app.url}});const frames=[];
  overlay.on('message',raw=>frames.push(String(raw)));await new Promise(r=>overlay.on('open',r));t.after(()=>overlay.terminate());
  const port=40000+Math.floor(Math.random()*20000);
  const post=body=>fetch(app.url+'/api/public-view',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json());
  const pv=await post({enabled:true,port,external:'abc.frp.com:12345/whatever'});
  assert.equal(pv.running,true,pv.error);
  const secret=await (await fetch(app.url+'/api/draw-guess/secret')).json();
  assert.equal(secret.external_address,'http://abc.frp.com:12345');assert.equal(secret.port,port);
  assert.equal(secret.links[0],`http://abc.frp.com:12345/draw/?k=${encodeURIComponent(app.drawGuess.state.key)}`);
  const qr=await (await fetch(app.url+'/api/draw-guess/qr')).json();
  assert.equal(qr.link,secret.links[0]);assert.match(qr.image,/^data:image\/png;base64,/);
  for(let i=0;i<50&&!frames.some(f=>f.startsWith('event: draw-qr'));i++)await new Promise(r=>setTimeout(r,20));
  assert.ok(frames.some(f=>f.startsWith('event: draw-qr')));
  await post({enabled:true,port,external:''});
  const lan=await (await fetch(app.url+'/api/draw-guess/secret')).json();
  assert.ok(!lan.links.some(link=>link.includes('frp.com')));
});

test('词库：19 个主题、近千个词、全库不重复；老存档全勾了旧主题会自动加上新主题',async t=>{
  const {TOPICS,TOPIC_IDS,LEGACY_TOPIC_IDS}=require('../lib/draw-guess-words.cjs');
  const all=TOPICS.flatMap(t=>t.words);
  assert.ok(TOPICS.length>=19&&all.length>=900,`现在 ${TOPICS.length} 个主题、${all.length} 个词`);
  assert.equal(new Set(all).size,all.length,'整个词库不重复');
  for(const topic of TOPICS)assert.ok(topic.words.length>=30&&topic.words.every(w=>w&&w.length<=12),topic.name);
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
  const {DrawGuess}=require('../lib/draw-guess.cjs');
  for(const [topics,expected] of [[LEGACY_TOPIC_IDS,TOPIC_IDS],[['fruit','animal'],['fruit','animal']]]){
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-draw-words-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    await fs.writeFile(path.join(dir,'draw-guess.json'),JSON.stringify({config:{topics}}));
    const game=await new DrawGuess(dir).init();
    assert.deepEqual(game.state.config.topics,expected);
    // 存过一次之后，主播再取消新主题不会又被加回来
    await game.action({action:'configure',config:{...game.state.config,topics:LEGACY_TOPIC_IDS}});await game.close?.();
    assert.deepEqual((await new DrawGuess(dir).init()).state.config.topics,LEGACY_TOPIC_IDS);
  }
});
