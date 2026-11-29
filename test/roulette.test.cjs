const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {RouletteGame,normalizeConfig,fireCount,volleyRisk,pullMs,MAX_PLAYERS,SHOT_GAP_MS,HIT_GAP_MS,PULL_MS,SKIP_GAP_MS}=require('../lib/roulette.cjs');

// random 按顺序吐出给定的数（装弹位置、中弹结果），用完就一直给 0
function sequence(values){let i=0;return n=>{const v=values[i++]??0;return v%n;};}
async function fixture(t,{random=sequence([]),...options}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-roulette-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=100000;const timers=[];
  const fake={setTimeout:(fn,ms)=>{const timer={fn,at:now+ms};timers.push(timer);return timer;},clearTimeout:timer=>{const i=timers.indexOf(timer);if(i>=0)timers.splice(i,1);}};
  const game=await new RouletteGame(dir,{random,now:()=>now,timers:fake,...options}).init();
  t.after(()=>game.close());
  return {dir,game,timers,advance:ms=>{now+=ms;},async tick(ms){now+=ms;for(const timer of timers.filter(x=>x.at<=now)){timers.splice(timers.indexOf(timer),1);timer.fn();}await game.queue;}};
}
const chat=(game,uid,text,user='观众'+uid)=>game.receiveChat({uid,text,user});
// 每局会洗牌，测试按洗完的实际顺序走
const uids=game=>game.state.players.map(p=>p.id.replace(/^uid:/,''));
const byUid=(game,uid)=>game.state.players.find(p=>p.id==='uid:'+uid);

test('设置校验：默认 7 个弹巢 1 发子弹，子弹至少留一个空膛',()=>{
  const c=normalizeConfig();
  assert.equal(c.chambers,7);assert.equal(c.bullets,1);assert.equal(c.keyword,'参与');assert.equal(c.fire_keyword,'开枪');assert.equal('results' in c,false);
  for(const input of [{chambers:1},{chambers:100},{bullets:0},{bullets:7},{chambers:3,bullets:3},{keyword:''},{keyword:'开枪'},{mode:'x'},null])assert.throws(()=>normalizeConfig(input));
  assert.equal(normalizeConfig({chambers:12,bullets:11}).bullets,11);
  assert.equal('auto_fire_seconds' in normalizeConfig({auto_fire_seconds:20}),false,'超时自动开枪已删掉，旧存档里的值直接忽略');
  assert.equal(c.effects_volume,100);assert.equal(c.music_volume,100);
  for(const input of [{effects_volume:-1},{music_volume:101},{effects_volume:50.5},{music_volume:'80'}])assert.throws(()=>normalizeConfig(input),/音量/);
  assert.equal(normalizeConfig({music_volume:0}).music_volume,0);
});

test('直播画面音量：游戏进行中也能调，别的设置不动',async t=>{
  const {game}=await fixture(t);
  await chat(game,'1','参与');await game.action({action:'start'});
  await game.action({action:'volume',effects_volume:60});
  assert.deepEqual([game.state.config.effects_volume,game.state.config.music_volume,game.state.config.chambers],[60,100,7]);
  await game.action({action:'volume',music_volume:0});assert.equal(game.snapshot().config.music_volume,0);
  await assert.rejects(game.action({action:'volume',effects_volume:200}),/音量/);
  assert.equal(game.state.phase,'running');
});

