const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {DiceGame,normalizeConfig,guessPick,outcomeOf,bigRange,ROLL_GAP_MS,MAX_GUESSES}=require('../lib/dice.cjs');

// random 按顺序吐出给定的数（洗牌、骰子点数），用完就一直给 0。骰子点数 = 数 % 6 + 1
function sequence(values){let i=0;return n=>{const v=values[i++]??0;return v%n;};}
const face=(...points)=>points.map(p=>p-1);
async function fixture(t,{random=sequence([]),dir,...options}={}){
  dir=dir||await fs.mkdtemp(path.join(os.tmpdir(),'luobo-dice-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=100000;
  const game=await new DiceGame(dir,{random,now:()=>now,...options}).init();
  t.after(()=>game.close());
  return {dir,game,advance:ms=>{now+=ms;}};
}
const chat=(game,uid,text,extra={})=>game.receiveChat({uid,text,user:'观众'+uid,...extra});
const byUid=(game,uid)=>game.state.players.find(p=>p.id==='uid:'+uid);

test('设置校验：默认比点数、3 颗骰子、点数最大的赢',()=>{
  const c=normalizeConfig();
  assert.deepEqual([c.mode,c.dice,c.rule,c.keyword,c.roll_keyword,c.big_keyword,c.small_keyword],['duel',3,'high','参与','摇','大','小']);
  for(const input of [{dice:0},{dice:7},{dice:2.5},{mode:'x'},{rule:'x'},{keyword:''},{keyword:'摇一摇'},{big_keyword:'小'},{big_keyword:'摇大'},{effects_volume:101},null])assert.throws(()=>normalizeConfig(input));
  const old=normalizeConfig({guess_seconds:20,auto_next_seconds:10});
  assert.equal('guess_seconds' in old||'auto_next_seconds' in old,false,'倒计时已经删掉，旧存档里的值直接忽略');
  assert.equal(normalizeConfig({dice:6,mode:'guess'}).dice,6);
});

test('猜大小的弹幕要整句一样，「大家好」不算猜大；大小按 3.5×骰子数分',()=>{
  const c=normalizeConfig();
  assert.equal(guessPick('大',c),'big');assert.equal(guessPick(' 小！！',c),'small');assert.equal(guessPick('猜大',c),'big');assert.equal(guessPick('大😀',c),'big');
  assert.equal(guessPick('大家好',c),null);assert.equal(guessPick('小萝卜',c),null);assert.equal(guessPick('大小',c),null);
  assert.deepEqual(bigRange(3),{small:[3,10],big:[11,18]});
  assert.deepEqual(bigRange(1),{small:[1,3],big:[4,6]});
  assert.deepEqual(bigRange(2),{small:[2,6],big:[8,12]});
  assert.equal(outcomeOf(10,3),'small');assert.equal(outcomeOf(11,3),'big');assert.equal(outcomeOf(7,2),'tie','两颗骰子正好 7 点是「和」');
});

test('比点数：弹幕报名、轮到的人发「摇」才算，全员摇完点数最大的赢，记进排行榜',async t=>{
  // 洗牌不换位置（1）；1 号摇 6、5、4；2 号摇 1、1、1（豹子）
  const {game,advance}=await fixture(t,{random:sequence([1,...face(6,5,4),...face(1,1,1)])});
  await chat(game,'1','我要参与');assert.equal(game.state.players.length,0,'报名口令要整句一样');
  await chat(game,'1','参与');
  await assert.rejects(game.action({action:'start'}),/至少需要两位/);
  await chat(game,'2','参与');await chat(game,'2','参与');assert.equal(game.state.players.length,2);
  await game.action({action:'start'});
  let s=game.snapshot();
  assert.equal(s.phase,'running');assert.equal(s.round.turn_id,'uid:1');assert.deepEqual(s.round.order,['uid:1','uid:2']);
  await chat(game,'2','摇');assert.equal(game.snapshot().round.rolls.length,0,'没轮到不算');assert.equal(byUid(game,'2').message.kind,'turn');
  await chat(game,'1','摇一摇！');s=game.snapshot();
  assert.deepEqual(s.round.rolls[0].values,[6,5,4]);assert.equal(s.round.rolls[0].total,15);assert.equal(s.round.turn_id,'uid:2');
  await chat(game,'2','摇');assert.equal(byUid(game,'2').message.kind,'wait','上一位还没开盅');assert.equal(game.snapshot().round.rolls.length,1);
  advance(ROLL_GAP_MS);
  await chat(game,'2','摇');s=game.snapshot();
  assert.equal(s.round.rolls[0].triple,true,'三个一样是豹子');assert.equal(s.round.rolls[0].total,3);
  assert.equal(s.phase,'finished');assert.deepEqual(s.round.result,{id:'uid:1',kind:'win',total:15,name:'观众1'});
  assert.equal(s.board_kind,'wins');assert.deepEqual(s.leaderboard.map(x=>[x.id,x.value,x.played]),[['uid:1',1,1]]);
  assert.equal('next_round_at' in s.round,false,'没有自动下一局，等主播点');
  advance(60000);assert.equal(game.snapshot().phase,'finished','过多久都停在这局');
  await chat(game,'1','摇');assert.equal(game.snapshot().round.rolls.length,2,'结束了再发摇不算');
});

test('比点数：一样大的加赛，只有打平的人再摇；设置成「最小的输」时找最小的',async t=>{
  // 三个人不换位置（1、1）；1 号 3+3=6、2 号 6+6=12、3 号 6+6=12 → 2、3 号加赛：2 号 1+1、3 号 2+2 → 3 号赢
  const {game,advance}=await fixture(t,{random:sequence([2,1,...face(3,3),...face(6,6),...face(6,6),...face(1,1),...face(2,2)])});
  await game.action({action:'configure',config:{dice:2}});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'start'});
  for(const uid of ['1','2','3']){await chat(game,uid,'摇');advance(ROLL_GAP_MS);}
  let s=game.snapshot();
  assert.equal(s.phase,'running');assert.equal(s.round.stage,1,'加赛');assert.deepEqual(s.round.contenders,['uid:2','uid:3']);assert.deepEqual(s.round.ties[0].ids,['uid:2','uid:3']);
  assert.equal(s.round.turn_id,'uid:2');
  await chat(game,'1','摇');assert.equal(byUid(game,'1').message.kind,'done','没打平的人不用再摇');
  await chat(game,'2','摇');advance(ROLL_GAP_MS);await chat(game,'3','摇');
  s=game.snapshot();assert.equal(s.phase,'finished');assert.equal(s.round.result.id,'uid:3');assert.equal(s.round.result.total,4);
  assert.deepEqual(s.leaderboard.map(x=>x.id),['uid:3']);
});

