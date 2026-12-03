const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {IdleKick,normalizeRule,activityKeys,exempt}=require('../lib/idle-kick.cjs');
const {NumberBomb}=require('../lib/number-bomb.cjs');

const MIN=60000;
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-idle-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=1000000;
  const idle=await new IdleKick(dir,{now:()=>now}).init();
  return {dir,idle,advance:ms=>{now+=ms;}};
}
const players=(...names)=>names.map((name,i)=>({id:'uid:'+(i+1),name}));
// 按 15 秒一步走 total 毫秒，每步都 tick 一次
async function run(ctx,total,options){
  const kicked=[];
  await ctx.idle.tick(options());
  for(let t=0;t<total;t+=15000){ctx.advance(15000);kicked.push(...await ctx.idle.tick(options()));}
  return kicked;
}

test('设置：默认不勾，第二档要比第一档长，存下来重开还在',async t=>{
  const ctx=await fixture(t);
  assert.deepEqual(ctx.idle.snapshot().games.dice,{name:'摇骰子',on:false,first:3,second:5});
  assert.equal(Object.keys(ctx.idle.snapshot().games).length,5);
  for(const input of [{first:0},{first:5,second:5},{first:6,second:5},{second:61},{first:1.5},{on:'yes'},null])assert.throws(()=>normalizeRule(input));
  await assert.rejects(ctx.idle.configure({game:'mower',on:true}),/没有这个游戏/);
  await ctx.idle.configure({game:'dice',on:true,first:2,second:4});
  const again=await new IdleKick(ctx.dir).init();
  assert.deepEqual(again.snapshot().games.dice,{name:'摇骰子',on:true,first:2,second:4});
  assert.equal(again.snapshot().games.roulette.on,false);
});

test('没勾选时谁也不踢；勾上后第二档在不在直播间都踢，有互动就重新算',async t=>{
  const ctx=await fixture(t),list=players('小红','小蓝'),kicks=[];
  const options=()=>({games:{dice:{players:list,running:true}},presence:async()=>({uids:new Set(['1','2']),names:new Set(),complete:true}),kick:async(game,id)=>{kicks.push([game,id]);const i=list.findIndex(p=>p.id===id);list.splice(i,1);}});
  assert.deepEqual(await run(ctx,10*MIN,options),[]);
  await ctx.idle.configure({game:'dice',on:true});
  // 小红每 2 分钟发一条弹幕，小蓝一直不说话（但在直播间）
  await ctx.idle.tick(options());
  for(let i=0;i<20;i++){
    ctx.advance(15000);
    if(i%8===0)ctx.idle.touch({type:'chat',uid:1,user:'小红',text:'666'});
    await ctx.idle.tick(options());
  }
  assert.deepEqual(kicks,[['dice','uid:2']]);
  assert.match(ctx.idle.snapshot().recent[0].reason,/5 分钟没互动/);
  assert.equal(ctx.idle.snapshot().recent[0].name,'小蓝');
  // 礼物和点赞也算互动；入场、关注不算
  assert.deepEqual(activityKeys({uid:'0',user:' 阿白 '}),['name:阿白']);
});

test('第一档：不在直播间就踢，还在就留到第二档；名单查不到或没查全都先不踢',async t=>{
  const ctx=await fixture(t);
  await ctx.idle.configure({game:'roulette',on:true,first:3,second:5});
  const list=players('在场','离开','查不到'),kicks=[];
  let online={uids:new Set(['1']),names:new Set(['查不到']),complete:true};
  const options=()=>({games:{roulette:{players:list,running:true}},presence:async()=>online,kick:async(game,id)=>{kicks.push(id);list.splice(list.findIndex(p=>p.id===id),1);}});
  const first=await run(ctx,3*MIN,options);
  assert.deepEqual(first.map(k=>k.name),['离开']);
  assert.match(first[0].reason,/3 分钟没互动，不在直播间/);
  // 第 4 分钟：在线名单没查全（人太多），「查不到」也先不踢
  online={uids:new Set(),names:new Set(),complete:false};
  assert.deepEqual(await run(ctx,MIN,options),[]);
  // 第 5 分钟：第二档，剩下的都踢
  const second=await run(ctx,MIN,options);
  assert.deepEqual(second.map(k=>k.name).sort(),['在场','查不到']);
});

test('暂停或没连直播间不计时；新报名的人从零算；踢出失败下次再试',async t=>{
  const ctx=await fixture(t);
  await ctx.idle.configure({game:'blackjack',on:true,first:3,second:5});
  const list=players('甲');let running=false,fail=true;
  const options=()=>({games:{blackjack:{players:list,running}},presence:async()=>null,kick:async()=>{if(fail)throw new Error('踢不动');list.length=0;}});
  assert.deepEqual(await run(ctx,20*MIN,options),[]);
  running=true;
  assert.deepEqual(await run(ctx,4*MIN,options),[],'第一档查不到在线名单，不踢');
  assert.deepEqual(await run(ctx,MIN,options),[],'踢出失败就跳过');
  fail=false;
  ctx.advance(15000);
  assert.equal((await ctx.idle.tick(options())).length,1);
  // 电脑睡了 1 小时醒来：最多只算 1 分钟
  list.push({id:'uid:9',name:'乙'});await ctx.idle.tick(options());
  ctx.advance(60*MIN);assert.deepEqual(await ctx.idle.tick(options()),[]);
});

test('主播、测试玩家不踢；数字炸弹挂机踢掉的人可以重新报名，候补也能踢',async t=>{
  assert.ok(exempt({id:'host',name:'主播'}));
  assert.ok(exempt({id:'host:self',name:'主播'}));
  assert.ok(exempt({id:'test:1',name:'测试玩家1'}));
  assert.ok(exempt({id:'uid:5',name:'主播'},'uid:5'));
  assert.ok(!exempt({id:'uid:6',name:'观众'},'uid:5'));
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-idle-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const game=await new NumberBomb(dir,{random:()=>41}).init();
  for(const [uid,user] of [[1,'甲'],[2,'乙']])await game.receiveChat({uid,user,text:'参与数字炸弹'});
  await game.action({action:'start'});
  await game.receiveChat({uid:3,user:'丙',text:'参与数字炸弹'});
  assert.equal(game.snapshot().waiting.length,1);
  await game.action({action:'kick',id:'uid:3',idle:true});
  await game.action({action:'kick',id:'uid:2',idle:true});
  assert.deepEqual(game.snapshot().players.map(p=>p.id),['uid:1']);
  assert.equal(game.snapshot().phase,'running','踢人不打断游戏');
  await game.receiveChat({uid:2,user:'乙',text:'参与数字炸弹'});
  assert.equal(game.snapshot().waiting.length,1,'挂机踢掉的人回来还能报名（候补）');
  // 主播手动踢的人还是不能再报名
  await game.action({action:'kick',id:'uid:2'});
  await game.receiveChat({uid:2,user:'乙',text:'参与数字炸弹'});
  assert.equal(game.snapshot().waiting.length,0);
});
