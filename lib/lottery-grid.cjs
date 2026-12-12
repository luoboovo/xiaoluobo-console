const {EventEmitter}=require('node:events');
const {randomInt,randomUUID}=require('node:crypto');
const path=require('node:path');
const {readJson,atomicJson}=require('./storage.cjs');
const {safeFace}=require('./avatar.cjs');

// 骰子大冒险（抽奖工具的第四个玩法）：收到指定礼物就掷两颗骰子，第一颗定第几行，第二颗定第几列，开出那一格的内容。
// 点数由服务端决定，画面只负责按 started_at / reveal_at 把动画演出来，所以几个画面同时开着也一样。
const SIZE=6,CELLS=SIZE*SIZE;
const MAX_RULES=8,MAX_QUEUE=300,MAX_LEFT=9999,MAX_HISTORY=50,MAX_PROGRESS=1000;
const DEFAULT_CELLS=[
  '老板送\n全麦星辰','分手\n哭腔挽留','学指定动物\n叫60s','狂浪半首','指定向厅里\n哥哥表白','再掷两次',
  '指定打电话\n表白','老板送\n全麦星辰','指定下蹲\n青蛙叫20下','给老板\n点奶茶一杯','再掷两次','唱好汉歌',
  '电话整蛊','2个大冒险','老板送\n全麦星辰','指定唱\n小鸡哔哔','全麦一起\n动物叫60s','老板上麦\n学猫叫60s',
  '问全麦\n一个问题','唱红烧肉','免罚卡一张','老板送\n全麦星辰','给老板\n转8.8红包','发指定抖圈',
  '撒娇8连','全麦问\n老板一个问题','谢谢惠顾','指定与另一个\n主持互怼1分钟','老板送\n全麦星辰','指定歌单1首',
  '开火车1轮','全麦给老板\n洗脚1遍','老板上麦\n学拉票','主持\n自怼60s','再掷一次','老板送\n全麦星辰'
];
const DEFAULTS={title:'骰子大冒险',note:'第一颗骰子定横排，第二颗骰子定竖列',cells:DEFAULT_CELLS,gift_rules:[],roll_seconds:6,show_seconds:8,auto_next:true,auto_again:true,background:'stage',volume:80};
// 默认礼物：按平台偏好名称选，礼物库里没有就留空让主播自己选
const PREFERRED={bilibili:['这个好诶','打call','小花花'],douyin:['比心','玫瑰','小心心']};

