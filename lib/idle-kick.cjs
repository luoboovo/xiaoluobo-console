const {EventEmitter}=require('node:events');
const path=require('node:path');
const {readJson,atomicJson}=require('./storage.cjs');

// 挂机踢人（每个有报名名单的小游戏各自一个勾选项，默认不勾）：
// 报名的观众多久没发弹幕、没送礼、没点赞就算「挂机」，分两档——
//   第一档（默认 3 分钟）：查一下还在不在直播间，不在就踢，还在就留着；查不到（抖音、网络出错）也留着
//   第二档（默认 5 分钟）：在不在直播间都踢
// 踢出走各游戏自己的「踢出」，轮到他时会自动跳到下一位，不打断游戏；挂机踢掉的人回来还能重新报名。
// 只在直播间连着、游戏没暂停的时候计时；主播自己、测试玩家不会被踢。
const GAMES={number_bomb:'数字炸弹',draw_guess:'你画我猜',roulette:'西部轮盘',dice:'摇骰子',blackjack:'21点'};
const DEFAULTS={on:false,first:3,second:5};
const MAX_MINUTES=60,MAX_RECENT=20;
// 连续两次计时之间最多算这么久（电脑睡眠醒来不会一下把所有人算成挂机）
const MAX_STEP_MS=60000;
// 在线名单查一次管 30 秒（B站一次最多翻 5 页，不用每 15 秒都查）
const PRESENCE_TTL_MS=30000;

function normalizeRule(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('挂机踢人设置无效');
  const {on=DEFAULTS.on,first=DEFAULTS.first,second=DEFAULTS.second}=input;
  if(typeof on!=='boolean')throw new Error('挂机踢人开关无效');
  if(!Number.isInteger(first)||first<1||first>MAX_MINUTES-1)throw new Error(`第一档需要 1～${MAX_MINUTES-1} 分钟`);
  if(!Number.isInteger(second)||second<2||second>MAX_MINUTES)throw new Error(`第二档需要 2～${MAX_MINUTES} 分钟`);
  if(second<=first)throw new Error('第二档的分钟数要比第一档长');
  return {on,first,second};
}
// 一条直播间消息能对上哪些玩家编号（各游戏都是 uid:xxx，没有 uid 时用 name:昵称）
function activityKeys(event){
  const keys=[],uid=String(event?.uid??'').trim(),name=String(event?.user??'').trim();
  if(uid&&uid!=='0')keys.push('uid:'+uid);
  if(name)keys.push('name:'+name);
  return keys;
}
const minutes=ms=>Math.round(ms/60000);

class IdleKick extends EventEmitter{
  constructor(dir,{now=Date.now}={}){
    super();this.file=path.join(dir,'idle-kick.json');this.now=now;
    // 每个游戏里每位玩家已经挂机多久：Map(game → Map(玩家编号 → 毫秒))
    this.idle=new Map(Object.keys(GAMES).map(id=>[id,new Map()]));
    this.lastTick=null;this.recent=[];this.online=null;
  }
  async init(){
    const saved=await readJson(this.file,null);
    this.rules={};
    for(const id of Object.keys(GAMES)){
      try{this.rules[id]=normalizeRule(saved?.games?.[id]||{});}catch{this.rules[id]={...DEFAULTS};}
    }
    return this;
  }
  snapshot(){
    return {games:Object.fromEntries(Object.entries(GAMES).map(([id,name])=>[id,{name,...this.rules[id]}])),recent:this.recent.slice()};
  }
  publish(){this.emit('state',this.snapshot());}
  async configure(input={}){
    const game=input.game;
    if(!Object.hasOwn(GAMES,game))throw new Error('没有这个游戏');
    const rule=normalizeRule({...this.rules[game],...Object.fromEntries(['on','first','second'].filter(k=>input[k]!==undefined).map(k=>[k,input[k]]))});
    const next={...this.rules,[game]:rule};
    await atomicJson(this.file,{version:1,games:next});
    // 刚勾上时大家从零开始算，不会一勾上就把之前没说话的人全踢了
    if(rule.on&&!this.rules[game].on)this.idle.get(game).clear();
    this.rules=next;this.publish();
    return this.snapshot();
  }
  // 弹幕、礼物、点赞：这位观众在所有游戏里的挂机时间清零
  touch(event){
    if(!['chat','gift','like'].includes(event?.type))return;
    const keys=activityKeys(event);
    for(const list of this.idle.values())for(const key of keys)if(list.has(key))list.set(key,0);
  }
  // 手机上画画的玩家（你画我猜）等：游戏自己知道他在线，就当他有互动
  keepAlive(game,id){this.idle.get(game)?.set(id,0);}
  // 每隔一会儿调用一次。games: {游戏: {players:[{id,name}], running:是否计时}}
  // presence(): 直播间在线观众 {uids:Set,names:Set,complete} 或 null（查不到）
  // kick(游戏, 玩家编号): 踢出（失败就跳过，下次再试）
  async tick({games,presence,kick}){
    const now=this.now(),step=this.lastTick===null?0:Math.max(0,Math.min(now-this.lastTick,MAX_STEP_MS));
    this.lastTick=now;
    const first=[],second=[];
    for(const [game,list] of this.idle){
      const rule=this.rules[game],info=games[game];
      if(!rule.on||!info){list.clear();continue;}
      const players=info.players||[],ids=new Set(players.map(p=>p.id));
      for(const id of list.keys())if(!ids.has(id))list.delete(id);
      if(!info.running)continue;
      for(const p of players){
        const idle=(list.get(p.id)??-step)+step;list.set(p.id,idle);
        if(idle>=rule.second*60000)second.push({game,player:p,idle});
        else if(idle>=rule.first*60000)first.push({game,player:p,idle});
      }
    }
    const kicked=[];
    const remove=async(entry,reason)=>{
      try{await kick(entry.game,entry.player.id);}catch{return;}
      this.idle.get(entry.game).delete(entry.player.id);
      const item={game:entry.game,game_name:GAMES[entry.game],name:entry.player.name,reason,time:this.now()};
      this.recent.unshift(item);this.recent.length=Math.min(this.recent.length,MAX_RECENT);kicked.push(item);
    };
    for(const entry of second)await remove(entry,`${this.rules[entry.game].second} 分钟没互动`);
    if(first.length){
      let online=null;
      if(this.online&&now-this.online.at<PRESENCE_TTL_MS)online=this.online.value;
      else{try{online=await presence();}catch{online=null;}this.online={at:now,value:online};}
      if(online)for(const entry of first){
        const uid=entry.player.id.startsWith('uid:')?entry.player.id.slice(4):'';
        const here=(uid&&online.uids.has(uid))||online.names.has(String(entry.player.name||'').trim());
        // 名单没查全（直播间人太多）又没找到他：算查不到，先不踢
        if(!here&&online.complete)await remove(entry,`${this.rules[entry.game].first} 分钟没互动，不在直播间`);
      }
    }
    if(kicked.length)this.publish();
    return kicked;
  }
}
// 这位玩家是不是主播自己 / 测试玩家（不踢）
function exempt(player,hostId){
  const id=String(player?.id||'');
  return !id||id==='host'||id.startsWith('host:')||id.startsWith('test:')||id===hostId||!!player.anchor||!!player.host||!!player.dealer;
}
module.exports={IdleKick,GAMES,normalizeRule,activityKeys,exempt,minutes};
