const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {BlackjackGame,normalizeConfig,moveOf,handValue,isBlackjack,DEAL_STEP_MS,HIT_GAP_MS,DEALER_START_MS,SETTLE_MS,DEALER}=require('../lib/blackjack.cjs');

// random 按顺序吐出给定的数（只用来打乱座位），用完就一直给 0
function sequence(values){let i=0;return n=>{const v=values[i++]??0;return v%n;};}
// 按发牌顺序给牌（牌堆最后一张先发，所以倒过来放）；给的牌用完了接一副按顺序排的整牌
const FULL=['S','H','C','D'].flatMap(s=>['2','3','4','5','6','7','8','9','10','J','Q','K','A'].map(r=>r+s));
const stack=(...decks)=>{let k=0;return()=>[...FULL.slice().reverse(),...[...(decks[k++]||[])].reverse()];};
async function fixture(t,{random=sequence([1,1,1,1]),decks=[],...options}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-blackjack-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=100000;
  const game=await new BlackjackGame(dir,{random,now:()=>now,makeShoe:stack(...decks),...options}).init();
  t.after(()=>game.close());
  return {dir,game,advance:ms=>{now+=ms;}};
}
const chat=(game,uid,text,extra={})=>game.receiveChat({uid,text,user:'观众'+uid,...extra});
const anchor=(game,text)=>game.receiveChat({uid:'99',text,user:'主播',anchor:true});
const byUid=(game,uid)=>game.state.players.find(p=>p.id==='uid:'+uid);
const hand=(s,uid)=>s.round.hands['uid:'+uid];
const DEAL2=6*DEAL_STEP_MS;// 两个人开局发 6 张牌
// 最后一个人停牌后：停 0.3 秒 → 翻暗牌（DEALER_START_MS）→ 再停 0.3 秒，主播才能操作
const REVEAL=300+DEALER_START_MS+300;

test('设置和口令：要、停、不要了；A 能算 1 也能算 11',()=>{
  const c=normalizeConfig();
  assert.deepEqual([c.keyword,c.hit_keyword,c.stand_keyword],['参与','要','停']);
  for(const input of [{hit_keyword:'停'},{hit_keyword:'停牌',stand_keyword:'停'},{keyword:'要参与'},{keyword:''},{effects_volume:101},null])assert.throws(()=>normalizeConfig(input));
  for(const [text,move] of [['要','hit'],['要一张！','hit'],['停','stand'],['停牌','stand'],['不要了','stand'],['不 要','stand'],['哈哈',null]])assert.equal(moveOf(text,c),move,text);
  assert.deepEqual(handValue(['AS','KH']),{total:21,soft:true});assert.equal(isBlackjack(['AS','KH']),true);
  assert.deepEqual(handValue(['AS','AH','9C']),{total:21,soft:true});assert.equal(isBlackjack(['AS','AH','9C']),false);
  assert.deepEqual(handValue(['KS','QH','5C']),{total:25,soft:false});
  assert.deepEqual(handValue(['AS','6H','10C']),{total:17,soft:false});
});