test('比点数「最小的输」：倒霉榜记输的次数；主播替挂机的人摇、主播加入',async t=>{
  const {game,advance}=await fixture(t,{random:sequence([1,...face(2),...face(5)])});
  await game.action({action:'configure',config:{dice:1,rule:'low'}});
  await chat(game,'1','参与');await game.action({action:'host_join',anchor:{uid:'99',name:'萝卜主播'}});
  assert.equal(game.state.host_id,'uid:99');
  await game.action({action:'start'});
  await game.action({action:'roll'});let s=game.snapshot();
  assert.equal(s.round.rolls[0].host,true,'替观众摇');assert.equal(s.round.rolls[0].id,'uid:1');
  await assert.rejects(game.action({action:'roll'}),/还没开盅/);
  advance(ROLL_GAP_MS);
  await chat(game,'99','摇',{anchor:true});s=game.snapshot();
  assert.equal(s.round.rolls[0].host,false);assert.equal(s.round.rolls[0].anchor,true);
  assert.deepEqual(s.round.result,{id:'uid:1',kind:'lose',total:2,name:'观众1'});
  assert.equal(s.board_kind,'losses');assert.deepEqual(s.leaderboard.map(x=>[x.id,x.value]),[['uid:1',1]]);
});

test('比点数：这局开打后报名的下一局再上；踢掉轮到的人轮到下一位，只剩一人这局作废',async t=>{
  const {game,advance}=await fixture(t,{random:sequence([2,1])});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'start'});
  await chat(game,'4','参与');assert.equal(byUid(game,'4').status,'waiting');
  await chat(game,'4','摇');assert.equal(byUid(game,'4').message.kind,'waiting');
  await game.action({action:'kick',id:'uid:1'});
  let s=game.snapshot();assert.equal(s.round.turn_id,'uid:2');assert.deepEqual(s.round.order,['uid:2','uid:3']);
  await chat(game,'2','摇');advance(ROLL_GAP_MS);
  await game.action({action:'kick',id:'uid:3'});
  s=game.snapshot();assert.equal(s.phase,'finished');assert.equal(s.round.result,null,'只剩一人，这局作废');assert.deepEqual(s.leaderboard,[]);
  await chat(game,'1','参与');assert.equal(game.state.players.length,2,'踢掉的人再发口令也进不来');
});

