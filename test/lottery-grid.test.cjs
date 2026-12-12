const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {GridGame,normalizeConfig,againCount,DEFAULT_CELLS,MAX_QUEUE}=require('../lib/lottery-grid.cjs');
const {startServer}=require('../server.cjs');

const RULE={gift_id:11,gift_name:'比心',need:1,rolls:1};
async function fixture(t,{dice=[0,0],config={}}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-grid-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=100000,i=0;const options={random:()=>dice[i++%dice.length],now:()=>now};
  const game=await new GridGame(dir,options).init();
  await game.action({action:'configure',config:{gift_rules:[RULE],...config}});
  return {dir,game,options,advance:ms=>now+=ms};
}
const gift=(extra={})=>({type:'gift',giftId:11,giftName:'比心',count:1,uid:'1',user:'小鱼',...extra});

test('第一颗骰子定行、第二颗定列，骰子停下才记结果，看完自动轮到下一位',async t=>{
  const {game,advance}=await fixture(t,{dice:[1,3,5,0]});
  await game.receiveBatch([gift()]);assert.equal(game.state.round,null,'没点开始时不接礼物');
  await game.action({action:'open',open:true});
  await game.receiveBatch([gift(),gift({uid:'2',user:'栗子'})]);
  const r=game.state.round;
  assert.deepEqual([r.user,r.row,r.col,r.status],['小鱼',2,4,'rolling']);assert.equal(r.cell,DEFAULT_CELLS[1*6+3]);
  assert.equal(game.state.history.length,0);assert.equal(game.due(),false);
  advance(6000);assert.equal(game.due(),true);await game.tick();
  assert.equal(game.state.round.status,'reveal');assert.equal(game.state.history[0].user,'小鱼');
  advance(7999);await game.tick();assert.equal(game.state.round.user,'小鱼');
  advance(1);await game.tick();assert.deepEqual([game.state.round.user,game.state.round.row,game.state.round.col],['栗子',6,1]);
  advance(6000);await game.tick();advance(8000);await game.tick();assert.equal(game.state.round.status,'done');assert.equal(game.due(),false);
});
test('只认设定的礼物：编号、别名、盲盒都算，别的礼物不触发',async t=>{
  const {game}=await fixture(t);await game.action({action:'open',open:true});
  await game.receiveBatch([gift({giftId:12,giftName:'比心'})]);assert.equal(game.state.round,null);
  await game.receiveBatch([gift({giftId:99,giftAliases:[99,11]})]);assert.equal(game.state.round.user,'小鱼');
  await game.receiveBatch([gift({giftId:50,blindGiftId:11,blindGiftName:'比心',uid:'3',user:'盲盒'})]);assert.equal(game.state.waiting[0].user,'盲盒');
});
test('几个礼物掷几次：连送累计，没凑够的下次接着算，各人分开算',async t=>{
  const {game}=await fixture(t,{config:{gift_rules:[{...RULE,need:3,rolls:2}]}});await game.action({action:'open',open:true});
  await game.receiveBatch([gift({count:2}),gift({count:2,uid:'2',user:'栗子'})]);assert.equal(game.state.round,null);
  await game.receiveBatch([gift({count:5})]);
  assert.equal(game.state.round.user,'小鱼');assert.equal(game.state.waiting[0].left,3,'7 个凑成 2 组共 4 次，掷掉 1 次');
  assert.deepEqual(Object.values(game.state.progress),[2,1]);assert.equal(game.snapshot().progress,undefined);
});
test('抽到「再掷两次」排到最前面，关掉后不加',async t=>{
  for(const [cell,count] of [['再掷两次',2],['再刮一次',1],['再来\n3次',3],['再转十次',10],['唱好汉歌',0],['再见',0],['再来99次',10]])assert.equal(againCount(cell),count,cell);
  const {game,advance}=await fixture(t,{dice:[0,5,2,2]});await game.action({action:'open',open:true});
  await game.receiveBatch([gift(),gift({uid:'2',user:'栗子'})]);advance(6000);await game.tick();
  assert.deepEqual(game.state.waiting.map(w=>[w.user,w.source,w.left]),[['小鱼','again',2],['栗子','gift',1]]);
  await game.action({action:'open',open:false});advance(8000);await game.tick();assert.equal(game.state.round.user,'小鱼','停止接礼物后，再掷的机会照样掷完');
  const off=await fixture(t,{dice:[0,5],config:{auto_again:false}});await off.game.action({action:'roll'});off.advance(6000);await off.game.tick();assert.equal(off.game.state.waiting.length,0);
});
test('手动下一位：不自动往下走，骰子在转时不能跳；停止接礼物时排队的留着',async t=>{
  const {game,advance}=await fixture(t,{dice:[2,2],config:{auto_next:false}});await game.action({action:'open',open:true});
  await game.receiveBatch([gift({count:3})]);await assert.rejects(game.action({action:'next'}),/还在转/);
  advance(6000);await game.tick();advance(999999);await game.tick();assert.equal(game.state.round.status,'reveal');
  await game.action({action:'open',open:false});await game.action({action:'next'});assert.equal(game.state.round.status,'rolling');assert.equal(game.state.waiting[0].left,1);
  advance(6000);await game.tick();await game.action({action:'configure',config:{auto_next:true}});assert.ok(game.state.round.ends_at);
  advance(8000);await game.tick();assert.equal(game.state.round.status,'done');assert.equal(game.state.waiting.length,1);
  await game.action({action:'clear_queue'});await assert.rejects(game.action({action:'next'}),/没有人排队/);
});
test('重启后先停着：正在掷的记下结果，排队的人不丢',async t=>{
  const {dir,game,options}=await fixture(t,{dice:[2,2]});await game.action({action:'open',open:true});
  await game.receiveBatch([gift({count:2})]);await game.close();
  const again=await new GridGame(dir,options).init();
  assert.equal(again.state.open,false);assert.equal(again.state.round.status,'done');assert.equal(again.state.history.length,1);assert.equal(again.state.waiting[0].left,1);
  await again.action({action:'open',open:true});assert.equal(again.state.round.status,'rolling');
});
test('排队有上限，同一个人合并成一条；设置写错不保存',async t=>{
  const {game}=await fixture(t);await game.action({action:'open',open:true});
  const errors=[];game.on('error-message',m=>errors.push(m));
  await game.receiveBatch(Array.from({length:MAX_QUEUE+3},(_,i)=>gift({uid:String(i+1),user:'观众'+i})));
  assert.equal(game.state.waiting.length,MAX_QUEUE-1);assert.equal(errors.length,1);assert.match(errors[0],/3份/);
  await game.receiveBatch([gift({uid:'5',user:'观众4',count:4})]);assert.equal(game.state.waiting.find(w=>w.uid==='5').left,5);
  const before=JSON.stringify(game.state.config);
  for(const config of [{cells:DEFAULT_CELLS.slice(1)},{cells:['',...DEFAULT_CELLS.slice(1)]},{cells:['字'.repeat(31),...DEFAULT_CELLS.slice(1)]},{gift_rules:[RULE,RULE]},{roll_seconds:1},{background:'x'}])await assert.rejects(game.action({action:'configure',config}));
  assert.equal(JSON.stringify(game.state.config),before);assert.equal(normalizeConfig().cells.length,36);
});
test('接进控制台：总开关打开后直播间礼物触发，网页和接口都能用，别的抽奖玩法不受影响',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-grid-app-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const app=await startServer({port:0,dataDir:dir,licenseOnline:false,autoSyncGifts:false,nowPlaying:false});t.after(()=>app.close());
  const post=async(url,body)=>{const r=await fetch(app.url+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  const page=await fetch(app.url+'/lottery/?game=grid').then(r=>r.text());assert.match(page,/骰子大冒险/);
  assert.match(await fetch(app.url+'/lottery/?game=wheel').then(r=>r.text()),/lottery-canvas/);
  for(const file of ['/lottery/grid.js','/lottery/grid.css','/lottery/grid-sound.js','/lottery-grid-console.js'])assert.equal((await fetch(app.url+file)).status,200,file);
  const state=await fetch(app.url+'/api/lottery/state?game=grid').then(r=>r.json());assert.equal(state.config.gift_rules.length,1,'有默认触发礼物');
  const rule=state.config.gift_rules[0],send=async()=>{app.services.addGift({giftId:rule.gift_id,giftName:rule.gift_name,count:1,uid:7,user:'小鱼'});await post('/api/lottery/action',{game:'grid',action:'remove',id:'x'});};
  await post('/api/lottery/action',{game:'grid',action:'open',open:true});
  await send();assert.equal(app.lottery.grid.state.round,null,'总开关关着时不接礼物');
  await post('/api/features',{id:'lottery',enabled:true});await send();assert.equal(app.lottery.grid.state.round.user,'小鱼');
  assert.equal(app.lottery.wheel.state.players.length,0);
  assert.equal((await post('/api/lottery/action',{game:'grid',action:'start'})).status>=400,true);
});
