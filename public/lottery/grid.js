// 骰子大冒险的直播画面。点数由服务端定好，这里按时间把动画演出来：
// 第一颗玻璃骰子滚动时，一条玻璃在各行之间滑动，骰子停它也停；第二颗定列；交叉的格子亮起，再展开成开奖卡片。
const $=id=>document.getElementById(id),stage=$('stage'),board=$('board');
const params=new URLSearchParams(location.search),preview=params.has('preview');
const SIZE=6,MUTE_KEY='lottery-grid-preview-muted';
// 骰子脱手后滚多久（毫秒）、转多少（弧度）、弹几下：[开始, 结束, 高度]
const FLIGHT=1500,SPIN=11,HOLD=1.5,HOPS=[[0,.3,1],[.3,.56,.3],[.56,.72,.08]];
let state=null,clockOffset=0,active=!preview,raf=0,soundRound='',cardRound='',cells=[],rowNums=[],colNums=[],stamps={},scale=1,dice=null,resting={row:5,col:2,yaw:[.5,-.42]},geometry=null;
const now=()=>Date.now()+clockOffset,clamp=v=>Math.max(0,Math.min(1,v)),easeOut=(v,power=3)=>1-Math.pow(1-v,power),mix=(a,b,p)=>a+(b-a)*p;
const escapeHtml=text=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const faceHtml=who=>`${escapeHtml(Array.from(who.user||'？')[0])}${who.face?`<img src="/api/avatar?url=${encodeURIComponent(who.face)}" alt="" data-face>`:''}`;
const isWide=()=>stage.className==='wide';
addEventListener('error',event=>{if(event.target?.matches?.('img'))event.target.remove();},true);

function make(className,text){const el=document.createElement('span');el.className=className;if(text!==undefined)el.textContent=text;return el;}
function setup(){
  board.append(make('corner'));
  for(let col=1;col<=SIZE;col++)board.append(colNums[col]=make('num',col));
  for(let row=1;row<=SIZE;row++){board.append(rowNums[row]=make('num',row));for(let col=1;col<=SIZE;col++){const cell=make('cell');cells.push(cell);board.append(cell);}}
  dice=window.GridDice.create($('dice'));$('dice').addEventListener('dice-ready',()=>{stamps.dice='';wake();});
}
// 横的窗口用左右排版，竖的用上下排版；竖屏高度跟着窗口比例走
function fit(){
  const wide=innerWidth>=innerHeight*1.02,size=wide?[1280,720]:[900,Math.max(1540,Math.min(1700,Math.round(900*innerHeight/innerWidth)))];
  stage.className=wide?'wide':'tall';stage.style.height=size[1]+'px';
  scale=Math.min(innerWidth/size[0],innerHeight/size[1]);
  stage.style.left=(innerWidth-size[0]*scale)/2+'px';stage.style.top=(innerHeight-size[1]*scale)/2+'px';stage.style.transform=`scale(${scale})`;
  stamps={};cardRound='';renderStatic();measure();wake();
}
function measure(){
  const at=(row,col)=>{const el=cells[(row-1)*SIZE+col-1];return {x:el.offsetLeft,y:el.offsetTop,w:el.offsetWidth,h:el.offsetHeight};},first=at(1,1),last=at(SIZE,SIZE),pad=5;
  geometry={at,stepX:(last.x-first.x)/(SIZE-1),stepY:(last.y-first.y)/(SIZE-1),x:first.x-pad,y:first.y-pad,centerX:(first.x+last.x+last.w)/2,centerY:(first.y+last.y+last.h)/2};
  Object.assign($('bar-row').style,{width:last.x+last.w-first.x+pad*2+'px',height:first.h+pad*2+'px'});
  Object.assign($('bar-col').style,{width:first.w+pad*2+'px',height:last.y+last.h-first.y+pad*2+'px'});
  const canvas=$('dice'),ratio=Math.min(2,Math.max(1,scale*(devicePixelRatio||1)));
  dice.resize(Math.max(1,Math.round(canvas.offsetWidth*ratio)),Math.max(1,Math.round(canvas.offsetHeight*ratio)));
}
// 用画面真正的字体量宽度（单位：一个字高）
const ruler=document.createElement('canvas').getContext('2d');
const units=text=>{ruler.font='600 100px '+getComputedStyle(document.body).fontFamily;return Math.max(.1,ruler.measureText(text).width/100);};
// 字尽量大：最长的一行放得下，几行加起来也放得下
const fontFor=(text,width,height,max)=>{const lines=text.split('\n');return Math.floor(Math.min(max,width/Math.max(...lines.map(units)),height/lines.length/1.5)*10)/10;};
function once(key,value,work){const stamp=JSON.stringify(value);if(stamps[key]===stamp)return false;stamps[key]=stamp;work();return true;}