test('弹幕「参与」排队，轮到的人发「开枪」才算，显示中弹概率',async t=>{
  // 装弹：子弹在第 2 格（第三枪中）
  const {game,advance}=await fixture(t,{random:sequence([2,1])});
  await game.action({action:'configure',config:{auto_fire_seconds:0}});
  await chat(game,'1','我想参与');assert.equal(game.state.players.length,0,'口令要完全一致');
  await chat(game,'1','参与');await chat(game,'2','参与');await chat(game,'2','参与');await chat(game,'3','参与');
  assert.deepEqual(game.state.players.map(p=>p.character),['gambler','sheriff','cowgirl'],'人物形象轮流分配');
  await game.action({action:'start'});
  let s=game.snapshot();
  assert.deepEqual(s.round.odds,{live:1,left:7},'第一枪 1/7');
  const [a,b,c]=uids(game);
  assert.deepEqual([a,b,c],['3','1','2'],'开局洗牌');
  assert.equal(s.round.turn_id,'uid:'+a);assert.ok(s.round.cylinder.every(c=>c==='unknown'),'子弹位置不提前泄露');
  await chat(game,b,'开枪');assert.equal(game.snapshot().round.shots.length,0,'没轮到不算');
  assert.equal(byUid(game,b).message.kind,'turn');
  await chat(game,a,'开枪！');s=game.snapshot();
  assert.equal(s.round.shots[0].hit,false);assert.equal(s.round.turn_id,'uid:'+b);assert.equal(s.round.cylinder[0],'spent');
  assert.deepEqual(s.round.odds,{live:1,left:6},'空了一枪，概率升到 1/6');
  await chat(game,b,'开枪');assert.equal(game.snapshot().round.shots.length,1,'动画没演完不能连开');
  assert.equal(byUid(game,b).message.kind,'wait');
  advance(SHOT_GAP_MS);await chat(game,b,'开枪');
  advance(SHOT_GAP_MS);await chat(game,c,'开枪');
  s=game.snapshot();
  assert.equal(s.phase,'finished');assert.equal(s.round.shots[0].hit,true);
  assert.deepEqual(s.round.loser_ids,['uid:'+c]);assert.equal(s.round.cylinder[2],'live','结束后揭晓弹巢');
  assert.equal(s.round.odds,undefined,'结束后不给概率');
});

test('淘汰赛：中弹出局、重新装弹，打到只剩一人；主播可以代扣扳机',async t=>{
  const {game,advance}=await fixture(t,{random:sequence([0,0,0,0])});
  await game.action({action:'configure',config:{mode:'elimination',chambers:6,bullets:1,auto_fire_seconds:0}});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'start'});
  const [a,b,c]=uids(game);
  await game.action({action:'fire'});// 第一位第 0 格就中
  let s=game.snapshot();
  assert.equal(s.phase,'running');assert.equal(byUid(game,a).status,'dead');assert.equal(s.round.turn_id,'uid:'+b);assert.equal(s.round.reloads,1);
  assert.equal(s.round.shots[0].host,true);
  await assert.rejects(game.action({action:'fire'}),/动画/);
  advance(HIT_GAP_MS);await chat(game,a,'开枪');assert.equal(game.snapshot().round.shots.length,1,'出局的人不能再开');
  await game.action({action:'fire'});
  s=game.snapshot();
  assert.equal(s.phase,'finished');assert.equal(s.round.winner_id,'uid:'+c);assert.equal(s.round.loser_ids.length,2);
  await game.action({action:'restart'});
  assert.ok(game.snapshot().players.every(p=>p.status==='alive'),'重开后全员复活');
});

test('没有超时自动开枪：轮到的人不开就一直等，不会有定时器替他开',async t=>{
  const {game,timers,tick}=await fixture(t,{random:sequence([3])});
  await game.action({action:'configure',config:{chambers:4,bullets:1,auto_fire_seconds:10}});
  await chat(game,'1','参与');await chat(game,'2','参与');
  await game.action({action:'start'});
  assert.equal(timers.length,0);
  await tick(600000);assert.equal(game.snapshot().round.shots.length,0,'等 10 分钟也不会自动开');
  await game.action({action:'pause'});await game.action({action:'resume'});assert.equal(timers.length,0);
});

