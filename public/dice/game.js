const $=selector=>document.querySelector(selector),stage=$('#stage');
const params=new URLSearchParams(location.search);
const ART=name=>`/dice/assets/${name}.webp`;
// 摇一次的动画（和服务器的 ROLL_MS 对上）：骰盅盖下来 → 连盘子一起摇 → 「咚」扣在桌上 → 掀开
const COVER_MS=350,SLAM_AT=1800,OPEN_AT=2600;
// 加赛提示在开盅后停多久
const TIE_HOLD_MS=2600;
let game,clockOffset=0,stageKey='',rollSeen=null,panelStamp='',guessStamp='',boardStamp='',pending=false,lastGuesses=null,diceStamp='';

function fit(){const scale=Math.min(innerWidth/1280,innerHeight/720);stage.style.transform=`scale(${scale})`;stage.style.left=(innerWidth-1280*scale)/2+'px';stage.style.top=(innerHeight-720*scale)/2+'px';}
addEventListener('resize',fit);fit();
if(!window.obsstudio)document.body.classList.add('editable');
const serverNow=()=>Date.now()+clockOffset;
const escapeHtml=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
function faceHtml(player){
  const first=escapeHtml(Array.from(player?.name||'？')[0]||'？');
  return player?.face?`${first}<img src="/api/avatar?url=${encodeURIComponent(player.face)}" alt="" data-face>`:first;
}
// 每帧都会刷新：内容没变就不碰 DOM
function setText(selector,value){const el=$(selector),text=String(value);if(el.textContent!==text)el.textContent=text;}
const mini=values=>values.map(v=>`<img src="${ART('die-'+v)}" alt="${v}">`).join('');

// ---- 音效（合成在 sound.js）。控制台预览可以在控制台里一键静音，免得和直播画面叠着响 ----
const previewMuteKey='dice-preview-muted';
function isMuted(){if(params.has('mute'))return true;if(!params.has('preview'))return false;try{return localStorage.getItem(previewMuteKey)==='1';}catch{return false;}}
function sound(kind,delay=0,opts){if(!isMuted())window.DiceSound?.play(kind,delay,opts);}
// 控制台调音量时的「试听」：按新音量完整摇一次，预览静音时也照放
window.diceTrySound=effects=>{const s=window.DiceSound;if(!s)return;s.setVolume(effects);s.unlock();s.play('shake',0,{dur:(SLAM_AT-COVER_MS)/1000,dice:game?.config?.dice||3});s.play('slam',(SLAM_AT-COVER_MS)/1000);s.play('open',(OPEN_AT-COVER_MS)/1000);};
// 页面有 CSP，不能写 onerror 属性：头像加载失败统一在这里移除，露出名字首字
addEventListener('error',event=>{if(event.target?.matches?.('img[data-face]'))event.target.remove();else if(event.target?.matches?.('img'))event.target.classList.add('missing');},true);
addEventListener('pointerdown',()=>window.DiceSound?.unlock());
// 挂在父页面上的监听必须在预览卸载时摘掉，否则父页面一直引用这个预览，整页（图片、声音）都释放不掉。
try{if(parent!==window){const unlock=()=>window.DiceSound?.unlock();parent.addEventListener('pointerdown',unlock,true);addEventListener('pagehide',()=>{try{parent.removeEventListener('pointerdown',unlock,true);}catch{}},{once:true});}}catch{}