function renderStatic(){
  if(!state)return;
  const c=state.config,wide=isWide();
  document.body.classList.toggle('clear',c.background==='clear');
  let moved=once('title',c.title,()=>{$('title').textContent=c.title;$('title').style.fontSize=Math.min(wide?34:46,(wide?376:820)/(units(c.title)+Array.from(c.title).length*.08))+'px';});
  moved=once('trigger',[c.gift_rules,c.note,state.platform],()=>{
    $('trigger').innerHTML=c.gift_rules.slice(0,wide?3:4).map(r=>`<span>${r.gift_id?`<img src="/api/gifts/${r.gift_id}/image?platform=${state.platform}" alt="">`:''}<b>${escapeHtml(r.gift_name)}${r.need>1?' × '+r.need:''}</b>掷 ${r.rolls} 次</span>`).join('')+(c.note?`<small>${escapeHtml(c.note)}</small>`:'');
  })||moved;
  once('cells',c.cells,()=>c.cells.forEach((text,i)=>{const el=cells[i];el.textContent=text;el.style.fontSize=fontFor(text,el.offsetWidth-14,el.offsetHeight-12,wide?19:23)+'px';}));
  const r=state.round,playing=r&&r.status!=='done',waiting=state.waiting,ready=state.open&&c.gift_rules.length>0;
  once('player',playing?[r.id,r.face,r.left]:[ready],()=>{
    $('player').innerHTML=playing?`<div class="who"><span class="face">${faceHtml(r)}</span><div><strong>${escapeHtml(r.user)}</strong><em>${r.source==='gift'?'送出 '+escapeHtml(r.gift):r.source==='again'?'再掷的机会':'掷骰子'}${r.left?`，还有 ${r.left} 次`:''}</em></div></div>`
      :`<div class="who"><div><strong>${ready?'等待下一位':'即将开始'}</strong><em>${ready?'送出礼物，骰子自动掷出':'主播正在准备'}</em></div></div>`;
  });
  const last=state.history.find(h=>!playing||h.id!==r.id);
  once('queue',[waiting.slice(0,3).map(w=>[w.user,w.left]),waiting.length,last?.id],()=>{
    const names=waiting.slice(0,3).map(w=>`<b>${escapeHtml(w.user)}</b>${w.left>1?' ×'+w.left:''}`).join('、');
    $('queue').innerHTML=(names?`<p>接下来　${names}${waiting.length>3?` 等 ${waiting.length} 位`:''}</p>`:'')+(last?`<p>上一位　<b>${escapeHtml(last.user)}</b>　${escapeHtml(last.cell.replace(/\n/g,''))}</p>`:'');
  });
  if(moved&&geometry)measure();
}