test('设置随时能改、随时能重开：保存后马上生效，游戏中改了弹巢/子弹/玩法这局马上重新装弹',async t=>{
  // 第一局子弹在第 5 格（洗牌用 0、0）；改成 12 格 3 发装在 0、1、2 格；淘汰赛中弹后重装 3、4、5；重开再装 6、7、8（洗牌 0、0）
  const {game,advance}=await fixture(t,{random:sequence([5,0,0,0,1,2,3,4,5,6,7,8,0,0])});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'restart'});// 报名阶段点「重开」= 直接开局
  assert.equal(game.state.phase,'running');assert.deepEqual(game.state.round.rules,{chambers:7,bullets:1,mode:'single'});
  const [first,second]=uids(game);
  await chat(game,first,'开枪');assert.equal(game.snapshot().round.shots.length,1);
  // 这一枪的动画还没演完：改弹巢先不让存，说清楚原因；设置原样不动
  await assert.rejects(game.action({action:'configure',config:{chambers:12,bullets:3}}),/动画/);
  assert.equal(game.state.config.chambers,7);
  advance(SHOT_GAP_MS);
  await game.action({action:'configure',config:{chambers:12,bullets:3,mode:'elimination',fire_keyword:'砰'}});
  let s=game.snapshot();
  assert.equal(s.round.cylinder.length,12,'这局马上换成 12 格');assert.deepEqual(s.round.odds,{live:3,left:12});assert.deepEqual(s.round.rules,{chambers:12,bullets:3,mode:'elimination'});
  assert.equal(s.round.shots.length,1,'开枪记录还在');assert.equal(s.round.turn_id,'uid:'+second,'轮到谁不变');assert.equal(s.round.rules_changed_at,s.now);assert.ok(s.round.cylinder.every(c=>c==='unknown'));
  await chat(game,second,'开枪');assert.equal(game.snapshot().round.shots.length,1,'开枪口令马上换成新的');
  await chat(game,second,'砰');s=game.snapshot();
  assert.equal(s.round.shots[0].hit,true);assert.equal(byUid(game,second).status,'dead','马上按淘汰赛打：中弹出局');assert.equal(s.phase,'running');
  // 只改口令：不重新装弹
  const at=s.round.rules_changed_at;advance(HIT_GAP_MS);
  await game.action({action:'configure',config:{keyword:'来'}});assert.equal(game.snapshot().round.rules_changed_at,at);assert.deepEqual(game.snapshot().round.odds,{live:3,left:12});
  // 暂停中也能重开，用最新设置
  await game.action({action:'pause'});
  await game.action({action:'restart'});s=game.snapshot();
  assert.equal(s.phase,'running');assert.equal(s.round.cylinder.length,12);assert.deepEqual(s.round.odds,{live:3,left:12});assert.equal(s.round.rules.mode,'elimination');assert.equal(s.round.shots.length,0);
});

test('游戏中改成淘汰赛：这局只剩一个人在打时不让改',async t=>{
  // 开局 7 格 1 发装在第 3 格；改成 30 格 2 发装在 5、9 格
  const {game}=await fixture(t,{random:sequence([3,5,9])});
  await chat(game,'1','参与');await game.action({action:'start'});
  await assert.rejects(game.action({action:'configure',config:{mode:'elimination'}}),/只剩一个人/);
  assert.equal(game.state.config.mode,'single');
  await game.action({action:'configure',config:{chambers:30,bullets:2}});
  assert.deepEqual(game.snapshot().round.odds,{live:2,left:30},'单人局改弹巢照样马上生效');
});

test('踢人、调整顺序、换形象、主播加入与人数上限，存档能读回',async t=>{
  const {dir,game}=await fixture(t);
  await Promise.all(Array.from({length:MAX_PLAYERS+3},(_,i)=>chat(game,'u'+i,'参与')));
  assert.equal(game.state.players.length,MAX_PLAYERS);
  await game.action({action:'reset'});
  await chat(game,'1','参与');await chat(game,'2','参与');await chat(game,'3','参与');
  await game.action({action:'host_join',anchor:{uid:'99',name:'萝卜主播',face:'https://i0.hdslb.com/a.png'}});
  assert.equal(game.state.host_id,'uid:99');
  await assert.rejects(game.action({action:'host_join',anchor:{uid:'99'}}),/已经在名单/);
  await game.action({action:'kick',id:'uid:2'});
  await chat(game,'2','参与');assert.equal(game.state.players.some(p=>p.id==='uid:2'),false,'踢出后不能自己再报名');
  await game.action({action:'reorder',ids:['uid:99','uid:3','uid:1']});
  assert.deepEqual(uids(game),['99','3','1']);
  await game.action({action:'character',id:'uid:3',character:'sheriff'});
  await assert.rejects(game.action({action:'character',id:'uid:3',character:'robot'}));
  assert.equal(byUid(game,'3').character,'sheriff');
  await game.action({action:'start'});
  const [first,second]=game.state.players.map(p=>p.id);
  assert.equal(game.snapshot().round.turn_id,first);
  await game.action({action:'kick',id:first});
  assert.equal(game.snapshot().round.turn_id,second,'踢掉当前的人，轮到下一位');
  if(game.state.players.some(p=>p.id==='uid:99'))await game.action({action:'kick',id:'uid:99'});
  assert.equal(game.state.host_id,null,'踢掉主播就取消主播标记');
  const left=game.state.players.map(p=>[p.id,p.character]);
  const again=await new RouletteGame(dir).init();
  assert.equal(again.state.phase,'paused','重开软件后先暂停');
  assert.deepEqual(again.state.players.map(p=>[p.id,p.character]),left);
});

