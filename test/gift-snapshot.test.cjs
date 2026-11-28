const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {GiftSnapshot,normalizeConfig,safeName}=require('../lib/gift-snapshot.cjs');

async function fixture(t,{platform='bilibili',capture=async()=>Buffer.from('png'),gifts=[]}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-snap-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let now=new Date(2026,10,28,14,5,9).getTime();
  const shots=[];
  const snap=await new GiftSnapshot(dir,{capture:async(options)=>{shots.push(options);return capture();},viewer:()=>({status:'ready',error:''}),platform:()=>platform,gifts:()=>gifts,now:()=>now,timer:(fn)=>setImmediate(fn)}).init();
  await snap.configure({enabled:true,min_yuan:100,delay_ms:0,shots:1});
  return {dir,snap,shots,advance:ms=>now+=ms};
}
const gift=(extra)=>({type:'gift',user:'阿强',uid:1,giftId:7,giftName:'小花花',count:1,...extra});

test('设置校验',()=>{
  assert.equal(normalizeConfig({}).enabled,false);
  for(const input of [{shots:0},{shots:6},{quality:'4k'},{min_yuan:0},{min_yuan:'1'},{delay_ms:20000},{delay_ms:1.5},{folder:'相对路径'},{enabled:'yes'},null,[]])assert.throws(()=>normalizeConfig(input));
  assert.deepEqual(Object.keys(normalizeConfig({source:{kind:'screen'}})).sort(),['delay_ms','enabled','folder','min_yuan','quality','shots']);
  assert.equal(normalizeConfig({}).shots,3);assert.equal(normalizeConfig({}).quality,'medium');
  assert.equal(safeName('a/b:c*?"<>|\u0001d'),'a_b_c_d');assert.equal(safeName('...'),'观众');
});

test('B站满额截图：金瓜子换元，按日期存文件，名字带观众礼物和金额',async t=>{
  const {snap,shots}=await fixture(t);
  assert.equal(await snap.receive(gift({giftPrice:50000,count:1})),null);// 50 元不够
  const record=await snap.receive(gift({giftPrice:52000,count:2,transactionId:'t1'}));
  assert.equal(record.yuan,104);assert.equal(shots.length,1);
  assert.equal(path.basename(path.dirname(record.file)),'2026-11-28');
  assert.equal(path.basename(record.file),'140509_阿强_小花花x2_104元.jpg');
  assert.equal(await fs.readFile(record.file,'utf8'),'png');
  // 同一笔重复推送不重复截
  assert.equal(await snap.receive(gift({giftPrice:52000,count:2,transactionId:'t1'})),null);
  // 同一秒再截一张不覆盖
  const again=await snap.receive(gift({giftPrice:52000,count:2,transactionId:'t2'}));
  assert.match(path.basename(again.file),/_2\.jpg$/);
  assert.equal(snap.records.length,2);
});

test('抖音抖币、醒目留言、上舰、免费礼物和礼物库价格',async t=>{
  const {snap}=await fixture(t,{platform:'douyin',gifts:[{id:9,price:1000}]});
  assert.equal(snap.valueOf(gift({giftPrice:1000,count:1})),100);
  assert.equal(snap.valueOf(gift({giftId:9,count:2})),200);
  assert.equal(snap.valueOf(gift({giftPrice:9999,giftFree:true})),0);
  assert.equal(snap.valueOf({type:'chat',superChat:true,price:30}),30);
  assert.equal(snap.valueOf({type:'chat',text:'100'}),0);
  const bili=(await fixture(t)).snap;
  assert.equal(bili.valueOf(gift({guardName:'舰长',guardPrice:198000,count:3})),594);
  assert.equal(bili.valueOf(gift({blindGiftName:'心动盲盒',blindGiftPrice:150000,giftPrice:10000,count:1})),150);
});

test('关着不截；连着来的大礼并成一张；截图失败记下原因',async t=>{
  let fail=false;
  const {snap,shots}=await fixture(t,{capture:async()=>{if(fail)throw new Error('找不到窗口「直播伴侣」');return Buffer.from('x');}});
  await snap.configure({enabled:false});
  assert.equal(snap.receive(gift({giftPrice:999000})),null);
  await snap.configure({enabled:true,delay_ms:5});
  const first=snap.receive(gift({giftPrice:100000,transactionId:'a'})),second=snap.receive(gift({user:'夜猫子',giftPrice:300000,transactionId:'b'}));
  assert.equal(first,second);
  const record=await first;
  assert.equal(shots.length,1);assert.equal(record.yuan,400);assert.equal(record.more,1);assert.match(path.basename(record.file),/_等2份\.jpg$/);
  fail=true;
  const failed=await snap.receive(gift({giftPrice:100000,transactionId:'c'}));
  assert.equal(failed.file,undefined);assert.match(failed.error,/直播伴侣/);assert.equal(snap.records[0].error,failed.error);
  await assert.rejects(snap.test(),/直播伴侣/);
});

test('没有桌面截图能力时提示用桌面版，设置和记录会存档',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'luobo-snap-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const snap=await new GiftSnapshot(dir,{timer:fn=>setImmediate(fn)}).init();
  assert.equal(snap.snapshot().available,false);
  await snap.configure({enabled:true,min_yuan:1,delay_ms:0,shots:1,folder:path.join(dir,'截图')});
  const record=await snap.receive(gift({giftPrice:1000}));
  assert.match(record.error,/桌面版/);
  const restored=await new GiftSnapshot(dir).init();
  assert.equal(restored.config.min_yuan,1);assert.equal(restored.folder(),path.join(dir,'截图'));assert.equal(restored.records.length,1);
});

test('抖音直播间暂时不截图，状态里带上后台直播画面情况',async t=>{
  const {snap,shots}=await fixture(t,{platform:'douyin'});
  assert.equal(snap.receive(gift({giftPrice:99999})),null);assert.equal(shots.length,0);
  await assert.rejects(snap.test(),/抖音直播间暂时不支持/);
  assert.equal(snap.snapshot().platform,'douyin');assert.deepEqual(snap.snapshot().viewer,{status:'ready',error:''});
});

test('连拍几张：按画质截，没截到的跳过，全没截到才算失败；试截只截一张',async t=>{
  let calls=0;
  const {snap,shots}=await fixture(t,{capture:async()=>{calls++;if(calls===2)throw new Error('直播画面还没加载出来');return Buffer.from([0x89,1,2]);}});
  await snap.configure({shots:3,quality:'low'});
  const record=await snap.receive(gift({giftPrice:200000,transactionId:'burst'}));
  assert.equal(shots.length,3);assert.deepEqual(shots[0],{quality:'low'});
  assert.equal(record.files.length,2);assert.equal(record.missed,1);assert.equal(record.file,record.files[0]);
  assert.deepEqual(record.files.map(f=>path.basename(f)),['140509_阿强_小花花x1_200元_1.png','140509_阿强_小花花x1_200元_3.png']);
  calls=5;
  const test=await snap.test();assert.equal(test.files.length,1);assert.equal(shots.length,4);
  const none=(await fixture(t,{capture:async()=>{throw new Error('直播画面还没加载出来');}})).snap;
  await none.configure({shots:2});
  const failed=await none.receive(gift({giftPrice:200000,transactionId:'x'}));
  assert.equal(failed.file,undefined);assert.match(failed.error,/没加载出来/);
});