// ---- 时间轴：一次掷骰子里每一步在第几毫秒 ----
function timeline(r){
  const total=r.reveal_at-r.started_at,die=(from,land)=>({from:total*from,land:total*land,throwAt:Math.max(total*from,total*land-Math.min(FLIGHT,total*(land-from)*.75))});
  return {total,row:die(.03,.4),col:die(.43,.8),cross:total*.84};
}
// 每次停下的朝向都不一样，同一次掷的在各个画面里一样
const yawOf=(r,side)=>{let h=0;for(const c of r.id+side)h=h*31+c.charCodeAt(0)|0;return Math.abs(h%100)/100*.4+(side<0?.25:-.65);};
function dieState(side,value,yaw,spec,t){
  const slot=side*(isWide()?1.75:2.1),die={value,yaw,x:slot,z:0,hop:0,angle:0,axis:[side*.35,.18,side]};
  if(!spec||t<spec.from||t>=spec.land)return die;
  const speed=3*SPIN/(.94*(spec.land-spec.throwAt));
  if(t<spec.throwAt){const lift=clamp((t-spec.from)/320),p=lift*lift*(3-2*lift);die.hop=HOLD*p;die.x=slot-side*.3*p;die.angle=SPIN+(spec.throwAt-t)*speed;return die;}
  const u=(t-spec.throwAt)/(spec.land-spec.throwAt),hop=HOPS.find(([from,to])=>u>=from&&u<to);
  if(hop){const p=(u-hop[0])/(hop[1]-hop[0]);die.hop=HOLD*hop[2]*(hop[0]===0?1-p*p:4*p*(1-p));}
  die.x=slot-side*.3*(1-easeOut(clamp(u/.9)));die.angle=SPIN*(1-easeOut(clamp(u/.94)));return die;
}
function drawDice(r,t,time){
  const ready=(key,spec)=>r&&t>=spec.from?r[key]:resting[key],wide=isWide(),canvas=$('dice'),moving=r&&t<time.col.land;
  once('dice',[moving?t:0,ready('row',time?.row),ready('col',time?.col),r?.id,canvas.width,canvas.height],()=>dice.draw([
    dieState(-1,ready('row',time?.row),r&&t>=time.row.from?yawOf(r,-1):resting.yaw[0],time?.row,t),
    dieState(1,ready('col',time?.col),r&&t>=time.col.from?yawOf(r,1):resting.yaw[1],time?.col,t)
  ],wide?5.5:5.73));
}
// 玻璃条的位置：在 1～6 之间来回滑，越来越慢，最后正好停在掷出的数上
function glide(t,spec,target){
  const left=15*Math.pow(1-clamp((t-spec.from)/(spec.land-spec.from)),2.7),m=((target-1+left)%10+10)%10;
  return 1+(m<=5?m:10-m);
}
function bar(id,position,horizontal){
  const el=$('bar-'+id);el.classList.toggle('on',position>0);
  if(position>0)el.style.transform=horizontal?`translate(${geometry.x}px,${geometry.y+(position-1)*geometry.stepY}px)`:`translate(${geometry.x+(position-1)*geometry.stepX}px,${geometry.y}px)`;
}
function paintBoard(row,col,{locked=false,crossed=false,opened=false,kept=false}={}){
  const r=Math.round(row),c=Math.round(col);
  once('board',[r,c,locked,crossed,opened,kept],()=>{
    for(const [name,on] of Object.entries({locked,crossed,opened,kept}))board.classList.toggle(name,on);
    for(let i=1;i<=SIZE;i++){rowNums[i].classList.toggle('on',i===r);colNums[i].classList.toggle('on',i===c);}
    cells.forEach((cell,i)=>{const y=Math.floor(i/SIZE)+1,x=i%SIZE+1;cell.classList.toggle('lit',!kept&&(y===r||x===c));cell.classList.toggle('hit',(crossed||kept)&&y===r&&x===c);});
  });
  bar('row',kept?0:row,true);bar('col',kept?0:col,false);
}
function read(id,value,done){once('read-'+id,[value,done],()=>{const el=$('read-'+id);el.lastElementChild.textContent=value||'0';el.classList.toggle('on',done);});}