test('比点数打到一半改骰子数：这局马上按新设置重开；开盅动画没演完先不让改',async t=>{
  const {game,advance}=await fixture(t,{random:sequence([1,...face(3,3,3)])});
  await chat(game,'1','参与');await chat(game,'2','参与');await game.action({action:'start'});
  await chat(game,'1','摇');
  await assert.rejects(game.action({action:'configure',config:{dice:5}}),/开盅/);
  assert.equal(game.state.config.dice,3);
  advance(ROLL_GAP_MS);
  await game.action({action:'configure',config:{dice:5,keyword:'来'}});
  const s=game.snapshot();
  assert.equal(s.round.dice,5);assert.equal(s.round.rolls.length,0,'这局重开');assert.equal(s.round.restarted_at,s.now);assert.equal(s.phase,'running');
  await game.action({action:'configure',config:{roll_keyword:'摇骰'}});assert.equal(game.snapshot().round.restarted_at,s.now,'只改口令不重开');
});

test('猜大小：开始后大家发大、小（能改主意），没有倒计时，主播点开摇；猜对的记分、连对',async t=>{
  // 第一局 6+5+4=15 大；第二局 1+2+3=6 小
  const {game,advance}=await fixture(t,{random:sequence([...face(6,5,4),...face(1,2,3)])});
  await game.action({action:'configure',config:{mode:'guess'}});
  await chat(game,'1','大');assert.equal(game.snapshot().round,null,'没开始不收');
  await game.action({action:'start'});
  let s=game.snapshot();assert.equal('deadline' in s.round,false);
  await chat(game,'1','大');await chat(game,'2','小');await chat(game,'3','大家好');await chat(game,'2','大！');await chat(game,'4','小');
  s=game.snapshot();
  assert.equal(s.round.guesses.big.count,2);assert.equal(s.round.guesses.small.count,1);assert.equal(s.round.guesses.total,3);
  assert.equal(s.round.guesses.big.recent[0].name,'观众2','改主意的人排到最新');
  advance(600000);assert.equal(game.snapshot().round.roll,null,'过多久都不会自己开摇');
  await game.action({action:'roll'});
  s=game.snapshot();
  assert.equal(s.phase,'finished');assert.deepEqual(s.round.roll.values,[6,5,4]);assert.equal(s.round.outcome,'big');assert.equal(s.round.roll.by,'host');
  assert.deepEqual(s.round.winners.map(w=>w.id).sort(),['uid:1','uid:2']);
  await chat(game,'5','大');assert.equal(game.snapshot().round.guesses.total,3,'开摇后不收');
  assert.equal(s.board_kind,'guess');assert.deepEqual(s.leaderboard.map(x=>x.value),[1,1]);
  advance(600000);assert.equal(game.snapshot().phase,'finished','不会自己开下一局');
  await game.action({action:'restart'});
  s=game.snapshot();assert.equal(s.phase,'running');assert.equal(s.round.number,2);assert.equal(s.round.guesses.total,0);
  await chat(game,'1','小');await chat(game,'2','大');
  await game.action({action:'roll'});s=game.snapshot();
  assert.equal(s.round.outcome,'small');assert.equal(s.round.roll.by,'host');
  const stats=game.state.stats.guess;
  assert.deepEqual([stats['uid:1'].correct,stats['uid:1'].streak,stats['uid:1'].best],[2,2,2]);
  assert.deepEqual([stats['uid:2'].correct,stats['uid:2'].streak,stats['uid:2'].best],[1,0,1]);
  assert.equal(s.leaderboard[0].id,'uid:1');
});

