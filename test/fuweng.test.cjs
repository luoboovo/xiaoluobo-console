const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {FuwengGame,normalizeConfig,BOARD}=require('../lib/fuweng.cjs');

// 可重复的随机数；sleep 直接放行，一回合在几个微任务里走完
function seeded(seed=7){let a=seed>>>0;return()=>{a=a+0x6D2B79F5>>>0;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return((t^t>>>14)>>>0)/4294967296;};}
// 卡片默认不倒计时（等主播点）；这里打开，省得每次都要点。countdown:false 用默认设置
async function fixture(t,{dir,countdown=true,...options}={}){
  dir=dir||await fs.mkdtemp(path.join(os.tmpdir(),'luobo-fuweng-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const game=await new FuwengGame(dir,{random:seeded(),sleep:()=>Promise.resolve(),...options}).init();
  if(countdown)game.engine.config.card_countdown=true;
  t.after(()=>game.close());
  return {dir,game};
}
// 走到停下来：没人在走，或者在等真人摇
const waitingFor=game=>{const w=game.engine.state.waiting;return w&&!w.demo?w:null;};
const idle=async game=>{for(let i=0;i<10000&&game.engine.running&&!waitingFor(game);i++)await new Promise(r=>setImmediate(r));};
// 轮一圈：轮到谁谁摇
const round=async(game,uids)=>{for(const uid of uids){chat(game,uid,'摇');await idle(game);}};
const chat=(game,uid,text,extra={})=>game.receiveChat({uid,user:'观众'+uid,text,...extra});
const FACE='https://i0.hdslb.com/bfs/face/a.jpg';
// 弹幕参加：发「参与」报名，主播点开始
async function enroll(game,uids,extra={}){for(const uid of uids)chat(game,uid,'参与',extra[uid]||{});await game.action({action:'start'});}

test('设置校验：默认大富翁、口令「摇」，列表和数字都有范围',()=>{
  const c=normalizeConfig();
  assert.deepEqual([c.mode,c.join_mode,c.join_keyword,c.roll_keyword,c.start_coins,c.card_seconds,c.fork_seconds,c.reward_percent,c.card_countdown,c.skip_seconds],['property','danmaku','参与','摇',2000,8,7,50,false,0]);
  assert.ok(c.rewards.length&&c.penalties.length&&c.dares.length);
  for(const input of [{mode:'x'},{roll_keyword:''},{roll_keyword:'1'},{roll_keyword:'左'},{join_mode:'x'},{join_keyword:'摇一摇'},{join_keyword:''},{start_coins:50},{card_seconds:2},{fork_seconds:31},{skip_seconds:-1},{skip_seconds:301},{reward_percent:101},{dares:[]},{rewards:[],penalties:[]},{rewards:['x'.repeat(31)]},{rewards:Array.from({length:51},(_,i)=>'奖'+i)},null])
    assert.throws(()=>normalizeConfig(input),undefined,JSON.stringify(input));
  assert.deepEqual(normalizeConfig({rewards:[' 唱歌 ','唱歌','',' ']}).rewards,['唱歌'],'去空格、去重、去空行');
  assert.deepEqual(normalizeConfig({rewards:[],penalties:['学猫叫']}).rewards,[],'只写惩罚也行');
});

test('弹幕参加：发「参与」报名，开始前「摇」不算；开始后走一回合；存档重启后都还在',async t=>{
  const {dir,game}=await fixture(t);
  const cues=[];game.on('cue',c=>cues.push(c.type));
  await assert.rejects(game.action({action:'start'}),/还没有人参加/);
  chat(game,1,'参与',{face:FACE});chat(game,2,'参与！');chat(game,3,'我要参与');chat(game,4,'摇');
  assert.equal(game.snapshot().players.length,2,'整句是「参与」才算，带着口令的其他话、「摇」都不加入');
  chat(game,1,'摇');await idle(game);
  assert.equal(game.snapshot().players[0].tile,BOARD.start,'没开始不能摇');
  await game.action({action:'start'});
  assert.equal(game.snapshot().phase,'running');
  await assert.rejects(game.action({action:'start'}),/已经开始/);
  chat(game,1,'摇');await idle(game);chat(game,2,'我也摇一个');await idle(game);chat(game,3,'摇');
  await idle(game);
  const s=game.snapshot();
  assert.equal(s.players.length,2,'没参加的人发「摇」不会加入');
  assert.equal(s.players[0].face,FACE);
  assert.notEqual(s.players[0].tile,BOARD.start,'走出了起点');
  assert.ok(['turn','roll','hop','result','turn-end'].every(x=>cues.includes(x)),cues.join());
  assert.equal(s.turn,null);
  // 多走几轮让人买到地
  for(let i=0;i<8;i++)await round(game,[1,2]);
  const before=game.snapshot();
  assert.ok(Object.keys(before.owners).length>0,'走几轮总会买到地');
  await game.close();
  const again=await new FuwengGame(dir,{random:seeded(),sleep:()=>Promise.resolve()}).init();
  t.after(()=>again.close());
  const after=again.snapshot();
  assert.deepEqual(after.players.map(p=>[p.id,p.tile,p.coins,p.piece]),before.players.map(p=>[p.id,p.tile,p.coins,p.piece]));
  assert.deepEqual(after.owners,before.owners);
  assert.equal(after.phase,'running','开没开始也存着');
});

test('头像只认 B站、抖音的图片地址；之后的弹幕会补上头像',async t=>{
  const {game}=await fixture(t);
  chat(game,1,'参与',{face:'https://evil.example.com/a.jpg'});
  assert.equal(game.snapshot().players[0].face,'');
  await game.rememberFace({uid:1,face:FACE});
  assert.equal(game.snapshot().players[0].face,FACE);
});

test('奖励玩法：除了起点每一格都有奖惩，踩到就记一次，卡片可以提前点完成',async t=>{
  const {game}=await fixture(t,{sleep:ms=>ms>=3000?new Promise(()=>{}):Promise.resolve()});
  await game.action({action:'configure',config:{mode:'reward',reward_percent:100,rewards:['唱一句'],penalties:['学猫叫']}});
  const s=game.snapshot();
  assert.equal(s.mode,'reward');
  assert.equal(Object.keys(s.cells).length,BOARD.nodes.length-1);
  assert.ok(Object.values(s.cells).every(c=>c.kind==='reward'&&c.text==='唱一句'),'奖励占 100%');
  const cues=[];game.on('cue',c=>cues.push(c));
  await enroll(game,[1]);chat(game,1,'摇');
  for(let i=0;i<50&&!game.snapshot().card_open;i++)await new Promise(r=>setImmediate(r));
  assert.equal(game.snapshot().card_open,true,'卡片在等（8 秒的 sleep 不放行）');
  assert.ok(cues.some(c=>c.type==='result'&&c.data.kind==='reward'&&c.data.text==='唱一句'));
  await game.action({action:'finish_card'});
  await idle(game);
  assert.equal(game.snapshot().players[0].rewards,1);
  assert.deepEqual(game.engine.state.players[0].cards.map(c=>[c.kind,c.text]),[['reward','唱一句']],'抽到的卡片记下来（手机上看）');
  assert.equal('cards' in game.snapshot().players[0],false,'直播画面的状态里不带卡片列表');
  await assert.rejects(game.action({action:'finish_card'}),/没有卡片/);
});

test('有人正在走时换玩法：等他走完再换，金币和地产清零',async t=>{
  let release;const gate=new Promise(r=>{release=r;});
  const {game}=await fixture(t,{sleep:()=>gate});
  await enroll(game,[1,2]);chat(game,1,'摇');
  await new Promise(r=>setImmediate(r));
  assert.equal(game.snapshot().turn.name,'观众1');
  await game.action({action:'configure',config:{mode:'reward'}});
  let s=game.snapshot();
  assert.equal(s.mode,'property');assert.equal(s.pending_mode,'reward');
  release();await idle(game);
  s=game.snapshot();
  assert.equal(s.mode,'reward');assert.equal(s.pending_mode,null);
  assert.deepEqual(s.owners,{});
  assert.ok(s.players.every(p=>p.coins===s.config.start_coins&&p.rewards===0));
  assert.equal(s.players.length,2);assert.equal(s.waiting.name,'观众2','换完接着轮到 2 号');
});

test('保存没改的列表不会重新撒奖惩格；改了列表才会',async t=>{
  const {game}=await fixture(t);
  await game.action({action:'configure',config:{mode:'reward'}});
  const cells=JSON.stringify(game.snapshot().cells);
  await game.action({action:'configure',config:{card_seconds:10}});
  assert.equal(JSON.stringify(game.snapshot().cells),cells);
  await game.action({action:'configure',config:{rewards:['新奖励']}});
  assert.ok(Object.values(game.snapshot().cells).filter(c=>c.kind==='reward').every(c=>c.text==='新奖励'));
  await game.action({action:'reshuffle'});
  await game.action({action:'configure',config:{mode:'property'}});
  await assert.rejects(game.action({action:'reshuffle'}),/奖励玩法才有/);
});

test('踢人：地产收回；清空玩家；试玩按钮模拟观众',async t=>{
  const {game}=await fixture(t);
  await enroll(game,[1,2]);
  for(let i=0;i<10;i++)await round(game,[1,2]);
  const owned=Object.values(game.snapshot().owners).filter(o=>o.owner==='uid:1').length;
  assert.ok(owned>0);
  await game.action({action:'kick',id:'uid:1'});
  const s=game.snapshot();
  assert.equal(s.players.some(p=>p.id==='uid:1'),false);
  assert.equal(Object.values(s.owners).some(o=>o.owner==='uid:1'),false);
  await assert.rejects(game.action({action:'kick',id:'uid:9'}),/找不到/);
  await game.action({action:'demo',count:3});await idle(game);
  assert.ok(game.snapshot().players.length>=2);
  await game.action({action:'clear_players'});
  assert.deepEqual([game.snapshot().players.length,Object.keys(game.snapshot().owners).length,game.snapshot().phase],[0,0,'enrolling']);
  await game.action({action:'demo',count:3});
  assert.ok(game.snapshot().players.length>=1,'报名中点试玩：只参加');assert.equal(game.snapshot().running,false);
  await assert.rejects(game.action({action:'nope'}),/未知操作/);
});

test('一直玩下去：几百回合没有负金币、地主都是在场的玩家',async t=>{
  const {game}=await fixture(t);
  await enroll(game,[1,2,3,4,5,6,7,8]);
  for(let n=0;n<150;n++)await round(game,[1,2,3,4,5,6,7,8]);
  const s=game.snapshot(),ids=new Set(s.players.map(p=>p.id));
  assert.ok(s.players.every(p=>Number.isFinite(p.coins)&&p.coins>=0));
  assert.ok(Object.values(s.owners).every(o=>ids.has(o.owner)&&o.level>=1&&o.level<=3));
});

test('重开：人留着，回起点、金币和地清零，回到报名；有人正在走就等他走完',async t=>{
  const {game}=await fixture(t);
  await enroll(game,[1,2]);
  for(let i=0;i<6;i++)await round(game,[1,2]);
  assert.ok(Object.keys(game.snapshot().owners).length>0);
  await game.action({action:'restart'});
  const s=game.snapshot();
  assert.equal(s.phase,'enrolling');assert.equal(s.players.length,2);
  assert.ok(s.players.every(p=>p.tile===BOARD.start&&p.coins===s.config.start_coins));
  assert.deepEqual(s.owners,{});
  chat(game,1,'摇');await idle(game);
  assert.equal(game.snapshot().players[0].tile,BOARD.start,'重开后要再点开始');
  // 正在走的时候点重开
  let release;const gate=new Promise(r=>{release=r;});
  game.engine.sleep=()=>gate;
  await game.action({action:'start'});chat(game,1,'摇');
  await new Promise(r=>setImmediate(r));
  await game.action({action:'restart'});
  assert.equal(game.snapshot().pending_restart,true);
  game.engine.sleep=()=>Promise.resolve();release();await idle(game);
  assert.equal(game.snapshot().phase,'enrolling');assert.equal(game.snapshot().pending_restart,false);
  assert.ok(game.snapshot().players.every(p=>p.tile===BOARD.start));
});

test('扫码玩：先发弹幕报名拿号码，再在手机上点号码入座、选棋子，自己摇骰子、选买不买；凭证不进直播画面',async t=>{
  const {game}=await fixture(t);
  chat(game,1,'参与',{face:FACE});chat(game,2,'参与');
  await assert.rejects(game.playerAction({type:'claim',seat:1}),/弹幕玩法/,'弹幕玩法下不能扫码入座');
  await game.action({action:'configure',config:{join_mode:'scan'}});
  assert.equal(game.snapshot().players.length,2,'换成扫码玩不清空报名的人');
  assert.deepEqual(game.snapshot().players.map(p=>p.seat),[1,2],'按报名顺序给号码');
  chat(game,3,'参与');assert.equal(game.snapshot().players[2].seat,3,'扫码玩也是发弹幕报名');
  const view=game.playerView('');
  assert.deepEqual(view.seats.map(x=>[x.seat,x.taken]),[[1,false],[2,false],[3,false]]);
  await assert.rejects(game.playerAction({type:'claim',seat:9}),/没有这个号码/);
  await assert.rejects(game.playerAction({type:'join',name:'小明',piece:'cat'}),/报名/,'观众不能不报名直接加入');
  const {token}=await game.playerAction({type:'claim',seat:1});
  const {token:other}=await game.playerAction({type:'claim',seat:2});
  await assert.rejects(game.playerAction({type:'claim',seat:1}),/有人坐了/);
  assert.equal(game.playerView('').seats.find(x=>x.seat===1).taken,true);
  const snap=game.snapshot();
  assert.equal(JSON.stringify(snap).includes(token),false,'凭证不进广播状态');
  assert.deepEqual(snap.players.map(p=>p.claimed),[true,true,false]);
  assert.equal(game.playerView(token).me.seat,1);assert.equal(game.playerView('nope').me,null);
  await assert.rejects(game.playerAction({type:'rename',token,name:'改个名'}),/不能改/,'观众名字跟着弹幕昵称');
  await assert.rejects(game.playerAction({type:'roll',token}),/还没开始/);
  await game.playerAction({type:'piece',token,piece:'bird'});
  assert.equal(game.playerView(token).me.piece,'bird');
  await game.action({action:'start'});
  const waits=[];game.engine.sleep=()=>new Promise(r=>waits.push(r));
  const asked=[];game.on('cue',c=>{if(c.type==='ask'||c.type==='fork')asked.push(c);});
  const me=()=>game.engine.state.players.find(p=>p.seat===1);
  const pump=async()=>{for(let i=0;i<400&&!waitingFor(game);i++){
    const q=game.engine.prompt;
    if(q&&q.id===me().id){await game.playerAction({type:'answer',token,index:0});}
    else if(q){game.engine.answer(q.id,1);}
    else if(game.engine.dareWait)game.engine.finishDare();
    else{const w=waits.shift();if(w)w();}
    await new Promise(r=>setImmediate(r));}};
  for(let i=0;i<8;i++)for(const go of [()=>game.playerAction({type:'roll',token}),()=>game.playerAction({type:'roll',token:other}),()=>chat(game,3,'摇')]){try{await go();}catch(error){assert.match(error.message,/还没轮到你/);}await pump();}
  const players=game.snapshot().players;
  assert.ok(asked.some(c=>c.type==='ask'&&c.data.kind==='buy'),'入座的人踩到空地会问买不买');
  assert.ok(players[0].lands>0,'1 号每次都选「买」');
  assert.equal(players[1].lands,0,'2 号每次都选「不要」');
  assert.ok(players[2].lands>0,'没入座的 3 号发弹幕玩，自动买');
  assert.equal(asked.some(c=>c.data.id===players[2].id),false,'没入座的不问');
  await assert.rejects(game.playerAction({type:'answer',token,index:0}),/不用你选/);
  // 让座：手机解绑，人和进度都在；同一台手机可以换号码
  await game.action({action:'unseat',id:players[1].id});
  assert.equal(game.playerView(other).me,null);assert.equal(game.snapshot().players.length,3);
  await game.playerAction({type:'leave',token});
  assert.equal(game.playerView(token).me,null,'离座：解开手机');assert.equal(game.snapshot().players[0].lands>0,true,'离座不丢地');
  const again=await game.playerAction({type:'claim',seat:1,token});
  assert.equal(game.playerView(again.token).me.seat,1);
  const moved=await game.playerAction({type:'claim',seat:2,token:again.token});
  assert.equal(moved.token,again.token);assert.equal(game.playerView(again.token).me.seat,2,'换号码：旧号码空出来');
  assert.equal(game.playerView('').seats.find(x=>x.seat===1).taken,false);
  // 换新链接：旧凭证作废；换回弹幕玩法：入座都清掉
  await game.action({action:'new_key'});
  assert.equal(game.playerView(again.token).me,null);
  await assert.rejects(game.playerAction({type:'roll',token:again.token}),/重新点/);
});

test('主播端：不用报名，起名选棋子直接加入；两种玩法都能玩；换新链接不影响主播；凭证要对',async t=>{
  const {game}=await fixture(t);
  game.setHostProfile({name:'小萝卜',face:'https://i0.hdslb.com/bfs/face/host.jpg'});
  await assert.rejects(game.playerAction({type:'join',name:'',piece:'cat'}),/发弹幕/,'不是主播端（hub 没标 host）就不能直接加入');
  const {token}=await game.playerAction({type:'join',host:true,name:'',piece:'radish'});
  assert.equal(game.checkHost(token),true);
  const host=game.snapshot().players[0];
  assert.deepEqual([host.id,host.name,host.face,host.via],['host','小萝卜','https://i0.hdslb.com/bfs/face/host.jpg','host']);
  assert.equal(game.playerView(token).host,true);
  chat(game,1,'参与');
  await game.action({action:'start'});
  game.setHostProfile({name:'萝卜改名了',face:''});
  assert.equal(game.snapshot().players[0].name,'萝卜改名了','跟着直播账号的昵称变');
  await game.playerAction({type:'rename',token,name:'主播本人'});
  game.setHostProfile({name:'又改了',face:''});
  assert.equal(game.snapshot().players[0].name,'主播本人','主播自己改过名就不跟着变');
  const asked=[];game.on('cue',c=>{if(c.type==='ask')asked.push(c);});
  for(let i=0;i<10;i++){
    if(waitingFor(game).id==='host')await game.playerAction({type:'roll',token});
    for(let j=0;j<200&&!waitingFor(game);j++){const q=game.engine.prompt;if(q)game.engine.answer(q.id,1);if(game.engine.dareWait)game.engine.finishDare();await new Promise(r=>setImmediate(r));}
    await round(game,[1]);
  }
  assert.ok(asked.length>0&&asked.every(c=>c.data.host===true),'弹幕玩法下主播也自己选买不买');
  assert.equal(game.snapshot().players[0].lands,0,'主播每次都选「不要」');
  await game.action({action:'new_key'});
  assert.equal(game.playerView(token).me.name,'主播本人','换新扫码链接不影响主播端');
  assert.equal(game.playerView('').seats.some(x=>x.seat===game.snapshot().players[0].seat),false,'主播的位子不给观众选');
  await game.action({action:'configure',config:{join_mode:'scan'}});await game.action({action:'configure',config:{join_mode:'danmaku'}});
  assert.equal(game.playerView(token).me.name,'主播本人','换玩法也不影响主播');
  await game.playerAction({type:'leave',token});
  assert.equal(game.snapshot().players.some(p=>p.id==='host'),false,'主播退出就离开游戏');
});

test('没解锁时：手机和主播端都不能操作（跟弹幕一样锁着）',async t=>{
  const {FuwengHub}=require('../lib/fuweng-hub.cjs');
  const {game}=await fixture(t);
  let unlocked=false;
  const hub=new FuwengHub({game:()=>game,allowed:()=>unlocked});t.after(()=>hub.close());
  const sent=[],conn={ws:{readyState:1,bufferedAmount:0,send:frame=>sent.push(JSON.parse(frame))},token:null,host:true,last:0};
  await assert.rejects(hub.message(conn,JSON.stringify({type:'join',piece:'cat'})),/还没解锁/);
  assert.equal(game.snapshot().players.length,0);
  unlocked=true;
  await hub.message(conn,JSON.stringify({type:'join',piece:'cat'}));
  assert.equal(game.snapshot().players[0].id,'host');
  assert.ok(sent.some(m=>m.type==='joined'));
});

// ---------- 编号轮流 ----------
// 等人摇的 20 秒（skip_seconds:20）由测试自己放行，其他节奏直接过；turns 记下走的顺序
async function roundFixture(t,options={}){
  const waits=[],turns=[];
  const {game,dir}=await fixture(t,{sleep:ms=>ms===20000?new Promise(r=>waits.push(r)):Promise.resolve(),...options});
  game.on('cue',c=>{if(c.type==='turn')turns.push(c.data.player.id.replace('uid:',''));});
  const settle=async()=>{for(let i=0;i<300;i++)await new Promise(r=>setImmediate(r));};
  // 不让堵车打乱顺序（堵车另外测）
  const land=game.engine.land.bind(game.engine);game.engine.land=async p=>{await land(p);if(!options.jam)p.jam=false;};
  const roll=async uid=>{chat(game,uid,'摇');await settle();};
  return {game,dir,waits,turns,settle,roll,timeout:async()=>{waits.pop()();await settle();},waiting:()=>game.snapshot().waiting?.name};
}

test('编号制：按参与的先后 1、2、3 一个一个来，没轮到的摇了不算；最后一号走完回到 1 号',async t=>{
  const {game,turns,settle,roll,waiting}=await roundFixture(t);
  for(const uid of [5,3,9])chat(game,uid,'参与');
  assert.deepEqual(game.snapshot().players.map(p=>[p.seat,p.name]),[[1,'观众5'],[2,'观众3'],[3,'观众9']]);
  await game.action({action:'start'});
  assert.equal(waiting(),'观众5');assert.deepEqual(game.snapshot().next,{id:'uid:3',name:'观众3',seat:2});
  await roll(9);await roll(3);
  assert.deepEqual(turns,[],'没轮到，摇了不算');assert.equal(waiting(),'观众5');
  await roll(5);assert.equal(waiting(),'观众3','前面抢着摇的不算数，要等他再摇');
  await roll(5);assert.deepEqual(turns,['5'],'1 号走完不能接着再走');
  await roll(3);await roll(9);assert.deepEqual(turns,['5','3','9']);assert.equal(waiting(),'观众5');
  // 等 3 号摇的时候有人参加：是 4 号，3 号走完就轮到他
  await roll(5);await roll(3);chat(game,1,'参与');assert.equal(game.snapshot().players[3].seat,4);
  await roll(9);assert.equal(waiting(),'观众1');await roll(1);assert.equal(waiting(),'观众5');
  assert.deepEqual(turns,['5','3','9','5','3','9','1']);
  await settle();
});

test('第一位做完惩罚，一定轮到第二位，不会又是第一位（奖励玩法、卡片不倒计时）',async t=>{
  const {game,turns,settle,roll,waiting}=await roundFixture(t,{countdown:false});
  await game.action({action:'configure',config:{mode:'reward',reward_percent:0,penalties:['学猫叫']}});
  await game.playerAction({type:'join',host:true,name:'主播',piece:'cat'});
  await game.action({action:'demo',count:2});chat(game,7,'参与');
  const host={type:'roll',token:game.hostToken};
  await game.action({action:'start'});
  const done=async()=>{assert.equal(game.snapshot().card_open,true);await game.action({action:'finish_card'});await settle();};
  for(let n=0;n<3;n++){
    assert.equal(waiting(),'主播');await game.playerAction(host);await settle();await done();
    assert.equal(game.snapshot().turn.name,'试玩观众1','试玩观众轮到了自己摇');
    await assert.rejects(game.playerAction(host),/还没轮到你，你是 1 号，现在是 2 号/);
    await done();await done();assert.equal(waiting(),'观众7');await roll(7);await done();
  }
  assert.deepEqual(turns,Array.from({length:3},()=>['host','demo-1','demo-2','7']).flat());
});

test('默认一直等轮到的人；主播点跳过、踢人就到下一位；编号不给别人用',async t=>{
  const {game,waits,turns,roll,settle,waiting}=await roundFixture(t);
  await enroll(game,[1,2,3]);await settle();
  assert.equal(waits.length,0,'没有计时');assert.equal(game.snapshot().waiting.deadline,0);
  await game.action({action:'skip_turn'});await settle();assert.equal(waiting(),'观众2');
  await game.action({action:'kick',id:'uid:2'});await settle();assert.equal(waiting(),'观众3');
  chat(game,4,'参与');assert.deepEqual(game.snapshot().players.map(p=>p.seat),[1,3,4],'2 号空着');
  await roll(3);await roll(4);assert.equal(waiting(),'观众1');await roll(1);assert.equal(waiting(),'观众3');
  assert.deepEqual(turns,['3','4','1']);
  await game.action({action:'kick',id:'uid:4'});await game.action({action:'kick',id:'uid:3'});await settle();assert.equal(waiting(),'观众1');
  await game.action({action:'kick',id:'uid:1'});await settle();
  assert.equal(game.snapshot().running,false);await assert.rejects(game.action({action:'skip_turn'}),/没有在等/);
  // 人走光了，新来的照样能玩
  chat(game,8,'参与');await settle();assert.equal(waiting(),'观众8');
});

test('设了几秒跳过：只跳过这一次，下一圈照样轮到他；一圈都没人摇就停下来等',async t=>{
  const {game,turns,roll,timeout,waiting}=await roundFixture(t);
  await game.action({action:'configure',config:{skip_seconds:20}});
  await enroll(game,[1,2,3]);
  await roll(1);assert.equal(waiting(),'观众2');
  await timeout();assert.equal(waiting(),'观众3');await roll(3);await roll(1);
  assert.equal(waiting(),'观众2','2 号没有被一直跳过');await roll(2);assert.deepEqual(turns,['1','3','1','2']);
  for(const name of ['观众3','观众1','观众2']){assert.equal(waiting(),name);await timeout();}
  assert.equal(waiting(),'观众3');assert.equal(game.snapshot().waiting.ms,0,'一圈没人摇，不再自己转');
  await roll(2);assert.equal(waiting(),'观众1','有人想玩就接着往下轮');assert.equal(game.snapshot().waiting.ms,20000);
  // 等的时候关掉自动跳过：到点也不跳
  await game.action({action:'configure',config:{skip_seconds:0}});await timeout();assert.equal(waiting(),'观众1');
});

test('重启、切换平台后还是轮到原来那一位；重开从 1 号开始；旧存档的编号按参与的先后重新编',async t=>{
  const {game,dir,roll,settle,waiting}=await roundFixture(t);
  await enroll(game,[1,2,3]);await roll(1);assert.equal(waiting(),'观众2');
  await game.action({action:'configure',config:{mode:'reward'}});assert.equal(game.snapshot().mode,'reward','没人在走，马上换');assert.equal(waiting(),'观众2');
  await game.deactivate();await settle();assert.equal(waiting(),undefined);
  game.resume();assert.equal(waiting(),'观众2');
  await game.close();
  const open=async()=>{const g=await new FuwengGame(dir,{random:seeded(),sleep:()=>Promise.resolve()}).init();t.after(()=>g.close());return g;};
  const again=await open();assert.equal(again.snapshot().waiting,null);again.resume();assert.equal(again.snapshot().waiting.name,'观众2');
  await again.action({action:'restart'});await settle();
  assert.equal(again.snapshot().phase,'enrolling');assert.equal(again.snapshot().waiting,null);assert.equal(again.snapshot().running,false);
  await again.action({action:'start'});assert.equal(again.snapshot().waiting.name,'观众1');
  await again.close();
  // 4.4.2 以前：2 号被踢后，后来的人捡了 2 号
  const file=path.join(dir,'fuweng.json'),old=JSON.parse(await fs.readFile(file,'utf8'));
  old.players[1].seat=3;old.players[2].seat=2;old.config.turn_seconds=20;old.config.jam_seconds=30;old.players[0].away=true;await fs.writeFile(file,JSON.stringify(old));
  const moved=await open();
  assert.deepEqual(moved.snapshot().players.map(p=>[p.seat,p.name]),[[1,'观众1'],[2,'观众2'],[3,'观众3']]);
  assert.equal(moved.snapshot().config.skip_seconds,0,'旧版存下来的 20 秒不带过来');
});

test('堵车：下一轮停一次，再下一轮照常',async t=>{
  const {game,turns,roll,settle,waiting}=await roundFixture(t,{jam:true});
  const cues=[];game.on('cue',c=>{if(c.type==='result'&&/jam/.test(c.data.kind))cues.push([c.data.kind,c.data.seat]);});
  await enroll(game,[1,2,3]);game.engine.land=async()=>{};
  game.engine.find('uid:2').jam=true;
  await roll(1);assert.equal(waiting(),'观众3');assert.deepEqual(cues,[['jam-wait',2]]);
  await roll(3);await roll(1);assert.equal(waiting(),'观众2');assert.deepEqual(turns,['1','3','1']);
  // 只有一个人也不会卡住
  await game.action({action:'kick',id:'uid:1'});await game.action({action:'kick',id:'uid:3'});game.engine.find('uid:2').jam=true;
  await roll(2);assert.equal(waiting(),'观众2');await settle();
});

test('大冒险、奖惩卡片默认不倒计时：一直等主播点「下一位」；打开倒计时才自动走',async t=>{
  const cards=[];
  const {game,turns,settle,waiting}=await roundFixture(t,{countdown:false,sleep:ms=>ms===8000?new Promise(r=>cards.push(r)):Promise.resolve()});
  await game.action({action:'configure',config:{mode:'reward'}});
  const shown=[];game.on('cue',c=>{if(c.type==='result'&&['reward','penalty'].includes(c.data.kind))shown.push(c.data.ms);});
  chat(game,1,'参与');chat(game,2,'参与');await game.action({action:'start'});
  chat(game,1,'摇');await settle();
  assert.equal(game.snapshot().card_open,true);assert.equal(cards.length,0,'没有计时');assert.deepEqual(shown,[0]);assert.deepEqual(turns,['1']);
  await game.action({action:'finish_card'});await settle();assert.equal(waiting(),'观众2');chat(game,2,'摇');await settle();
  assert.deepEqual(turns,['1','2']);assert.equal(game.snapshot().card_open,true);
  // 卡片开着时打开倒计时：从现在开始数；又关掉就不自动收
  await game.action({action:'configure',config:{card_countdown:true}});assert.equal(cards.length,1);
  await game.action({action:'configure',config:{card_countdown:false}});cards.pop()();await settle();assert.equal(game.snapshot().card_open,true);
  await game.action({action:'configure',config:{card_countdown:true}});cards.pop()();await settle();
  assert.equal(game.snapshot().card_open,false);assert.equal(waiting(),'观众1');
  // 卡片开着时重开：不用先点下一位
  await game.action({action:'configure',config:{card_countdown:false}});
  chat(game,1,'摇');await settle();assert.equal(game.snapshot().card_open,true);
  await game.action({action:'restart'});await settle();
  assert.equal(game.snapshot().phase,'enrolling');assert.equal(game.snapshot().running,false);
});

test('手机上看到：自己几号、轮到没有、前面几个人；没轮到点了会说现在几号',async t=>{
  const {game,settle}=await roundFixture(t);
  for(const uid of [1,2,3])chat(game,uid,'参与');
  await game.action({action:'configure',config:{join_mode:'scan'}});
  const a=(await game.playerAction({type:'claim',seat:1})).token,c=(await game.playerAction({type:'claim',seat:3})).token;
  await game.action({action:'start'});
  const me=token=>{const m=game.playerView(token).me;return [m.seat,m.my_turn,m.ahead];};
  assert.deepEqual(me(a),[1,true,0]);assert.deepEqual(me(c),[3,false,2]);assert.equal(game.playerView(a).waiting.phone,true);
  await assert.rejects(game.playerAction({type:'roll',token:c}),/还没轮到你，你是 3 号，现在是 1 号/);
  await game.action({action:'skip_turn'});await settle();
  assert.deepEqual(me(c),[3,false,1]);assert.deepEqual(me(a),[1,false,2]);
  await game.action({action:'skip_turn'});await settle();assert.deepEqual(me(c),[3,true,0]);
  assert.equal(JSON.stringify(game.snapshot()).includes(a),false);
});

test('目标金额：有人的总资产到了就结束，公布前三名；重启还在；再来一局从头开始；不设就不结束',async t=>{
  const {dir,game}=await fixture(t);
  const cues=[];game.on('cue',c=>{if(c.type==='finish')cues.push(c.data);});
  assert.equal(game.snapshot().config.target_coins,0,'默认不结束');
  for(const target of [-1,1.5,2000,500,10000001])await assert.rejects(game.action({action:'configure',config:{target_coins:target}}),/目标金额/,String(target));
  await game.action({action:'configure',config:{target_coins:3000}});
  await assert.rejects(game.action({action:'configure',config:{start_coins:3000}}),/目标金额要比起始金币/);
  await enroll(game,[1,2,3,4]);
  // 2 号差一点点，1 号走完这一回合不会结束
  game.engine.state.players[1].coins=2500;
  chat(game,1,'摇');await idle(game);
  assert.equal(game.snapshot().phase,'running');assert.equal(cues.length,0);
  // 轮到 2 号：别人（3 号）早就超过了也算，走完这一回合就结束
  game.engine.state.players[2].coins=9000;
  chat(game,2,'摇');await idle(game);
  const s=game.snapshot();
  assert.equal(s.phase,'finished');assert.equal(s.waiting,null);assert.equal(s.turn,null);
  assert.equal(cues.length,1);assert.equal(s.finished.target,3000);
  assert.equal(s.finished.top.length,3);assert.equal(s.finished.top[0].seat,3);
  assert.ok(s.finished.top[0].assets>=3000&&s.finished.top[0].assets>=s.finished.top[1].assets);
  await assert.rejects(game.action({action:'start'}),/再来一局/);
  chat(game,3,'摇');await idle(game);assert.equal(game.snapshot().phase,'finished','结束后摇了不算');
  await game.close();
  const again=await new FuwengGame(dir,{random:seeded(),sleep:()=>Promise.resolve()}).init();t.after(()=>again.close());
  assert.equal(again.snapshot().phase,'finished');assert.equal(again.snapshot().finished.top[0].seat,3);
  await again.action({action:'restart'});
  const fresh=again.snapshot();
  assert.equal(fresh.phase,'enrolling');assert.equal(fresh.finished,null);assert.equal(fresh.players.length,4,'人留着');
  assert.ok(fresh.players.every(p=>p.coins===2000));
  await again.action({action:'start'});assert.equal(again.snapshot().phase,'running');
});

test('目标金额：奖励玩法不算；结束后换玩法回到报名；手机上看得到目标和谁赢了',async t=>{
  const {game}=await fixture(t);
  await game.action({action:'configure',config:{target_coins:3000}});
  await enroll(game,[1,2]);
  assert.equal(game.playerView(null).config.target_coins,3000);
  game.engine.state.players[0].coins=5000;chat(game,1,'摇');await idle(game);
  assert.equal(game.playerView(null).finished.top[0].seat,1);
  await game.action({action:'configure',config:{mode:'reward'}});
  assert.equal(game.snapshot().phase,'enrolling');assert.equal(game.snapshot().finished,null);
  assert.equal(game.playerView(null).config.target_coins,0);
  await game.action({action:'start'});game.engine.state.players[0].coins=5000;
  await round(game,[1,2,1,2]);assert.equal(game.snapshot().phase,'running');
});