test('自动连局：动画演完倒数开下一局，每局重新洗牌，战绩进最强幸存者榜，可以停在这局',async t=>{
  // 每局子弹都装在第 0 格：第一个开枪的人必中
  const {game,timers,tick}=await fixture(t,{random:()=>0});
  await game.action({action:'configure',config:{auto_fire_seconds:0,auto_next_seconds:10}});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'start'});
  assert.equal(game.snapshot().round.number,1);
  assert.deepEqual(uids(game),['2','3','1'],'第一局洗牌');
  await chat(game,'2','开枪');
  let s=game.snapshot();
  assert.equal(s.phase,'finished');
  assert.equal(s.round.next_round_at,s.round.shots[0].time+HIT_GAP_MS+10000,'中弹动画演完才开始倒数');
  assert.deepEqual(s.leaderboard.map(x=>[x.name,x.survived,x.played]),[['观众1',1,1],['观众3',1,1],['观众2',0,1]]);
  // 两局之间：能改设置、能报名
  await game.action({action:'configure',config:{chambers:6}});
  await chat(game,'4','参与');assert.equal(game.state.players.at(-1).status,'alive','两局之间报名，下一局直接上');
  await tick(HIT_GAP_MS+9999);assert.equal(game.snapshot().phase,'finished');
  await tick(1);s=game.snapshot();
  assert.equal(s.phase,'running');assert.equal(s.round.number,2);
  assert.deepEqual(uids(game),['3','1','4','2'],'第二局重新洗牌，两局之间报名的也洗进去');assert.equal(s.round.turn_id,'uid:3');
  assert.equal(s.round.cylinder.length,6,'新设置在下一局生效');
  // 这局开打后才报名的人排到下一局，发开枪也不算
  await chat(game,'5','参与');assert.equal(game.state.players.at(-1).status,'waiting');
  await chat(game,'5','开枪');assert.equal(game.state.players.at(-1).message.kind,'waiting');
  await chat(game,'3','开枪');s=game.snapshot();
  assert.equal(s.phase,'finished');assert.equal(timers.length,1);
  assert.equal(s.leaderboard.find(x=>x.name==='观众5'),undefined,'没上场的不记战绩');
  await game.action({action:'hold'});assert.equal(game.snapshot().round.next_round_at,null);assert.equal(timers.length,0,'停在这局');
  await game.action({action:'restart'});s=game.snapshot();
  assert.equal(s.round.number,3);assert.equal(s.round.turn_id,s.players[0].id);assert.deepEqual(uids(game),['1','4','2','5','3']);assert.ok(s.players.every(p=>p.status==='alive'),'新一局全员上场');
  await game.action({action:'reset'});assert.equal(game.snapshot().leaderboard.length,4,'重新报名不清榜');
  await game.action({action:'clear_stats'});assert.deepEqual(game.snapshot().leaderboard,[]);
});

test('自动下一局填 0 就不倒数；软件重开后不会自己开下一局',async t=>{
  const {dir,game,timers}=await fixture(t,{random:()=>0});
  await game.action({action:'configure',config:{auto_fire_seconds:0,auto_next_seconds:0}});
  await chat(game,'1','参与');await game.action({action:'start'});await chat(game,'1','开枪');
  assert.equal(game.snapshot().round.next_round_at,null);assert.equal(timers.length,0);
  assert.throws(()=>normalizeConfig({auto_next_seconds:2}));assert.throws(()=>normalizeConfig({auto_next_seconds:121}));
  await game.action({action:'configure',config:{auto_next_seconds:5}});
  await game.action({action:'restart'});await chat(game,'1','开枪');
  assert.ok(game.snapshot().round.next_round_at);
  const again=await new RouletteGame(dir).init();
  assert.equal(again.state.round.next_round_at,null);
});