test('一局：入座、发牌（暗牌不给画面），轮到的人要牌到 21 自动停；大家都停了轮到庄家（主播）自己决定，停牌就比大小',async t=>{
  // 发牌顺序：1 号、2 号、庄家、1 号、2 号、庄家暗牌；之后 1 号要到一张 5
  const {game,advance}=await fixture(t,{decks:[['10S','9H','7C','6D','5S','10H','5C']]});
  await chat(game,'1','我要参与');assert.equal(game.state.players.length,0,'报名口令要整句一样');
  await anchor(game,'参与');assert.equal(game.state.players.length,0,'主播是庄家，不入座');
  await chat(game,'1','参与');await chat(game,'2','参与');
  await game.action({action:'start'});
  let s=game.snapshot();
  assert.equal(s.phase,'running');assert.deepEqual(s.round.order,['uid:1','uid:2']);
  assert.deepEqual(hand(s,'1').cards.map(c=>c.code),['10S','6D']);assert.equal(hand(s,'1').total,16);
  assert.deepEqual(s.round.dealer.cards.map(c=>c.code),['7C',null],'暗牌不提前给画面');assert.equal(s.round.dealer.total,7);
  assert.equal('shoe' in s.round,false,'牌堆不给画面');
  assert.equal(s.round.turn_id,'uid:1');
  await chat(game,'2','要');assert.equal(byUid(game,'2').message.kind,'turn','没轮到不算');
  await chat(game,'1','要');assert.equal(byUid(game,'1').message.kind,'wait','牌还在发');
  await anchor(game,'要');assert.equal(game.snapshot().round.hands['uid:1'].cards.length,2,'还没到庄家回合，主播发要不算');
  advance(DEAL2);
  await chat(game,'1','要一张');s=game.snapshot();
  assert.equal(hand(s,'1').total,21);assert.equal(hand(s,'1').state,'stand','21 点自动停');assert.equal(s.round.turn_id,'uid:2');
  advance(HIT_GAP_MS);
  await chat(game,'2','停');s=game.snapshot();
  assert.equal(s.phase,'running','轮到庄家，等主播决定');assert.equal(s.round.turn_id,DEALER);
  assert.deepEqual(s.round.dealer.cards.map(c=>c.code),['7C','10H'],'翻开暗牌');assert.equal(s.round.dealer.total,17);
  await assert.rejects(game.action({action:'stand'}),/暗牌还在翻/);
  advance(REVEAL);
  await game.action({action:'stand'});s=game.snapshot();
  assert.equal(s.phase,'finished');assert.deepEqual(s.round.results,{'uid:1':'win','uid:2':'lose'});
  assert.equal(s.round.log[0].dealer,true);assert.equal(s.round.log[0].move,'stand');
  assert.deepEqual(s.leaderboard.map(x=>[x.id,x.wins,x.played]),[['uid:1',1,1]]);
  await assert.rejects(game.action({action:'restart'}),/亮牌/);
  advance(SETTLE_MS);
  await game.action({action:'restart'});assert.equal(game.snapshot().round.number,2,'亮完结果才能开下一局');
});

test('主播（庄家）发弹幕「要」「停」：要到爆牌自动结束，停着的人都赢；观众都爆了就不用主播操作',async t=>{
  // 1 号 10+6 再要 K 爆；2 号 10+9 停；庄家 5+6，主播发「要」拿 4、再「要」拿 K → 25 爆
  const {game,advance}=await fixture(t,{decks:[['10S','10H','5C','6D','9S','6H','KC','4D','KD'],['10S','10H','5C','6D','9S','6H','KC','QC']]});
  await chat(game,'1','参与');await chat(game,'2','参与');await game.action({action:'start'});advance(DEAL2);
  await chat(game,'1','要');let s=game.snapshot();
  assert.equal(hand(s,'1').state,'bust');assert.equal(hand(s,'1').total,26);assert.equal(s.round.turn_id,'uid:2');
  advance(HIT_GAP_MS);await chat(game,'2','停');advance(REVEAL);
  await chat(game,'1','要');assert.equal(game.snapshot().round.dealer.cards.length,2,'观众发要不算庄家的');
  await anchor(game,'要');s=game.snapshot();
  assert.equal(s.round.dealer.total,15);assert.equal(s.round.turn_id,DEALER,'15 点还能接着要');
  await anchor(game,'再要一张');assert.equal(game.snapshot().round.dealer.cards.length,3,'牌还在发，这一下不算');
  advance(HIT_GAP_MS);await anchor(game,'要');s=game.snapshot();
  assert.equal(s.phase,'finished');assert.equal(s.round.dealer.bust,true);assert.equal(s.round.dealer.total,25);
  assert.deepEqual(s.round.results,{'uid:1':'lose','uid:2':'win'},'爆了牌的照样输，停着的赢');
  assert.equal(game.state.stats['uid:1'].busts,1);
  // 第二局：两人都爆了，庄家只翻暗牌、不用主播操作
  advance(10000);await game.action({action:'restart'});advance(DEAL2);
  await chat(game,'1','要');advance(HIT_GAP_MS);await chat(game,'2','要');
  s=game.snapshot();
  assert.equal(s.phase,'finished');assert.equal(s.round.dealer.cards.length,2);assert.deepEqual(Object.values(s.round.results),['lose','lose']);
});