function card(r,t,time){
  const el=$('card'),since=t-time.total;el.hidden=since<0;if(since<0)return;
  if(cardRound!==r.id){
    cardRound=r.id;$('card-face').innerHTML=faceHtml(r);$('card-name').textContent=r.user;$('card-text').textContent=r.cell;$('card-text').style.fontSize=fontFor(r.cell,440,168,58)+'px';
    $('card-foot').innerHTML=`第 ${r.row} 行　第 ${r.col} 列${r.again?`　<b>再掷 ${r.again} 次</b>`:''}`;
    $('announce').textContent=`${r.user} 掷出第${r.row}行第${r.col}列：${r.cell.replace(/\n/g,'')}`;
  }
  // 从中奖格子的位置和大小，展开到格子板正中
  const from=geometry.at(r.row,r.col),p=easeOut(clamp(since/720),5),left=board.offsetLeft+board.clientLeft,top=board.offsetTop+board.clientTop;
  const w=mix(from.w,560,p),h=mix(from.h,320,p),cx=left+mix(from.x+from.w/2,geometry.centerX,p),cy=top+mix(from.y+from.h/2,geometry.centerY,p);
  const leaving=r.ends_at?clamp((r.ends_at-now())/260):1;
  Object.assign(el.style,{width:w+'px',height:h+'px',transform:`translate(${cx-w/2}px,${cy-h/2}px)`,borderRadius:mix(16,30,p)+'px',opacity:Math.min(1,since/120)*leaving});
  $('card-body').style.opacity=clamp((since-220)/380);
  const line=$('card-time');line.hidden=!r.ends_at;if(r.ends_at)line.firstChild.style.transform=`scaleX(${clamp((r.ends_at-now())/(r.ends_at-r.reveal_at))})`;
}
const muted=()=>{if(!preview)return false;try{return localStorage.getItem(MUTE_KEY)==='1';}catch{return false;}};
function shakeSound(r,t,time){
  if(soundRound===r.id)return;soundRound=r.id;if(muted())return;
  [time.row,time.col].forEach((spec,i)=>{const start=Math.max(0,spec.from-t);if(spec.land-t>300)window.GridSound?.shake(i,start/1000,(spec.land-t-start)/1000);});
}
// 骰子停下的点数和朝向记下来，下一次掷之前就保持这样
function rest(r,row,col){if(row){resting.row=r.row;resting.yaw[0]=yawOf(r,-1);}if(col){resting.col=r.col;resting.yaw[1]=yawOf(r,1);}}
// 画一帧；返回还要不要接着动
function paint(){
  const r=state?.round;if(!geometry)return false;
  if(!r){drawDice(null,0,null);paintBoard(0,0);read('row','',false);read('col','',false);$('card').hidden=true;return false;}
  const time=timeline(r);
  // 展示完以后，骰子、点数和中奖的格子都留着，直到下一次掷；格子内容后来被改掉就不亮了
  if(r.status==='done'){
    rest(r,true,true);drawDice(r,Infinity,time);const kept=state.config.cells[(r.row-1)*SIZE+r.col-1]===r.cell;paintBoard(kept?r.row:0,kept?r.col:0,{kept});
    read('row',r.row,true);read('col',r.col,true);$('card').hidden=true;return false;
  }
  const t=now()-r.started_at,rowDone=t>=time.row.land,colDone=t>=time.col.land;
  shakeSound(r,t,time);drawDice(r,t,time);rest(r,rowDone,colDone);
  const row=t<time.row.from?0:glide(t,time.row,r.row),col=t<time.col.from?0:glide(t,time.col,r.col);
  paintBoard(row,col,{locked:rowDone,crossed:t>=time.cross,opened:t>=time.total});
  read('row',Math.round(row),rowDone);read('col',Math.round(col),colDone);card(r,t,time);
  return t<time.total+900||!!r.ends_at;
}
function frame(){raf=0;if(!active||document.hidden||!state)return;if(paint())raf=requestAnimationFrame(frame);}
function wake(){if(!raf&&state)raf=requestAnimationFrame(frame);}
function update(next){
  if(next.game!=='grid')return;
  state=next;clockOffset=next.now-Date.now();window.GridSound?.setVolume(next.config.volume/100);renderStatic();if(!geometry)measure();wake();
}
setup();addEventListener('resize',fit);fit();
const source=new LuoboEvents('/api/events?lottery=1&game=grid'),connection=$('connection');
source.addEventListener('lottery',event=>update(JSON.parse(event.data)));
source.onopen=()=>{connection.hidden=true;};
source.onerror=()=>{connection.textContent='控制台连接中断，正在重连…';connection.hidden=false;};
addEventListener('message',event=>{if(event.origin===location.origin&&event.data?.type==='lottery-preview-visibility'){active=!!event.data.visible;if(active)wake();}});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)wake();});
addEventListener('pointerdown',()=>window.GridSound?.unlock());
// 控制台里的预览：在控制台点过一下就能出声；预览关掉时把监听摘干净
try{if(parent!==window){const unlock=()=>{if(!muted())window.GridSound?.unlock();};parent.addEventListener('pointerdown',unlock,true);addEventListener('pagehide',()=>{try{parent.removeEventListener('pointerdown',unlock,true);}catch{}},{once:true});}}catch{}