test('开枪口令带枪数：开枪3 / 开3枪 / 开三枪，中文数字也认',()=>{
  const cases={'开枪':1,'开枪！':1,'开枪3':3,'开枪 3':3,'开枪x3':3,'开3枪':3,'连开三枪':3,'开枪九':9,'开枪十二':12,'开 5 枪':5,'开枪0':1,'我不开枪':1,'参与':null,'开心':null};
  for(const [text,n] of Object.entries(cases))assert.equal(fireCount(text,'开枪'),n,text);
  assert.equal(fireCount('砰2','砰'),2);assert.equal(fireCount('bang 4','bang'),4);assert.equal(fireCount('b.ng','b.ng'),1,'口令里的符号按原样匹配');
  assert.equal(Math.round(volleyRisk(1,10,9)*100),90);assert.equal(volleyRisk(1,1,1),1);assert.equal(Math.round(volleyRisk(2,7,3)*1000),714);
});

test('连开几枪：前几枪都空就活下来，任意一枪有子弹就中弹，后面的不再开',async t=>{
  // 10 个弹巢 1 发子弹，子弹在最后一格（第 9 格）
  const {game,advance}=await fixture(t,{random:sequence([9])});
  await game.action({action:'configure',config:{chambers:10,bullets:1,auto_fire_seconds:0}});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'start'});
  const [a,b,c]=uids(game);
  await chat(game,a,'开枪9');
  let s=game.snapshot(),shot=s.round.shots[0];
  assert.equal(shot.hit,false);assert.deepEqual(shot.chambers,[0,1,2,3,4,5,6,7,8]);assert.equal(shot.count,9);assert.equal(shot.risk,.9);
  assert.equal(s.round.next_shot_at,shot.time+SHOT_GAP_MS+8*PULL_MS,'连开每多一下，动画多 0.7 秒');
  assert.deepEqual(s.round.odds,{live:1,left:1},'把风险全留给下一位');assert.equal(s.round.turn_id,'uid:'+b);
  advance(SHOT_GAP_MS+8*PULL_MS);await chat(game,b,'开5枪');
  s=game.snapshot();shot=s.round.shots[0];
  assert.equal(shot.hit,true);assert.equal(shot.count,1,'最多开到弹巢剩下的格数');assert.equal(s.phase,'finished');assert.deepEqual(s.round.loser_ids,['uid:'+b]);
  assert.equal(s.leaderboard.find(x=>x.id==='uid:'+c).survived,1);
  // 子弹在第 2 格：开三枪，第三枪中
  await game.action({action:'configure',config:{chambers:10,bullets:1,auto_fire_seconds:0}});
  game.random=sequence([2]);await game.action({action:'restart'});
  const first=uids(game)[0];
  await chat(game,first,'开枪五');
  shot=game.snapshot().round.shots[0];
  assert.equal(shot.hit,true);assert.deepEqual(shot.chambers,[0,1,2],'中弹后剩下的不再开');assert.equal(shot.count,5);assert.equal(shot.risk,.5);
  assert.equal(game.snapshot().round.next_shot_at,shot.time+HIT_GAP_MS+2*PULL_MS);
});

test('淘汰赛连开：中弹就出局，重新装弹轮到下一位',async t=>{
  const {game}=await fixture(t,{random:sequence([3])});
  await game.action({action:'configure',config:{mode:'elimination',chambers:6,bullets:1,auto_fire_seconds:0}});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'start'});
  const [a,b]=uids(game);
  await chat(game,a,'开枪6');
  const s=game.snapshot();
  assert.deepEqual(s.round.shots[0].chambers,[0,1,2,3]);assert.equal(byUid(game,a).status,'dead');
  assert.equal(s.round.reloads,1);assert.deepEqual(s.round.odds,{live:1,left:6});assert.equal(s.round.turn_id,'uid:'+b);
});

