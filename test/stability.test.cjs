const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createPanelGenerator}=require('../lib/game-panels.cjs');
const {scanCrashDumps}=require('../lib/crash-dumps.cjs');
const {createAvatarCache}=require('../lib/avatar.cjs');
const {networkFailure}=require('../lib/services.cjs');

function fakeGames(saveMs=0){
  const overtime={state:{config:{gift_rules:[{gift_id:1,gift_name:'小花花',operation:'add',value:1,unit:'minute'}],gift_panels:[]}},
    async action(input){await new Promise(resolve=>setTimeout(resolve,saveMs));this.state.config.gift_panels=input.panels;return this.state;}};
  return {overtime};
}

test('生成礼物面板：同一时间只生成一个，记录开始、结束、耗时', async () => {
  const events=[],generate=createPanelGenerator({diagnostics:{log:(level,event,data)=>events.push({level,event,data})}});
  const games=fakeGames(30);
  const first=generate('overtime',games);
  await assert.rejects(generate('overtime',games),error=>error.status===409&&/还在生成/.test(error.message));
  const panel=await first;
  assert.equal(games.overtime.state.config.gift_panels.length,1);
  assert.equal(panel.entries[0].gift_name,'小花花');
  assert.deepEqual(events.map(row=>row.event),['panels.generate_start','panels.generate_done']);
  assert.ok(events[1].data.elapsedMs>=0&&events[1].data.panels===1);
  await generate('overtime',games);
  assert.equal(games.overtime.state.config.gift_panels.length,2,'上一个生成完就能接着生成');
});

test('生成礼物面板失败：记下失败原因和堆栈，之后还能再生成', async () => {
  const events=[],generate=createPanelGenerator({diagnostics:{log:(level,event,data)=>events.push({level,event,data})}});
  await assert.rejects(generate('nope',fakeGames()),/有效游戏/);
  const failed=events.find(row=>row.event==='panels.generate_failed');
  assert.equal(failed.level,'warn');assert.match(failed.data.error.stack,/panelFor/);
  await generate('overtime',fakeGames());
});

test('生成礼物面板跟其他操作排同一个队', async () => {
  const order=[],generate=createPanelGenerator();
  let queue=Promise.resolve();
  const run=work=>{const next=queue.then(work);queue=next.catch(()=>{});return next;};
  const blocker=run(()=>new Promise(resolve=>setTimeout(()=>{order.push('other');resolve();},20)));
  await generate('overtime',fakeGames(),work=>run(async()=>{order.push('panel');return work();}));
  await blocker;
  assert.deepEqual(order,['other','panel']);
});

test('崩溃转储：新的只报一次，旧的只留最近几个', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crash-'));
  const reports=path.join(dir,'reports');fs.mkdirSync(reports);
  for(let i=0;i<7;i++){const file=path.join(reports,`dump-${i}.dmp`);fs.writeFileSync(file,'x'.repeat(i+1));const t=new Date(Date.now()-(10-i)*60000);fs.utimesSync(file,t,t);}
  fs.writeFileSync(path.join(reports,'note.txt'),'not a dump');
  const first=await scanCrashDumps(dir,{keep:5});
  assert.equal(first.fresh.length,7);assert.equal(first.removed.length,2);assert.equal(first.total,5);
  assert.ok(first.fresh[0].name.endsWith('dump-6.dmp'),'最新的排前面');
  assert.equal(fs.readdirSync(reports).filter(name=>name.endsWith('.dmp')).length,5);
  const second=await scanCrashDumps(dir,{keep:5});
  assert.equal(second.fresh.length,0,'已经报过的不再报');
  fs.writeFileSync(path.join(reports,'dump-new.dmp'),'y');
  assert.deepEqual((await scanCrashDumps(dir,{keep:5})).fresh.map(dump=>path.basename(dump.name)),['dump-new.dmp']);
  assert.deepEqual(await scanCrashDumps(path.join(dir,'missing')),{fresh:[],removed:[],total:0});
});