test('两张牌 21 点是黑杰克，不用再要；庄家两张就是 21 点直接比，其他人输',async t=>{
  const {game,advance}=await fixture(t,{decks:[['AS','10H','9C','KD','8S','8H'],['AS','10H','AC','KD','7S','KH']]});
  await chat(game,'1','参与');await chat(game,'2','参与');await game.action({action:'start'});
  let s=game.snapshot();
  assert.equal(hand(s,'1').state,'blackjack');assert.equal(s.round.turn_id,'uid:2','黑杰克直接跳过');
  advance(DEAL2);await game.action({action:'stand'});advance(REVEAL);await game.action({action:'stand'});s=game.snapshot();
  assert.deepEqual(s.round.results,{'uid:1':'blackjack','uid:2':'win'},'庄家 9+8=17，2 号 10+8=18');
  assert.equal(game.state.stats['uid:1'].blackjacks,1);
  advance(10000);await game.action({action:'restart'});
  advance(DEAL2);await game.action({action:'stand'});s=game.snapshot();
  assert.equal(s.phase,'finished','庄家黑杰克不用主播操作');assert.equal(s.round.dealer.blackjack,true);assert.deepEqual(s.round.results,{'uid:1':'push','uid:2':'lose'});
});

test('主播替挂机的人要牌停牌；这局开打后入座的下一局上；庄家回合踢人',async t=>{
  // 座位不打乱（洗牌用 2、1）：1 号、2 号、3 号
  const {game,advance}=await fixture(t,{random:sequence([2,1]),decks:[['10S','9H','7C','6D','5S','10H','2C','3C']]});
  for(const uid of ['1','2','3'])await chat(game,uid,'参与');
  await game.action({action:'start'});
  await assert.rejects(game.action({action:'hit'}),/还在发/);
  advance(9*DEAL_STEP_MS);
  await game.action({action:'hit'});let s=game.snapshot();
  assert.equal(s.round.log[0].host,true,'替观众要牌');assert.equal(s.round.log[0].id,'uid:1');
  await chat(game,'4','参与');assert.equal(byUid(game,'4').status,'waiting');
  await chat(game,'4','要');assert.equal(byUid(game,'4').message.kind,'waiting');
  await game.action({action:'kick',id:'uid:1'});s=game.snapshot();
  assert.equal(s.round.turn_id,'uid:2');assert.equal(s.round.order.includes('uid:1'),false);
  advance(HIT_GAP_MS);
  await chat(game,'2','停');advance(HIT_GAP_MS);await game.action({action:'stand'});
  s=game.snapshot();assert.equal(s.round.turn_id,DEALER);
  await game.action({action:'kick',id:'uid:2'});s=game.snapshot();assert.equal(s.round.turn_id,DEALER,'还有 3 号停着');
  await game.action({action:'kick',id:'uid:3'});s=game.snapshot();
  assert.equal(s.phase,'enrolling','人都踢光了回到入座');
});

test('存档：进行中的局重开软件后变成暂停，牌堆和暗牌照样不给画面',async t=>{
  const {game,dir}=await fixture(t,{decks:[['10S','9H','7C','6D','5S','10H']]});
  await chat(game,'1','参与');await chat(game,'2','参与');await game.action({action:'start'});
  await game.close();
  const again=await new BlackjackGame(dir,{now:()=>200000}).init();
  const s=again.snapshot();
  assert.equal(s.phase,'paused');assert.equal(s.round.dealer.cards[1].code,null);assert.equal('shoe' in s.round,false);
  await assert.rejects(again.action({action:'hit'}),/暂停/);
  await again.action({action:'resume'});await again.action({action:'hit'});
  assert.equal(again.snapshot().round.hands['uid:1'].cards.length,3);
  await again.close();
});

test('庄家位置用主播的昵称和头像：连直播间时给；主播自己发弹幕带着头像也会更新；拿不到就留着上一次的',async t=>{
  const {game,dir}=await fixture(t);
  assert.deepEqual(game.snapshot().dealer_profile,{name:'',face:''});
  await game.setDealer({uid:'99',name:'萝卜主播',face:'https://i0.hdslb.com/bfs/face/a.jpg'});
  assert.deepEqual(game.snapshot().dealer_profile,{name:'萝卜主播',face:'https://i0.hdslb.com/bfs/face/a.jpg'});
  await game.setDealer(null);assert.equal(game.snapshot().dealer_profile.name,'萝卜主播','断开直播间也留着');
  await game.receiveChat({uid:'99',text:'大家好',user:'萝卜主播',anchor:true,face:'https://i0.hdslb.com/bfs/face/b.jpg'});
  assert.equal(game.snapshot().dealer_profile.face,'https://i0.hdslb.com/bfs/face/b.jpg','主播发弹幕时换成最新头像');
  await game.close();
  const again=await new BlackjackGame(dir).init();
  assert.equal(again.snapshot().dealer_profile.face,'https://i0.hdslb.com/bfs/face/b.jpg','存档里记着');
  await again.close();
});