test('猜大小：主播发摇骰口令马上开摇；暂停时不收竞猜',async t=>{
  const {game,advance}=await fixture(t);
  await game.action({action:'configure',config:{mode:'guess'}});
  await game.action({action:'start'});
  await chat(game,'1','摇');assert.equal(game.snapshot().round.roll,null,'观众发摇不算');
  await chat(game,'9','摇一下',{anchor:true});assert.equal(game.snapshot().round.roll.by,'anchor');
  advance(ROLL_GAP_MS);await game.action({action:'restart'});
  await game.action({action:'pause'});
  await chat(game,'2','小');assert.equal(game.snapshot().round.guesses.total,0,'暂停时不收');
  await assert.rejects(game.action({action:'roll'}),/暂停/);
  await game.action({action:'resume'});
  // 竞猜中改骰子数：马上换上，猜过的照样算
  await chat(game,'1','大');
  await game.action({action:'configure',config:{dice:1}});s=game.snapshot();
  assert.equal(s.round.dice,1);assert.deepEqual(s.range,{small:[1,3],big:[4,6]});assert.equal(s.round.guesses.total,1);
});

test('换玩法：这局作废回到开始前，报名名单和两边的排行榜都留着',async t=>{
  const {game,advance}=await fixture(t,{random:sequence([1,5,5,5,0,0,0])});
  await chat(game,'1','参与');await chat(game,'2','参与');await game.action({action:'start'});
  await chat(game,'1','摇');advance(ROLL_GAP_MS);await chat(game,'2','摇');advance(ROLL_GAP_MS);
  await game.action({action:'configure',config:{mode:'guess'}});
  let s=game.snapshot();
  assert.equal(s.phase,'enrolling');assert.equal(s.round,null);assert.equal(s.players.length,2);assert.equal(s.board_kind,'guess');assert.deepEqual(s.leaderboard,[]);
  await chat(game,'3','参与');assert.equal(game.state.players.length,2,'猜大小不用报名');
  await game.action({action:'configure',config:{mode:'duel'}});
  assert.equal(game.snapshot().leaderboard.length,1,'比点数的排行榜还在');
});

test('猜的人有上限；存档重开后进行中的局变成暂停，不自动开下一局',async t=>{
  const {game,dir}=await fixture(t);
  await game.action({action:'configure',config:{mode:'guess'}});
  await game.action({action:'start'});
  for(let i=0;i<MAX_GUESSES+5;i++)await chat(game,String(1000+i),i%2?'大':'小');
  assert.equal(game.snapshot().round.guesses.total,MAX_GUESSES);
  await game.action({action:'configure',config:{effects_volume:40}});// 存一次档（猜的弹幕只在内存里）
  await game.close();
  const again=await new DiceGame(dir,{now:()=>100000+5000}).init();
  const s=again.snapshot();
  assert.equal(s.phase,'paused');assert.equal(s.round.guesses.total,MAX_GUESSES);assert.equal(s.config.effects_volume,40);
  await again.close();
});