test('头像：断网后 15 秒内新头像直接失败，不再一个个等超时；过了再试', async () => {
  let clock=1000,calls=0,online=false;
  const png=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
  const services={request:async()=>{calls++;if(!online)throw Object.assign(new Error('getaddrinfo ENOTFOUND i0.hdslb.com'),{code:'ENOTFOUND'});return {body:png};}};
  const cache=createAvatarCache(services,{now:()=>clock});
  await assert.rejects(cache.get('https://i0.hdslb.com/a.png'),{code:'ENOTFOUND'});
  await assert.rejects(cache.get('https://i0.hdslb.com/b.png'),error=>error.status===503);
  assert.equal(calls,1,'断网期间第二个头像没有再发请求');
  clock+=16000;online=true;
  const image=await cache.get('https://i0.hdslb.com/c.png');
  assert.equal(image.type,'image/png');assert.equal(calls,2);
});

test('头像：图片本身坏了不算断网，不影响别的头像', async () => {
  let calls=0;
  const cache=createAvatarCache({request:async()=>{calls++;return {body:Buffer.from('not an image')};}});
  await assert.rejects(cache.get('https://i0.hdslb.com/a.png'),/无效/);
  await assert.rejects(cache.get('https://i0.hdslb.com/b.png'),/无效/);
  assert.equal(calls,2);
});

test('B站重连：断网、超时给主播看人话，其他错误照常显示', () => {
  assert.match(networkFailure(Object.assign(new Error('getaddrinfo ENOTFOUND api.live.bilibili.com'),{code:'ENOTFOUND'})),/网络断了/);
  assert.match(networkFailure(Object.assign(new Error('read ECONNRESET'),{code:'ECONNRESET'})),/网络不稳定/);
  assert.match(networkFailure(new Error('网络请求超时，请重试')),/超时/);
  assert.equal(networkFailure(new Error('B站：房间不存在')),'');
});

test('B站重连：连接“假在线”75 秒没消息就主动重连，只排一次，重连不再重复查房间号', async t => {
  const {ConsoleServices}=require('../lib/services.cjs'),{packet}=require('../lib/protocol.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stale-'));
  const sockets=[],calls={};
  class FakeSocket extends EventTarget{
    constructor(){super();this.readyState=0;sockets.push(this);setImmediate(()=>{this.readyState=1;this.dispatchEvent(new Event('open'));});}
    send(){}
    // 假在线：close() 不会马上收到 close 事件
    close(){this.closing=true;}
    reply(frame){const event=new Event('message');event.data=frame;this.dispatchEvent(event);}
  }
  const requestImpl=async url=>{
    const endpoint=new URL(url).pathname;calls[endpoint]=(calls[endpoint]||0)+1;
    const data=endpoint.endsWith('/room_init')?{room_id:7734200,live_status:1,uid:9}:endpoint.endsWith('/get_info')?{title:'测试直播间',live_status:1}:endpoint.endsWith('/spi')?{b_3:'test-buvid'}:endpoint.endsWith('/nav')?{isLogin:false,wbi_img:{img_url:'https://i0.hdslb.com/'+'a'.repeat(32)+'.png',sub_url:'https://i0.hdslb.com/'+'b'.repeat(32)+'.png'}}:{token:'k',host_list:[{host:'a.chat.bilibili.com',wss_port:2245},{host:'b.chat.bilibili.com',wss_port:2245}]};
    return {body:Buffer.from(JSON.stringify({code:endpoint.endsWith('/nav')?-101:0,data})),headers:{}};
  };
  const events=[],services=new ConsoleServices({dataDir:dir,seedDir:dir,WebSocketImpl:FakeSocket,requestImpl,diagnostics:{log:(level,event,data)=>events.push({level,event,data})}});
  t.after(()=>{services.disconnectLive(false);fs.rmSync(dir,{recursive:true,force:true});});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:1_000_000});
  await services.connectLive('6');
  await settle();
  sockets[0].reply(packet({code:0},8));
  assert.equal(services.state.live.status,'connected');
  assert.equal(services.state.live.connectedAt,1_000_000,'记下连上的时间，首页显示已连接多久');
  t.mock.timers.tick(30000);t.mock.timers.tick(30000);
  assert.equal(services.state.live.status,'connected','60 秒没消息还不算断');
  t.mock.timers.tick(30000);
  assert.equal(services.state.live.status,'reconnecting');
  assert.ok(sockets[0].closing);assert.ok(events.some(row=>row.event==='live.stale'));
  assert.equal(services.state.live.retries,1,'横幅显示第几次重连');
  assert.ok(services.state.live.retryAt>Date.now()&&services.state.live.retryAt<=Date.now()+3600,'横幅倒计时：大约 3 秒后再试');
  sockets[0].dispatchEvent(new Event('close'));
  t.mock.timers.tick(4000);
  for(let i=0;i<20&&sockets.length<2;i++)await settle();
  assert.equal(sockets.length,2,'重连了一次');
  sockets[1].reply(packet({code:0},8));
  assert.equal(services.state.live.status,'connected');
  assert.equal(services.state.live.retries,0,'连上后重连次数清零');
  assert.equal(services.state.live.connectedAt,1_000_000,'断线重连不重新计时');
  t.mock.timers.tick(40000);for(let i=0;i<5;i++)await settle();
  assert.equal(sockets.length,2,'旧连接后来的 close 不会再排一次重连');
  assert.equal(calls['/room/v1/Room/room_init'],1,'重连用上次查到的房间号');
});