test('主播参与：主播账号自动认出来，轮到主播时能在控制台连开；轮到观众只能替他扣一下',async t=>{
  const {dir,game,advance}=await fixture(t,{random:sequence([6])});
  await game.action({action:'configure',config:{auto_fire_seconds:0}});
  // 主播自己发「参与」：自动标成主播
  await game.receiveChat({uid:'99',user:'萝卜主播',text:'参与',anchor:true});
  assert.equal(game.state.host_id,'uid:99');
  await chat(game,'1','参与');await chat(game,'2','参与');
  await assert.rejects(game.action({action:'host_join',anchor:{uid:'99'}}),/已经在名单/);
  await game.action({action:'start'});
  // 一直开到轮到主播
  while(game.state.round.turn_id!=='uid:99'){
    await assert.rejects(game.action({action:'fire',count:2}),/轮到主播自己/);
    await game.action({action:'fire'});advance(SHOT_GAP_MS);
  }
  assert.equal(game.state.round.shots[0].host,true,'替观众扣的算代扣');
  await assert.rejects(game.action({action:'fire',count:0}),/1～99/);
  const before=game.state.round.position;
  await game.action({action:'fire',count:2});
  const shot=game.snapshot().round.shots[0];
  assert.equal(shot.host,false,'主播开自己的枪不算代扣');assert.equal(shot.anchor,true);assert.equal(shot.count,2);assert.deepEqual(shot.chambers,[before,before+1]);
  // 抖音偶尔拿不到主播 uid：弹幕带主播标记也能对回主播那一位
  game.random=sequence([6]);await game.action({action:'restart'});
  while(game.state.round.turn_id!=='uid:99'){await game.action({action:'fire'});advance(SHOT_GAP_MS);}
  await game.receiveChat({uid:'0',user:'萝卜主播',text:'开3枪',anchor:true});
  assert.equal(game.snapshot().round.shots[0].id,'uid:99');assert.equal(game.snapshot().round.shots[0].count,3);
  assert.ok(game.snapshot().round.shots[0].anchor);
  // 手动改主播标记、存档读回
  await game.action({action:'set_host',id:'uid:1'});assert.equal(game.state.host_id,'uid:1');
  await assert.rejects(game.action({action:'set_host',id:'uid:404'}),/不在名单/);
  const again=await new RouletteGame(dir).init();assert.equal(again.state.host_id,'uid:1');
  await game.action({action:'set_host',id:null});assert.equal(game.state.host_id,null);
  await game.action({action:'reset'});assert.equal(game.state.host_id,null);
});

test('弹巢最多 99 格：设置校验、连开很多枪时每一下变快（按要开的枪数算，不剧透）',async t=>{
  assert.deepEqual([normalizeConfig({chambers:99,bullets:98}).chambers,normalizeConfig({chambers:99,bullets:98}).bullets],[99,98]);
  for(const input of [{chambers:100},{chambers:99,bullets:99},{skips:-1},{skips:11},{skips:1.5},{skip_keyword:''},{skip_keyword:'参与'},{skip_keyword:'开枪'},{skip_keyword:'不开枪'},{fire_keyword:'跳过开枪'}])assert.throws(()=>normalizeConfig(input),JSON.stringify(input));
  assert.deepEqual([normalizeConfig().skip_keyword,normalizeConfig().skips,normalizeConfig({skips:0}).skips],['跳过',1,0]);
  assert.deepEqual([1,9,10,20,99].map(pullMs),[PULL_MS,PULL_MS,667,316,90]);
  // 99 格 1 发，子弹在第 50 格：观众连开 99 枪，开到第 51 枪中弹
  const {game}=await fixture(t,{random:sequence([50])});
  await game.action({action:'configure',config:{chambers:99,bullets:1}});
  await chat(game,'1','参与');await game.action({action:'start'});
  assert.deepEqual(game.snapshot().round.odds,{live:1,left:99});
  await assert.rejects(game.action({action:'fire',count:100}),/1～99/);
  await chat(game,'1','开枪99');
  const s=game.snapshot(),shot=s.round.shots[0];
  assert.equal(shot.hit,true);assert.equal(shot.chambers.length,51);assert.equal(shot.count,99);
  assert.equal(shot.pull_ms,90,'按要开的 99 枪定节奏，不按实际开到第几枪');
  assert.equal(s.round.next_shot_at,shot.time+HIT_GAP_MS+50*90);
});

