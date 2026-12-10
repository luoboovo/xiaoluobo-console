const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {FuwengGame,normalizeConfig,BOARD}=require('../lib/fuweng.cjs');

// 可重复的随机数；sleep 直接放行，一回合在几个微任务里走完
function seeded(seed=7){let a=seed>>>0;return()=>{a=a+0x6D2B79F5>>>0;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return((t^t>>>14)>>>0)/4294967296;};}
async function fixture(t,{dir,...options}={}){
  dir=dir||await fs.mkdtemp(path.join(os.tmpdir(),'luobo-fuweng-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const game=await new FuwengGame(dir,{random:seeded(),sleep:()=>Promise.resolve(),...options}).init();
  t.after(()=>game.close());
  return {dir,game};
}
const idle=async game=>{for(let i=0;i<10000&&game.engine.running;i++)await new Promise(r=>setImmediate(r));};
const chat=(game,uid,text,extra={})=>game.receiveChat({uid,user:'观众'+uid,text,...extra});
const FACE='https://i0.hdslb.com/bfs/face/a.jpg';
// 弹幕参加：发「参与」报名，主播点开始
async function enroll(game,uids,extra={}){for(const uid of uids)chat(game,uid,'参与',extra[uid]||{});await game.action({action:'start'});}

test('设置校验：默认大富翁、口令「摇」，列表和数字都有范围',()=>{
  const c=normalizeConfig();
  assert.deepEqual([c.mode,c.join_mode,c.join_keyword,c.roll_keyword,c.start_coins,c.card_seconds,c.fork_seconds,c.reward_percent],['property','danmaku','参与','摇',2000,8,7,50]);
  assert.ok(c.rewards.length&&c.penalties.length&&c.dares.length);
  for(const input of [{mode:'x'},{roll_keyword:''},{roll_keyword:'1'},{roll_keyword:'左'},{join_mode:'x'},{join_keyword:'摇一摇'},{join_keyword:''},{start_coins:50},{card_seconds:2},{fork_seconds:31},{reward_percent:101},{dares:[]},{rewards:[],penalties:[]},{rewards:['x'.repeat(31)]},{rewards:Array.from({length:51},(_,i)=>'奖'+i)},null])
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
  chat(game,1,'摇');chat(game,2,'我也摇一个');chat(game,3,'摇');
  await idle(game);
  const s=game.snapshot();
  assert.equal(s.players.length,2,'没参加的人发「摇」不会加入');
  assert.equal(s.players[0].face,FACE);
  assert.notEqual(s.players[0].tile,BOARD.start,'走出了起点');
  assert.ok(['turn','roll','hop','result','turn-end','idle'].every(x=>cues.includes(x)),cues.join());
  assert.equal(s.turn,null);assert.equal(s.running,false);
  // 多走几轮让人买到地
  for(let i=0;i<8;i++){chat(game,1,'摇');chat(game,2,'摇');await idle(game);}
  const before=game.snapshot();
  assert.ok(Object.keys(before.owners).length>0,'走几轮总会买到地');
  await game.close();
  const again=await new FuwengGame(dir,{random:seeded(),sleep:()=>Promise.resolve()}).init();
  t.after(()=>again.close());
  const after=again.snapshot();
  assert.deepEqual(after.players.map(p=>[p.id,p.tile,p.coins,p.piece]),before.players.map(p=>[p.id,p.tile,p.coins,p.piece]));
  assert.deepEqual(after.owners,before.owners);
  assert.deepEqual(after.queue,[],'排队不存');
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

test('有人正在走时换玩法：清掉排队，等他走完再换，金币和地产清零',async t=>{
  let release;const gate=new Promise(r=>{release=r;});
  const {game}=await fixture(t,{sleep:()=>gate});
  await enroll(game,[1,2]);chat(game,1,'摇');chat(game,2,'摇');
  await new Promise(r=>setImmediate(r));
  assert.equal(game.snapshot().running,true);
  await game.action({action:'configure',config:{mode:'reward'}});
  let s=game.snapshot();
  assert.equal(s.mode,'property');assert.equal(s.pending_mode,'reward');assert.deepEqual(s.queue,[]);
  release();await idle(game);
  s=game.snapshot();
  assert.equal(s.mode,'reward');assert.equal(s.pending_mode,null);
  assert.deepEqual(s.owners,{});
  assert.ok(s.players.every(p=>p.coins===s.config.start_coins&&p.rewards===0));
  assert.equal(s.players.length,2,'排过队的人还是玩家，只是这次不走了');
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
  for(let i=0;i<10;i++){chat(game,1,'摇');chat(game,2,'摇');await idle(game);}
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
  for(let round=0;round<150;round++){for(let i=1;i<=8;i++)chat(game,i,'摇');await idle(game);}
  const s=game.snapshot(),ids=new Set(s.players.map(p=>p.id));
  assert.ok(s.players.every(p=>Number.isFinite(p.coins)&&p.coins>=0));
  assert.ok(Object.values(s.owners).every(o=>ids.has(o.owner)&&o.level>=1&&o.level<=3));
});

test('重开：人留着，回起点、金币和地清零，回到报名；有人正在走就等他走完',async t=>{
  const {game}=await fixture(t);
  await enroll(game,[1,2]);
  for(let i=0;i<6;i++){chat(game,1,'摇');chat(game,2,'摇');await idle(game);}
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
  await game.action({action:'start'});chat(game,1,'摇');chat(game,2,'摇');
  await new Promise(r=>setImmediate(r));
  await game.action({action:'restart'});
  assert.equal(game.snapshot().pending_restart,true);assert.deepEqual(game.snapshot().queue,[]);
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
  const pump=async()=>{for(let i=0;i<400&&(game.engine.running||waits.length);i++){
    const q=game.engine.prompt;
    if(q&&q.id===me().id){await game.playerAction({type:'answer',token,index:0});}
    else if(q){game.engine.answer(q.id,1);}
    else if(game.engine.dareWait)game.engine.finishDare();
    else{const w=waits.shift();if(w)w();}
    await new Promise(r=>setImmediate(r));}};
  for(let i=0;i<8;i++){await game.playerAction({type:'roll',token});await game.playerAction({type:'roll',token:other});chat(game,3,'摇');await pump();}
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
    await game.playerAction({type:'roll',token});
    for(let j=0;j<200&&game.engine.running;j++){const q=game.engine.prompt;if(q)game.engine.answer(q.id,1);if(game.engine.dareWait)game.engine.finishDare();await new Promise(r=>setImmediate(r));}
    await idle(game);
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