test('B站：换掉的旧连接后来才报错，不把「连接中断」写到新连接或已断开的状态上', async t => {
  const {ConsoleServices}=require('../lib/services.cjs'),{packet}=require('../lib/protocol.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'old-socket-'));
  const sockets=[];
  class FakeSocket extends EventTarget{
    constructor(){super();this.readyState=0;sockets.push(this);setImmediate(()=>{this.readyState=1;this.dispatchEvent(new Event('open'));});}
    send(){}
    // B站不回关闭信号：close() 之后什么都不发生，要等服务器掐断才报错
    close(){this.closing=true;}
    reply(frame){const event=new Event('message');event.data=frame;this.dispatchEvent(event);}
  }
  const requestImpl=async url=>{
    const endpoint=new URL(url).pathname;
    const data=endpoint.endsWith('/room_init')?{room_id:7734200,live_status:1,uid:9}:endpoint.endsWith('/get_info')?{title:'测试直播间',live_status:1}:endpoint.endsWith('/spi')?{b_3:'test-buvid'}:endpoint.endsWith('/nav')?{isLogin:false,wbi_img:{img_url:'https://i0.hdslb.com/'+'a'.repeat(32)+'.png',sub_url:'https://i0.hdslb.com/'+'b'.repeat(32)+'.png'}}:{token:'k',host_list:[{host:'a.chat.bilibili.com',wss_port:2245}]};
    return {body:Buffer.from(JSON.stringify({code:endpoint.endsWith('/nav')?-101:0,data})),headers:{}};
  };
  const events=[],services=new ConsoleServices({dataDir:dir,seedDir:dir,WebSocketImpl:FakeSocket,requestImpl,diagnostics:{log:(level,event,data)=>events.push({level,event,data})}});
  t.after(()=>{services.disconnectLive(false);fs.rmSync(dir,{recursive:true,force:true});});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const serverDrops=socket=>{socket.dispatchEvent(new Event('error'));socket.dispatchEvent(new Event('close'));};
  // 连着的时候又点了一次「连接」：旧连接被换掉，一分钟后它才报错
  await services.connectLive('6');await settle();sockets[0].reply(packet({code:0},8));
  await services.connectLive('6');await settle();sockets[1].reply(packet({code:0},8));
  assert.ok(sockets[0].closing);
  serverDrops(sockets[0]);await settle();
  assert.equal(services.state.live.status,'connected');
  assert.equal(services.state.live.error,'','新连接好好的，不显示连接中断');
  assert.equal(sockets.length,2,'不会因为旧连接排重连');
  // 点了「断开」：旧连接后来报错，不显示「正在重试」（其实没在重试）
  services.disconnectLive(false);
  serverDrops(sockets[1]);await settle();
  assert.equal(services.state.live.status,'disconnected');
  assert.equal(services.state.live.error||'','','断开了就是断开了，不显示正在重试');
  assert.ok(!events.some(row=>row.event==='live.socket_error'),'旧连接的报错不记成直播连接出错');
  // 正在用的连接出错照常提示
  await services.connectLive('6');await settle();sockets[2].reply(packet({code:0},8));
  sockets[2].dispatchEvent(new Event('error'));
  assert.equal(services.state.live.error,'直播连接中断，正在重试');
  assert.ok(events.some(row=>row.event==='live.socket_error'));
});