test('跳过：轮到的人发「跳过」把这一枪让给下一位，弹巢不转；每局次数用完就不能再跳，新的一局重新算',async t=>{
  const {game,advance}=await fixture(t,{random:sequence([6])});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'start'});
  const [a,b,c]=uids(game);
  await chat(game,b,'跳过');
  assert.equal(game.snapshot().round.turn_id,'uid:'+a,'没轮到不能跳');assert.equal(byUid(game,b).message.kind,'turn');
  await chat(game,a,'我跳过');
  let s=game.snapshot();
  assert.equal(s.round.turn_id,'uid:'+b,'轮到下一位');assert.deepEqual(s.round.odds,{live:1,left:7},'弹巢没转，概率原样留给他');
  assert.equal(s.round.shots.length,0);assert.deepEqual(s.round.skips,{['uid:'+a]:1});
  assert.equal(s.round.last_skip.id,'uid:'+a);assert.equal(s.round.last_skip.to,'uid:'+b);assert.equal(s.round.last_skip.left,0);assert.equal(s.round.last_skip.host,false);
  assert.equal(s.round.skip_log.length,1);assert.equal(byUid(game,a).message.kind,'skip');
  // 跳过后停 1.5 秒（画面喊「跳过」），这期间开枪不算
  await chat(game,b,'开枪');assert.equal(game.snapshot().round.shots.length,0);assert.equal(byUid(game,b).message.kind,'wait');
  advance(SKIP_GAP_MS);
  await chat(game,b,'跳过');await chat(game,c,'跳过');
  assert.equal(byUid(game,c).message.kind,'wait','上一个跳过的 1.5 秒还没过');advance(SKIP_GAP_MS);await chat(game,c,'跳过');
  s=game.snapshot();assert.equal(s.round.turn_id,'uid:'+a,'b、c 各跳一次，又轮回 a');
  advance(SKIP_GAP_MS);
  await chat(game,a,'跳过');
  assert.equal(game.snapshot().round.turn_id,'uid:'+a,'次数用完了，还是轮到他');assert.equal(byUid(game,a).message.kind,'noskip');
  // 弹幕里同时有开枪口令：算开枪
  await chat(game,a,'不跳过了开枪');assert.equal(game.snapshot().round.shots.length,1);
  // 新的一局：次数重新算
  await game.action({action:'restart'});
  s=game.snapshot();assert.deepEqual(s.round.skips,{});assert.deepEqual(s.round.skip_log,[]);assert.equal(s.round.last_skip,null);
});

test('跳过次数设成 0 就不能跳；只剩一个人时没人能接；设置改了马上生效',async t=>{
  const {game,advance}=await fixture(t);
  await game.action({action:'configure',config:{skips:0}});
  await chat(game,'1','参与');await game.action({action:'start'});
  await chat(game,'1','跳过');
  assert.equal(byUid(game,'1').message.kind,'alone','只有一个人：跳了也没人接');
  await chat(game,'2','参与');await game.action({action:'restart'});
  const [a]=uids(game);
  await chat(game,a,'跳过');assert.equal(byUid(game,a).message.kind,'noskip');assert.equal(game.snapshot().round.turn_id,'uid:'+a);
  await game.action({action:'configure',config:{skips:2,skip_keyword:'过'}});
  await chat(game,a,'过');assert.notEqual(game.snapshot().round.turn_id,'uid:'+a,'跳过次数、口令保存后马上生效');
  advance(SKIP_GAP_MS);
});

test('主播在控制台跳过：替观众跳（挂机时用）不限次数、不占他的次数；轮到主播自己用主播的次数',async t=>{
  const {game,advance}=await fixture(t,{random:sequence([6])});
  await game.receiveChat({uid:'99',user:'萝卜主播',text:'参与',anchor:true});
  for(const uid of ['1','2'])await chat(game,uid,'参与');
  await assert.rejects(game.action({action:'skip'}),/还没开始/);
  await game.action({action:'start'});
  // 一直替别人跳，直到轮到主播（替观众跳过不限次数、不占他的次数）
  async function skipOthersUntilHost(){
    for(let i=0;game.snapshot().round.turn_id!=='uid:99';i++){
      const who=game.snapshot().round.turn_id;
      await game.action({action:'skip'});
      const r=game.snapshot().round;assert.equal(r.skips[who],undefined,'替观众跳过不占他的次数');assert.equal(r.last_skip.host,true);assert.equal(r.last_skip.left,null);
      // 跳过后 1.5 秒内再点：说清楚要等一下
      await assert.rejects(game.action({action:'skip'}),/动画/);
      advance(SKIP_GAP_MS);assert.ok(i<3);
    }
  }
  await skipOthersUntilHost();
  await game.action({action:'skip'});advance(SKIP_GAP_MS);
  let r=game.snapshot().round;
  assert.equal(r.skips['uid:99'],1,'主播自己跳过用主播的次数');assert.equal(r.last_skip.host,false);assert.equal(r.last_skip.anchor,true);
  await skipOthersUntilHost();
  await assert.rejects(game.action({action:'skip'}),/用完/,'主播自己的 1 次用完就不能再跳');
  assert.equal(game.snapshot().round.turn_id,'uid:99');
  await game.action({action:'pause'});
  await assert.rejects(game.action({action:'skip'}),/暂停/);
});