// ---- 这一刻画面演到哪：最近一次摇骰 + 动画进度 ----
function latestRoll(){const r=game.round;if(!r)return null;return r.mode==='guess'?r.roll:r.rolls?.[0]||null;}
function currentView(){
  const roll=latestRoll(),r=game.round;
  if(!roll)return {roll:null,phase:'idle',revealed:false};
  const e=serverNow()-roll.time;
  const phase=e<COVER_MS?'cover':e<SLAM_AT?'shake':e<OPEN_AT?'slam':'open';
  // 猜大小新的一局还没摇：骰盅盖着
  if(r.mode==='guess'&&game.phase==='running')return {roll:null,phase:'idle',revealed:false};
  return {roll,phase,revealed:phase==='open',elapsed:e};
}
// 按种子摆骰子：同一次摇骰每次刷新都摆在一样的位置
function seeded(seed){let a=seed>>>0;return()=>{a=a+0x6D2B79F5>>>0;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return((t^t>>>14)>>>0)/4294967296;};}
const SPOTS={1:[[0,0]],2:[[-58,0],[58,0]],3:[[-62,16],[62,16],[0,-26]],4:[[-56,-24],[56,-24],[-56,26],[56,26]],5:[[-96,-22],[0,-28],[96,-22],[-50,30],[50,30]],6:[[-96,-28],[0,-30],[96,-28],[-96,30],[0,32],[96,30]]};
function paintDice(view){
  const box=$('#dice'),roll=view.roll,show=!!roll&&view.revealed;
  const key=show?`${roll.time}:${roll.values.join('')}`:'';
  box.classList.toggle('shown',show);
  if(key===diceStamp)return;diceStamp=key;
  box.replaceChildren();if(!show)return;
  // 每颗骰子都摆出来；页面的安全策略（CSP）不允许在 HTML 里写 style="…"，所以位置用 JS 设
  // 骰子少就大一点；摆放间距跟着骰子大小放大，免得挤在一起
  const rand=seeded(roll.time%2147483647),n=roll.values.length,size=n<=2?120:n===3?112:n===4?100:88,spread=size/92;
  roll.values.forEach((v,i)=>{
    const [x,y]=SPOTS[n][i].map(v=>v*spread),jx=(rand()-.5)*14,jy=(rand()-.5)*8,rot=(rand()-.5)*36;
    const img=document.createElement('img');img.className='die';img.src=ART('die-'+v);img.alt=v+'点';
    setVars(img,{'--x':(x+jx).toFixed(1)+'px','--y':(y+jy).toFixed(1)+'px','--r':rot.toFixed(1)+'deg','--s':size+'px','--d':i*70+'ms'});
    img.style.zIndex=String(Math.round(100+y));
    box.append(img);
  });
}
function setVars(el,vars){for(const [k,v] of Object.entries(vars))el.style.setProperty(k,v);}
// 骰盅：idle 盖着；cover 从旁边落下来盖住；shake 连盘子一起摇；slam 扣下；open 掀到右上角
function paintCup(view){
  const rig=$('#table'),cup=$('#cup');
  const phase=view.phase;
  cup.classList.toggle('up',phase==='open');cup.classList.toggle('down',phase!=='open');
  rig.classList.toggle('shaking',phase==='shake');
  rig.classList.toggle('slammed',phase==='slam'||phase==='open'&&view.elapsed<OPEN_AT+300);
  for(const p of document.querySelectorAll('.puff'))p.hidden=!(phase==='slam'||phase==='open'&&view.elapsed<OPEN_AT+250);
  const editable=document.body.classList.contains('editable')&&hostCanRoll();
  cup.classList.toggle('clickable',editable);
}
// 开盅后：点数、大小、豹子
function paintResult(view){
  const roll=view.roll,show=!!roll&&view.revealed,r=game.round;
  $('#total').hidden=!show;$('#stamp').hidden=!show||r?.mode!=='guess';
  $('#fireworks').hidden=!show||!roll.triple||view.elapsed>OPEN_AT+4200;
  if(!show)return;
  setText('#total-num',roll.total);setText('#total-word',roll.triple?'点 · 豹子！':'点');
  if(r.mode==='guess'){
    const c=game.config,o=r.outcome;
    setText('#stamp',o==='tie'?'和':o==='big'?c.big_keyword:c.small_keyword);
    if($('#stamp').className!==o)$('#stamp').className=o;
  }
}
// 加赛：最近一次加赛是刚开盅那一下引起的，开盅后停一会儿提示「打平」
function freshTie(view){
  const r=game.round,tie=r?.mode==='duel'?r.ties?.at(-1):null;
  if(!tie||!view.revealed||view.roll.time>tie.time)return null;
  return serverNow()<tie.time+OPEN_AT+TIE_HOLD_MS?tie:null;
}
function nameOf(id){return game.players.find(p=>p.id===id)?.name||'？';}
function setStatus(main,sub='',face=null){
  // 每帧都会调：内容没变就不碰 DOM
  if($('#status-main').textContent!==main)$('#status-main').textContent=main;
  if($('#status-sub').dataset.html!==sub){$('#status-sub').innerHTML=sub;$('#status-sub').dataset.html=sub;}
  const box=$('#status-face');box.hidden=!face;
  const html=face?faceHtml(face):'';if(box.dataset.html!==html){box.innerHTML=html;box.dataset.html=html;}
}
function paintStatus(view){
  const s=game,c=s.config,r=s.round,roll=view.roll;
  if(s.phase==='enrolling'){
    if(c.mode==='guess')return setStatus('猜大小 · 等主播开始',`开始后发弹幕「<b>${escapeHtml(c.big_keyword)}</b>」或「<b>${escapeHtml(c.small_keyword)}</b>」`);
    return setStatus(`发弹幕「${c.keyword}」报名`,s.players.length?`已报名 <b>${s.players.length}</b> 人 · 至少 2 人开始`:'报名后轮流摇骰子，比谁点数大');
  }
  if(r?.mode==='guess'){
    if(s.phase==='running'||s.phase==='paused'){
      return setStatus('猜大还是猜小？',`发弹幕「<b>${escapeHtml(c.big_keyword)}</b>」或「<b>${escapeHtml(c.small_keyword)}</b>」竞猜`);
    }
    if(!view.revealed)return setStatus(view.phase==='slam'?'开盅！':'摇骰子中…','停止竞猜，看结果');
    const o=r.outcome,word=o==='tie'?'和':o==='big'?c.big_keyword:c.small_keyword,won=o==='tie'?0:r.guesses[o].count;
    return setStatus(`${roll.total} 点 · ${word}${roll.triple?' · 豹子':''}！`,o==='tie'?'开出「和」，大小都不算对':won?`猜对 <b>${won}</b> 人`:'没人猜对');
  }
  if(!r)return setStatus('摇骰子');
  const who=roll&&s.players.find(p=>p.id===roll.id)||roll;
  if(roll&&!view.revealed)return setStatus(view.phase==='slam'?'开盅！':`${roll.name} 正在摇…`,roll.host?'主播替他摇':'',who);
  const tie=freshTie(view);
  if(tie)return setStatus(`打平！都是 ${tie.total} 点`,`${tie.ids.map(id=>escapeHtml(nameOf(id))).join('、')} 加赛，再摇一次`);
  if(s.phase==='finished'){
    const res=r.result;
    if(!res)return setStatus('这局作废','人不够了');
    const p=s.players.find(x=>x.id===res.id)||res;
    return setStatus(res.kind==='win'?`${res.name} 赢了！`:`${res.name} 受罚！`,`${res.kind==='win'?'最大':'最小'} <b>${res.total}</b> 点`,p);
  }
  const turn=s.players.find(p=>p.id===r.turn_id);
  if(!turn)return setStatus('摇骰子');
  const just=roll&&view.revealed&&view.elapsed<OPEN_AT+2000;
  if(just)return setStatus(`${roll.name} 摇出 ${roll.total} 点${roll.triple?' · 豹子':''}！`,`下一位：${escapeHtml(turn.name)}`,who);
  return setStatus(`轮到 ${turn.name}`,`${r.stage?`加赛 · `:''}发弹幕「<b>${escapeHtml(c.roll_keyword)}</b>」摇骰子`,turn);
}
// ---- 右边：比点数的名单（这一轮每人摇了几点） ----
function duelScores(view){
  const r=game.round;if(r?.mode!=='duel')return {stage:0,scores:new Map()};
  // 还没开盅的那一下先不算进去；刚打平还在提示时，看打平那一轮
  const hidden=view.roll&&!view.revealed?view.roll:null,tie=freshTie(view);
  const stageNo=tie?tie.stage:hidden?hidden.stage:r.stage;
  const scores=new Map();
  for(const roll of [...r.rolls].reverse())if(roll.stage===stageNo&&roll!==hidden)scores.set(roll.id,roll);
  return {stage:stageNo,scores,tie,hidden};
}
function paintPlayers(view){
  const s=game,r=s.round?.mode==='duel'?s.round:null,{stage,scores,tie,hidden}=duelScores(view);
  const result=s.phase==='finished'&&view.revealed?r?.result:null;
  const order=r?.order||[],players=[...s.players].sort((a,b)=>(order.indexOf(a.id)+1||99)-(order.indexOf(b.id)+1||99));
  const turnId=hidden?hidden.id:['running','paused'].includes(s.phase)?r?.turn_id:null;
  const contenders=tie?tie.ids:stage>0?r.contenders:null;
  const MAX=9,turnIndex=Math.max(0,players.findIndex(p=>p.id===turnId));
  let start=0;if(players.length>MAX)start=Math.min(Math.max(0,turnIndex-3),players.length-MAX+1);
  const shown=players.slice(start,start+(players.length>MAX?MAX-1:MAX)),now=serverNow();
  $('#duel-title').textContent=s.phase==='enrolling'?`已报名 ${s.players.length} 人`:stage>0&&!tie?`加赛${stage>1?stage:''}`:`第 ${r?.number||1} 局 · ${r?.rule==='low'?'最小的输':'最大的赢'}`;
  const stamp=JSON.stringify([shown.map(p=>[p.id,p.face,p.name,p.status,scores.get(p.id)?.time,p.message&&now-p.message.time<6000?p.message.sequence:0]),turnId,start,players.length,s.host_id,result,contenders,stage,s.phase]);
  if(stamp===panelStamp)return;panelStamp=stamp;
  $('#players').innerHTML=shown.map((p,i)=>{
    const roll=scores.get(p.id),out=contenders&&!contenders.includes(p.id)&&p.status!=='waiting'&&s.phase!=='enrolling';
    const m=p.message&&now-p.message.time<6000?p.message:null,note={turn:'还没轮到你',done:'这轮摇过了',wait:'等开盅',waiting:'下局再上'}[m?.kind]||'';
    const win=result?.id===p.id;
    return `<li class="${p.id===turnId?'turn':''} ${out?'out':''} ${p.status==='waiting'?'waiting':''} ${win?'result '+result.kind:''}"><span class="no">${start+i+1}</span><span class="face">${faceHtml(p)}${win&&result.kind==='win'?`<img class="crown" src="${ART('crown')}" alt="">`:''}${p.id===s.host_id?'<i class="host">主播</i>':''}</span><span class="name">${escapeHtml(p.name)}${p.status==='waiting'?'<em>下局上</em>':win?`<em>${result.kind==='win'?'赢了':'受罚'}</em>`:out?'<em>不用加赛</em>':''}</span>${roll?`<span class="minis">${mini(roll.values)}</span><b class="score">${roll.total}</b>`:p.id===turnId?'<span class="rolling">摇骰中</span>':''}${m&&note?`<span class="msg">${escapeHtml(m.text)} · ${note}</span>`:''}</li>`;
  }).join('')+(players.length>start+shown.length?`<li class="more">还有 ${players.length-start-shown.length} 人</li>`:'')||`<li class="empty">还没有人报名<br>发弹幕「${escapeHtml(s.config.keyword)}」加入</li>`;
}
// ---- 右边：猜大小两边的人数和最近猜的人 ----
function paintGuesses(view){
  const s=game,c=s.config,r=s.round?.mode==='guess'?s.round:null,g=r?.guesses||{big:{count:0,recent:[]},small:{count:0,recent:[]},total:0};
  const outcome=s.phase==='finished'&&view.revealed?r.outcome:null;
  const stamp=JSON.stringify([g,outcome,c.big_keyword,c.small_keyword,s.range]);
  if(stamp===guessStamp)return;guessStamp=stamp;
  $('#big-word').textContent=c.big_keyword;$('#small-word').textContent=c.small_keyword;
  $('#big-range').textContent=`${s.range.big[0]}～${s.range.big[1]} 点`;$('#small-range').textContent=`${s.range.small[0]}～${s.range.small[1]} 点`;
  for(const pick of ['big','small']){
    $(`#${pick}-count`).textContent=g[pick].count;
    $(`#side-${pick}`).classList.toggle('won',outcome===pick);$(`#side-${pick}`).classList.toggle('lost',!!outcome&&outcome!==pick);
    $(`#${pick}-list`).innerHTML=g[pick].recent.slice(0,10).map(x=>`<li><span class="face">${faceHtml(x)}</span><span>${escapeHtml(x.name)}</span></li>`).join('')+(g[pick].count>10?`<li class="more">还有 ${g[pick].count-10} 人</li>`:'');
  }
  const tie=s.range.big[0]-s.range.small[1]>1;
  $('#guess-tip').textContent=outcome?(outcome==='tie'?'开出「和」：大小都不算对':`猜「${outcome==='big'?c.big_keyword:c.small_keyword}」的 ${g[outcome].count} 人猜对了！`):`${g.total?`已有 ${g.total} 人竞猜 · `:''}猜错了再发一次就能改${tie?` · 正好 ${s.range.small[1]+1} 点是「和」`:''}`;
}
function paintBoard(view){
  const list=game.leaderboard||[],show=game.phase==='finished'&&view.revealed&&!freshTie(view)&&list.length>0;
  $('#board').hidden=!show;$('#panel').classList.toggle('with-board',show);if(!show)return;
  const top=list.slice(0,5),kind=game.board_kind,stamp=JSON.stringify([kind,top]);
  if(stamp===boardStamp)return;boardStamp=stamp;
  $('#board-title').textContent={wins:'运气王',losses:'倒霉榜',guess:'猜得最准'}[kind];
  const value=x=>kind==='guess'?`猜对 <b>${x.value}</b>/${x.played}`:kind==='losses'?`受罚 <b>${x.value}</b>/${x.played}`:`赢 <b>${x.value}</b>/${x.played}`;
  $('#board-list').innerHTML=top.map((x,i)=>`<li><span class="rank">${['🥇','🥈','🥉'][i]||i+1}</span><span class="face">${faceHtml(x)}</span><span class="name">${escapeHtml(x.name)}</span><span class="value">${value(x)}</span></li>`).join('');
}
// ---- 声音和一次性的特效：看到新的一次摇骰就按动画时间排好声音 ----
function cue(view){
  const roll=view.roll;if(!roll)return;
  const key=String(roll.time);
  if(rollSeen===null){rollSeen=key;return;}// 刚打开画面：已经在演的那一下不补声音
  if(key===rollSeen)return;rollSeen=key;
  const e=view.elapsed??0,at=ms=>Math.max(0,(ms-e)/1000);
  if(e>OPEN_AT)return;
  if(e<SLAM_AT)sound('shake',at(COVER_MS),{dur:(SLAM_AT-Math.max(COVER_MS,e))/1000,dice:roll.values.length});
  sound('slam',at(SLAM_AT));sound('open',at(OPEN_AT));
  if(roll.triple)sound('triple',at(OPEN_AT+150));
  const r=game.round;
  if(r?.mode==='guess')sound('cheer',at(OPEN_AT+300));
  else if(game.phase==='finished'&&r?.result)sound(r.result.kind==='win'?'win':'lose',at(OPEN_AT+500));
  else if(r?.ties?.at(-1)&&r.ties.at(-1).time>=roll.time)sound('tie',at(OPEN_AT+400));
}
function cueState(prev,next){
  if(!prev)return;
  if(next.players.length>prev.players.length&&next.config.mode==='duel')sound('join');
  if(['running'].includes(next.phase)&&next.round?.number!==prev.round?.number)sound('start');
  const total=next.round?.mode==='guess'?next.round.guesses.total:null;
  if(total!==null&&lastGuesses!==null&&total>lastGuesses&&next.round?.number===prev.round?.number)sound('guess');
  lastGuesses=total;
}
function hostCanRoll(){return game?.phase==='running'&&!pending&&serverNow()>=(game.round?.next_roll_at||0);}
function render(){
  if(!game)return;
  const view=currentView(),s=game,guess=(s.round?.mode||s.config.mode)==='guess';
  stage.classList.toggle('guess',guess);
  setText('#title-sub',guess?`猜大小${s.round?.number?` · 第 ${s.round.number} 局`:''}`:`比点数 · ${s.round?.dice||s.config.dice} 颗骰子`);
  $('#duel-panel').hidden=guess;$('#guess-panel').hidden=!guess;
  $('#paused').hidden=s.phase!=='paused';
  paintCup(view);paintDice(view);paintResult(view);paintStatus(view);
  if(guess)paintGuesses(view);else paintPlayers(view);
  paintBoard(view);cue(view);
  const key=`${s.phase}:${view.roll?.time}:${view.phase}`;
  if(key!==stageKey){
    // 开盅那一下：撒金色闪光
    if(view.phase==='open'&&stageKey&&!stageKey.endsWith(':open'))sparkle();
    stageKey=key;
  }
}
function sparkle(){
  const box=$('#sparkles');box.replaceChildren();
  for(let i=0;i<9;i++){
    const a=i/9*Math.PI*2,d=150+Math.random()*90,img=document.createElement('img');img.src=ART('sparkle');img.alt='';
    setVars(img,{'--x':Math.round(Math.cos(a)*d)+'px','--y':Math.round(Math.sin(a)*d*.6)+'px','--d':Math.round(Math.random()*160)+'ms','--s':Math.round(36+Math.random()*30)+'px'});
    box.append(img);
  }
  box.classList.remove('go');void box.offsetWidth;box.classList.add('go');
}
function update(next){
  window.DiceSound?.setVolume((next.config.effects_volume??100)/100);
  cueState(game,next);
  game=next;clockOffset=next.now-Date.now();
  render();
}
// 主播在画面上点骰盅 = 「摇」（比点数替轮到的人摇，猜大小马上开摇）；OBS 里点不到，只在网页里能点
$('#cup').addEventListener('click',async()=>{
  if(!game||!hostCanRoll()||!document.body.classList.contains('editable'))return;
  pending=true;
  try{
    const response=await fetch('/api/dice/action',{method:'POST',headers:{'Content-Type':'application/json','X-Luobo-Platform':game.platform},body:JSON.stringify({action:'roll'})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'操作失败');update(data.state);
  }catch(error){notice(error.message);}
  finally{pending=false;}
});
function notice(text){const el=$('#connection');el.textContent=text;el.hidden=false;clearTimeout(notice.timer);notice.timer=setTimeout(()=>{el.hidden=true;},2500);}
const source=new LuoboEvents('/api/events?dice=1');
source.addEventListener('dice',event=>update(JSON.parse(event.data)));
source.onopen=()=>$('#connection').hidden=true;
source.onerror=()=>{$('#connection').textContent='连接中断，正在重连…';$('#connection').hidden=false;};
// 动画阶段按帧切换；窗口不出画面帧时（后台、被挡住）浏览器会停掉 requestAnimationFrame，再用定时器兜底（render 重复调没关系）
function frame(){render();requestAnimationFrame(frame);}requestAnimationFrame(frame);
setInterval(render,100);