function text(value,max,label,required=true){
  if(typeof value!=='string')throw new Error(label+'无效');
  const v=value.trim();if(required&&!v)throw new Error(label+'不能为空');
  if(Array.from(v).length>max)throw new Error(`${label}最多${max}个字`);return v;
}
function whole(value,min,max,label){if(!Number.isInteger(value)||value<min||value>max)throw new Error(`${label}需要${min}～${max}的整数`);return value;}
function bool(value,label){if(typeof value!=='boolean')throw new Error(label+'无效');return value;}
function normalizeCell(value,index){
  const label=`第${Math.floor(index/SIZE)+1}行第${index%SIZE+1}列`;
  if(typeof value!=='string')throw new Error(label+'的内容无效');
  const lines=value.replace(/\r/g,'').split('\n').map(line=>line.trim()).filter(Boolean);
  if(!lines.length)throw new Error(label+'还没写内容');
  if(lines.length>3)throw new Error(label+'最多写3行');
  if(Array.from(lines.join('')).length>30)throw new Error(label+'最多30个字');
  return lines.join('\n');
}
function normalizeRule(rule){
  if(!rule||typeof rule!=='object')throw new Error('触发礼物无效');
  return {gift_id:whole(Number(rule.gift_id||0),0,999999999,'礼物ID'),gift_name:text(rule.gift_name,100,'礼物名称'),need:whole(Number(rule.need??1),1,9999,'礼物个数'),rolls:whole(Number(rule.rolls??1),1,20,'掷的次数')};
}
function normalizeConfig(input={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('骰子大冒险设置格式无效');
  const c={...DEFAULTS,...input};
  if(!Array.isArray(c.cells)||c.cells.length!==CELLS)throw new Error(`格子需要正好${CELLS}个`);
  if(!Array.isArray(c.gift_rules)||c.gift_rules.length>MAX_RULES)throw new Error(`触发礼物最多${MAX_RULES}种`);
  const gift_rules=c.gift_rules.map(normalizeRule);
  if(new Set(gift_rules.map(r=>r.gift_id||r.gift_name)).size!==gift_rules.length)throw new Error('同一种礼物只能设置一次');
  if(!['stage','clear'].includes(c.background))throw new Error('画面背景无效');
  return {title:text(c.title,16,'标题'),note:text(c.note,40,'玩法说明',false),cells:c.cells.map(normalizeCell),gift_rules,
    roll_seconds:whole(c.roll_seconds,4,15,'掷骰子时长'),show_seconds:whole(c.show_seconds,3,120,'结果停留时间'),
    auto_next:bool(c.auto_next,'自动下一位设置'),auto_again:bool(c.auto_again,'再掷设置'),background:c.background,volume:whole(c.volume,0,100,'音量')};
}
// 「再掷两次」「再来一次」「再刮2次」这样的格子自动多掷几次
const DIGITS={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
function againCount(cell){
  const hit=cell.replace(/\s/g,'').match(/再(?:掷|刮|摇|抽|投|扔|来|玩|转)(\d{1,2}|[一二两三四五六七八九十])(?:次|把|回|下)/);
  return hit?Math.min(10,DIGITS[hit[1]]??Number(hit[1])):0;
}
const sameGift=(rule,id,aliases,name)=>rule.gift_id?rule.gift_id===Number(id)||!!aliases?.includes(rule.gift_id):!!name&&rule.gift_name===name;
// 盲盒：设的是盲盒本身时，也按送出的盲盒算
const matches=(rule,event)=>sameGift(rule,event.giftId,event.giftAliases,event.giftName)||sameGift(rule,event.blindGiftId,event.blindGiftAliases,event.blindGiftName);
const viewerName=value=>Array.from(String(value??'').trim()).slice(0,24).join('')||'神秘观众';
const viewerKey=({uid,user})=>uid&&uid!=='0'?'uid:'+uid:'name:'+user;

class GridGame extends EventEmitter{
  constructor(dir,{platform='bilibili',catalog=[],random=randomInt,now=Date.now}={}){
    super();this.mode='grid';this.file=path.join(dir,'lottery-grid.json');this.platform=platform;this.catalog=catalog;this.random=random;this.now=now;this.queue=Promise.resolve();
  }
  defaultRules(){
    for(const name of PREFERRED[this.platform]||[]){
      const gift=this.catalog.filter(g=>g.name===name).sort((a,b)=>a.price-b.price||a.id-b.id)[0];
      if(gift)return [{gift_id:gift.id,gift_name:gift.name,need:1,rolls:1}];
    }
    return [];
  }
  async init(){
    const saved=await readJson(this.file,null);
    if(saved&&(typeof saved!=='object'||!Array.isArray(saved.waiting)||!Array.isArray(saved.history)))throw new Error('骰子大冒险存档格式无效，原文件已保留');
    // 每次启动先不接礼物；没掷完的还在排队，主播点「开始」接着掷
    this.state={config:normalizeConfig(saved?.config||{gift_rules:this.defaultRules()}),open:false,waiting:saved?.waiting||[],progress:saved?.progress||{},round:saved?.round||null,history:saved?.history||[]};
    const r=this.state.round;
    if(r&&r.status!=='done')await this.serial(()=>this.commit(()=>{this.settle();r.status='done';r.ends_at=this.now();}));
    return this;
  }
  snapshot(){
    const {progress,...state}=this.state;
    return structuredClone({...state,game:this.mode,platform:this.platform,now:this.now(),size:SIZE,default_cells:DEFAULT_CELLS,again:state.config.cells.map(cell=>state.config.auto_again?againCount(cell):0)});
  }
  serial(work){const run=this.queue.then(work);this.queue=run.catch(()=>{});return run;}
  async commit(work){
    const before=structuredClone(this.state);
    try{if(work()===false)return this.snapshot();await atomicJson(this.file,this.state,{compact:true});}
    catch(error){this.state=before;throw error;}
    const state=this.snapshot();this.emit('state',state);return state;
  }
  busy(){const r=this.state.round;return !!r&&r.status!=='done';}
  // 掷一次：两颗骰子各自独立、六面机会相同
  roll(entry){
    const s=this.state,c=s.config,started=this.now(),row=this.random(SIZE)+1,col=this.random(SIZE)+1,cell=c.cells[(row-1)*SIZE+col-1];
    entry.left--;if(entry.left<=0)s.waiting=s.waiting.filter(item=>item.id!==entry.id);
    s.round={id:randomUUID(),status:'rolling',user:entry.user,uid:entry.uid,face:entry.face,gift:entry.gift,gift_id:entry.gift_id,source:entry.source,left:Math.max(0,entry.left),row,col,cell,again:c.auto_again?againCount(cell):0,started_at:started,reveal_at:started+c.roll_seconds*1000,ends_at:null};
  }
  // 骰子停了：记录结果，抽到「再掷 N 次」就把次数排到最前面
  settle(){
    const s=this.state,r=s.round;if(r.status!=='rolling')return;
    r.status='reveal';r.ends_at=s.config.auto_next?r.reveal_at+s.config.show_seconds*1000:null;
    s.history.unshift({id:r.id,user:r.user,gift:r.gift,source:r.source,row:r.row,col:r.col,cell:r.cell,time:r.reveal_at});s.history=s.history.slice(0,MAX_HISTORY);
    if(r.again)s.waiting.unshift({id:randomUUID(),user:r.user,uid:r.uid,face:r.face,gift:r.gift,gift_id:r.gift_id,source:'again',left:r.again});
  }
  // force：主播点了「下一位」。没开始接礼物时，排队的先等着，主播手动掷的和「再掷」照常掷完
  advance(force=false){
    const s=this.state,next=s.open||force?s.waiting[0]:s.waiting.find(entry=>entry.source!=='gift');
    if(!next)return false;
    this.roll(next);
  }
  // 到时间要处理的事：骰子停了 / 结果看完了
  due(){
    const r=this.state?.round,now=this.now();if(!r)return false;
    return r.status==='rolling'?now>=r.reveal_at:r.status==='reveal'&&r.ends_at!==null&&now>=r.ends_at;
  }
  tick(){return this.serial(()=>{
    if(!this.due())return;
    return this.commit(()=>{
      const r=this.state.round;
      if(r.status==='rolling')this.settle();
      else{r.status='done';this.advance();}
    });
  });}
  enqueue(entry,rolls){
    const s=this.state,key=viewerKey(entry),same=s.waiting.find(item=>item.source===entry.source&&item.gift===entry.gift&&viewerKey(item)===key);
    if(same){same.left=Math.min(MAX_LEFT,same.left+rolls);if(entry.face)same.face=entry.face;return true;}
    if(s.waiting.length>=MAX_QUEUE)return false;
    s.waiting.push({id:randomUUID(),...entry,left:Math.min(MAX_LEFT,rolls)});return true;
  }
  receiveBatch(events){return this.serial(()=>{
    const s=this.state;if(!s.open)return;
    const hits=events.map(event=>[event,s.config.gift_rules.find(rule=>matches(rule,event))]).filter(([,rule])=>rule);
    if(!hits.length)return;
    let full=0;
    return this.commit(()=>{
      for(const [event,rule] of hits){
        const uid=String(event.uid||'').slice(0,40),who={user:viewerName(event.user),uid:uid==='0'?'':uid,face:safeFace(event.face)};
        const key=viewerKey(who)+'|'+(rule.gift_id||rule.gift_name),count=Math.max(1,Math.min(1000000,Math.floor(Number(event.count)||1)));
        // 没凑够「几个掷一次」的先攒着，下次接着算
        const total=(s.progress[key]||0)+count,rolls=Math.floor(total/rule.need)*rule.rolls,rest=total%rule.need;
        delete s.progress[key];if(rest)s.progress[key]=rest;
        if(rolls&&!this.enqueue({...who,gift:rule.gift_name,gift_id:rule.gift_id,source:'gift'},rolls))full++;
      }
      const keys=Object.keys(s.progress);for(const key of keys.slice(0,Math.max(0,keys.length-MAX_PROGRESS)))delete s.progress[key];
      if(!this.busy())this.advance();
    }).then(state=>{if(full)this.emit('error-message',`排队已经有${MAX_QUEUE}位，有${full}份礼物没排进去`);return state;});
  });}
  rememberFace(event){
    const face=safeFace(event.face);if(!face)return;
    return this.serial(()=>{
      const uid=String(event.uid||''),s=this.state;if(!uid||uid==='0')return;
      const people=[...s.waiting,...(this.busy()?[s.round]:[])].filter(item=>item.uid===uid&&item.face!==face);
      if(people.length)return this.commit(()=>{for(const item of people)item.face=face;});
    });
  }
  action(input){return this.serial(()=>this.commit(()=>{
    if(!input||typeof input!=='object')throw new Error('操作格式无效');
    const s=this.state,r=s.round;
    switch(input.action){
      case 'configure':{
        const next=normalizeConfig({...s.config,...input.config});
        // 正在等主播点「下一位」时改成自动：从现在开始倒计时；反过来就停下来等
        if(r?.status==='reveal'&&next.auto_next!==s.config.auto_next)r.ends_at=next.auto_next?this.now()+next.show_seconds*1000:null;
        s.config=next;break;
      }
      case 'open':
        if(typeof input.open!=='boolean')throw new Error('开关状态无效');
        if(input.open&&!s.config.gift_rules.length)throw new Error('请先选好触发礼物');
        s.open=input.open;if(s.open&&!this.busy())this.advance();break;
      case 'roll':{
        const user=input.user===undefined||input.user===''?'主播':text(input.user,24,'名字');
        if(!this.enqueue({user,uid:'',face:'',gift:'',gift_id:0,source:'manual'},1))throw new Error('排队的人太多了，先掷几位再来');
        if(!this.busy())this.roll(s.waiting.find(item=>item.source==='manual'&&item.user===user));
        break;
      }
      case 'next':
        if(r?.status==='rolling')throw new Error('骰子还在转，等它停下来');
        if(!this.busy()&&!s.waiting.length)throw new Error('现在没有人排队');
        if(r)r.status='done';this.advance(true);break;
      case 'remove':s.waiting=s.waiting.filter(item=>item.id!==input.id);break;
      case 'clear_queue':s.waiting=[];s.progress={};break;
      case 'clear_history':s.history=[];break;
      default:throw new Error('未知的骰子大冒险操作');
    }
  }));}
  // 切换平台：停止接礼物，正在掷的这次直接记下结果，排队的留着
  deactivate(){return this.serial(()=>this.commit(()=>{
    const r=this.state.round;this.state.open=false;
    if(this.busy()){this.settle();r.status='done';r.ends_at=this.now();}
  }));}
  async close(){await this.queue;}
}
module.exports={GridGame,normalizeConfig,againCount,DEFAULT_CELLS,SIZE,MAX_QUEUE};
