const $=selector=>document.querySelector(selector),stage=$('#stage');
const params=new URLSearchParams(location.search);
const SPIN_MS=1300,IMAGE=c=>`/roulette/assets/${c}.webp`;
// 每张图里人脸的位置不一样，海报裁切时对准脸
const FOCUS={gambler:'50% 18%',sheriff:'50% 6%',cowgirl:'45% 16%',gunslinger:'50% 22%'};
const CHARACTERS=Object.keys(FOCUS);
let game,clockOffset=0,scale=1,seenShot=null,soundShot=null,stageKey='',queueStamp='',cylinderSize=0,pending=false,shuffledAt=-1e9,seenSkip=null,seenReload=null;

function fit(){scale=Math.min(innerWidth/1280,innerHeight/720);stage.style.transform=`scale(${scale})`;stage.style.left=(innerWidth-1280*scale)/2+'px';stage.style.top=(innerHeight-720*scale)/2+'px';}
addEventListener('resize',fit);fit();
if(!window.obsstudio)document.body.classList.add('editable');
const serverNow=()=>Date.now()+clockOffset;
const escapeHtml=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
function faceHtml(player){
  const first=escapeHtml(Array.from(player?.name||'？')[0]||'？');
  return player?.face?`${first}<img src="/api/avatar?url=${encodeURIComponent(player.face)}" alt="" data-face>`:first;
}

// ---- 音效（合成在 sound.js）。控制台预览可以在控制台里一键静音，免得和直播画面叠着响 ----
const previewMuteKey='roulette-preview-muted';
function isMuted(){if(params.has('mute'))return true;if(!params.has('preview'))return false;try{return localStorage.getItem(previewMuteKey)==='1';}catch{return false;}}
function sound(kind,delay=0,opts){if(!isMuted())window.RouletteSound?.play(kind,delay,opts);}
// 控制台调音量时的「试听」：拖动滑块马上按新音量放一声枪响（含吉他），预览静音时也照放
window.rouletteTrySound=({effects,music}={})=>{const s=window.RouletteSound;if(!s)return;s.setVolume({effects,music});s.unlock();s.play('bang');};
// 页面有 CSP，不能写 onerror 属性：头像加载失败统一在这里移除，露出名字首字
addEventListener('error',event=>{if(event.target?.matches?.('img[data-face]'))event.target.remove();},true);
addEventListener('pointerdown',()=>window.RouletteSound?.unlock());
// 控制台预览：父页面一有点击就顺手解锁这里的声音（浏览器要求先有用户操作才能出声）
// 挂在父页面上的监听必须在预览卸载时摘掉，否则父页面一直引用这个预览，整页（图片、声音）都释放不掉。
try{if(parent!==window){const unlock=()=>window.RouletteSound?.unlock();parent.addEventListener('pointerdown',unlock,true);addEventListener('pagehide',()=>{try{parent.removeEventListener('pointerdown',unlock,true);}catch{}},{once:true});}}catch{}

// ---- 弹巢：第 0 格在正上方（击锤下面），顺时针往下打 ----
// 8 格以内：经典左轮，一圈膛室 + 凹槽。
// 再多：一圈圈的弹鼓。格子尽量大；少用一圈格子也小不了多少（不到 15%）时就少用一圈，尽量像左轮。
// 每圈按周长分格子（间距差不多），从外圈往里打，每圈都从正上方开始。
function cylinderLayout(n){
  if(n<=8){const R=n<=6?86:90,hole=Math.min(34,R*Math.sin(Math.PI/n)-8);return {classic:true,hub:26,spin:720,slots:Array.from({length:n},(_,i)=>({R,angle:i*360/n,turn:i*360/n,rim:hole+5,hole,stroke:2}))};}
  const OUTER=146,HUB=n>40?13:20;
  // 最多用 k 圈时，格子最大能多大
  function fit(k){
    for(let o=32;o>=3;o-=.25){
      const gap=Math.max(2.5,o*.22),pitch=2*o+gap,rings=[];
      for(let R=OUTER-o;R-o>=HUB+3&&rings.length<k;R-=pitch)rings.push({R,cap:Math.floor(2*Math.PI*R/pitch)});
      let used=[],sum=0;for(const r of rings){used.push(r);sum+=r.cap;if(sum>=n)break;}
      if(sum>=n)return {o,rings:used,sum};
    }
    return null;
  }
  const fits=[1,2,3,4,5,6,7,8].map(fit).filter(Boolean),best=Math.max(...fits.map(f=>f.o));
  const {o,rings,sum}=fits.find(f=>f.o>=best*.85);
  // 每圈分几格：按容量比例，余数给小数部分最大的几圈
  const share=rings.map(r=>n*r.cap/sum),counts=share.map(Math.floor);
  let left=n-counts.reduce((a,b)=>a+b,0);
  for(const i of share.map((_,i)=>i).sort((a,b)=>share[b]%1-share[a]%1))if(left>0&&counts[i]<rings[i].cap){counts[i]++;left--;}
  const slots=[];
  rings.forEach((ring,k)=>{for(let j=0;j<counts[k];j++){const angle=j*360/counts[k];slots.push({R:ring.R,angle,turn:k*360+angle,rim:o,hole:o*.78,stroke:Math.max(1,o*.07)});}});
  return {classic:false,hub:HUB,spin:360*(rings.length+1),slots,grooves:rings.slice(1).map((r,k)=>(r.R+rings[k].R)/2)};
}
let layout=cylinderLayout(7);
function buildCylinder(n){
  cylinderSize=n;layout=cylinderLayout(n);
  const pos=s=>{const a=s.angle*Math.PI/180;return [(s.R*Math.sin(a)).toFixed(1),(-s.R*Math.cos(a)).toFixed(1)];};
  const chambers=layout.slots.map((s,i)=>{const [x,y]=pos(s);return `<g class="chamber-slot" data-index="${i}" transform="translate(${x} ${y})"><circle r="${s.rim.toFixed(1)}" fill="#1b1714" stroke="#8d8378" stroke-width="${s.stroke.toFixed(1)}"/><circle class="chamber" r="${s.hole.toFixed(1)}" fill="#050403"/><circle class="primer" r="${(s.hole*.42).toFixed(1)}" fill="none"/></g>`;}).join('');
  // 左轮：膛室之间的凹槽；弹鼓：外圈一道边、圈和圈之间一道浅槽
  const flutes=layout.classic?Array.from({length:n},(_,i)=>{const d=(i+.5)*360/n,a=d*Math.PI/180,x=(138*Math.sin(a)).toFixed(1),y=(-138*Math.cos(a)).toFixed(1);return `<ellipse cx="${x}" cy="${y}" rx="9" ry="20" transform="rotate(${d} ${x} ${y})" fill="#23201d"/>`;}).join('')+'<circle r="128" fill="none" stroke="#00000044" stroke-width="2"/>'
    :'<circle r="147" fill="none" stroke="#00000055" stroke-width="3"/>'+layout.grooves.map(r=>`<circle r="${r.toFixed(1)}" fill="none" stroke="#00000038" stroke-width="2"/>`).join('');
  const hub=layout.hub;
  $('#cylinder').innerHTML=`<defs><radialGradient id="steel" cx="35%" cy="30%"><stop offset="0" stop-color="#d9d4cc"/><stop offset=".45" stop-color="#8b847b"/><stop offset="1" stop-color="#3c3733"/></radialGradient><radialGradient id="brass" cx="35%" cy="35%"><stop offset="0" stop-color="#fff1b8"/><stop offset=".5" stop-color="#d4a137"/><stop offset="1" stop-color="#7a5514"/></radialGradient></defs><g class="wheel${layout.classic?'':' drum'}"><circle r="150" fill="url(#steel)" stroke="#2a2520" stroke-width="4"/>${flutes}${chambers}<circle r="${hub}" fill="#2e2a26" stroke="#9c958b" stroke-width="3"/><circle r="${(hub*.35).toFixed(1)}" fill="#11100e"/></g>`;
}
function paintCylinder(view){
  // 按这一局真正装的弹巢画（打到一半改了设置，下一局才变）
  const r=game.round,n=r?.cylinder?.length||game.config.chambers;
  if(cylinderSize!==n)buildCylinder(n);
  const wheel=$('#cylinder .wheel'),shot=view.shot,animating=view.mode!=='idle'&&!!shot;
  // 这次开枪打出去的几格，以及动画演到了第几格（转弹巢时一格都还没揭晓）
  const volley=animating?volleyOf(shot):[],shown=view.mode==='spin'?0:view.pull+1;
  // 每开一次枪整个弹巢多转几圈（弹鼓圈数多，多转几圈，免得换圈、重新装弹时倒着转）
  const turns=-layout.spin*(r?.shots[0]?.number||0);
  // 转弹巢/连开/揭晓：正在开的那一格停在击锤下；本轮结束停在中弹那格；平时停在下一枪的那一格
  const top=animating?volley[Math.max(0,shown-1)]:shot&&game.phase==='finished'?shot.chamber:r?r.position%n:0;
  wheel.classList.toggle('idle',!r||game.phase==='enrolling');
  wheel.classList.toggle('stepping',view.mode==='pull'||view.mode==='reveal');
  wheel.style.transform=!r||game.phase==='enrolling'?'':`rotate(${turns-(layout.slots[top]?.turn||0)}deg)`;
  for(const slot of $('#cylinder').querySelectorAll('.chamber-slot')){
    const i=Number(slot.dataset.index),vi=volley.indexOf(i);
    let kind=r?.cylinder[i]||'unknown';
    if(animating){
      // 连开还没演到的格子、本轮结束才揭晓的其他子弹：动画演完前都先别露出来
      if(vi>=0)kind=vi>=shown?'unknown':vi===volley.length-1&&shot.hit?'live':'spent';
      else if(kind==='live'||kind==='empty')kind='unknown';
    }
    const current=animating&&shown>0&&vi===shown-1;
    const chamber=slot.querySelector('.chamber'),primer=slot.querySelector('.primer');
    // 打过的空膛：灰；中弹那一格：铜弹壳；本轮结束后揭晓：没打出去的实弹也露出来
    chamber.setAttribute('fill',current?(kind==='live'?'url(#brass)':'#4a443e'):kind==='spent'?'#3a3530':kind==='live'?'url(#brass)':'#050403');
    primer.setAttribute('fill',kind==='live'?'#8a6a2a':'none');
    primer.setAttribute('stroke',current&&kind==='live'?'#3a2a0a':'none');
    slot.querySelector('circle').setAttribute('stroke',current?(kind==='live'?'#ff5a3c':'#f2c46b'):'#8d8378');
  }
  $('#cylinder').classList.toggle('clickable',hostCanFire(view));
}
const hostCanFire=view=>game.phase==='running'&&view.mode==='idle'&&!pending&&serverNow()>=(game.round?.next_shot_at||0);
const volleyOf=shot=>shot.chambers||[shot.chamber];
// 连开时每一下隔多久：连开的枪数多就快一些（服务器按枪数算好存在这一枪里）
const pullOf=shot=>shot.pull_ms||game.pull_ms||0;
// 一次开枪的动画总长：转弹巢 + 连开时中间每一下 + 揭晓
const holdOf=shot=>(shot.hit?game.hit_gap_ms:game.shot_gap_ms)+(volleyOf(shot).length-1)*pullOf(shot);
const percent=p=>p>=1?'必中':Math.round(p*100)+'%';
// 剩 left 格、里面 live 发子弹，连开 n 枪至少中一发的概率（和服务器算法一样）
function volleyRisk(live,left,n){let safe=1;for(let i=0;i<n;i++)safe*=Math.max(0,left-live-i)/(left-i);return 1-safe;}

// 现在画面该演哪一段：先转弹巢 → 连开时一下一下咔嗒（pull）→ 最后一下揭晓结果；演完才轮到下一位
function currentView(){
  const shot=game.round?.shots[0];
  if(shot){
    const age=serverNow()-shot.time,pulls=volleyOf(shot).length;
    if(age<SPIN_MS)return {mode:'spin',shot,pull:-1};
    const k=Math.floor((age-SPIN_MS)/(pullOf(shot)||1));
    if(k<pulls-1)return {mode:'pull',shot,pull:k};
    if(age<holdOf(shot))return {mode:'reveal',shot,pull:pulls-1};
  }
  return {mode:'idle',shot,pull:-1};
}
const byId=id=>game.players.find(p=>p.id===id);
function shooterOf(shot){return {...shot,...(byId(shot.id)||{})};}

function setPoster(player,{stamp='',stampClass='',dead=false,note='DEAD OR ALIVE',sub='西部轮盘'}={}){
  const character=player?.character||CHARACTERS[Math.floor(serverNow()/4000)%CHARACTERS.length];
  const img=$('#poster-image'),src=IMAGE(character);
  if(img.getAttribute('src')!==src)img.src=src;img.style.objectPosition=FOCUS[character];
  const faceKey=JSON.stringify([player?.id,player?.face,player?.name]);
  if($('#poster-avatar').dataset.key!==faceKey){$('#poster-avatar').dataset.key=faceKey;$('#poster-avatar').innerHTML=player?faceHtml(player):'？';}
  $('#poster-name').textContent=player?(player.id===game.host_id?'👑 ':'')+player.name:'等待牛仔入场';$('#poster-note').textContent=note;$('#poster-sub').textContent=sub;
  $('#poster').classList.toggle('dead',dead);$('#bullet-hole').hidden=!dead;
  const el=$('#poster-stamp'),key=stamp+stampClass;
  if(el.dataset.key!==key){el.dataset.key=key;el.hidden=!stamp;el.textContent=stamp;el.className='stamp '+stampClass;}
}
function setStatus(main,sub=''){$('#status').hidden=false;$('#status-main').textContent=main;$('#status-sub').innerHTML=sub;}
// 轮到谁时的口令提示；他这局还能跳过（而且有人能接）就把跳过口令也写上
function fireKey(player){
  const c=game.config,k=escapeHtml(c.fire_keyword),used=game.round?.skips?.[player?.id]||0,others=game.players.filter(p=>p.status==='alive'&&p.id!==player?.id).length;
  return `弹幕发 <b>${k}</b> 开一枪 · <b>${k}3</b> 连开 3 枪`+(c.skips>used&&others?` · <b>${escapeHtml(c.skip_keyword)}</b> 让给下一位`:'');
}
// 刚有人跳过（2.5 秒内，而且在最近一枪之后）
function freshSkip(view){
  const r=game.round,skip=r?.last_skip;
  return game.phase==='running'&&view.mode==='idle'&&skip&&serverNow()-skip.time<2500&&skip.time>(r.shots[0]?.time||0)&&skip.time>(r.rules_changed_at||0)?skip:null;
}
// 主播刚在游戏中改了弹巢/子弹/玩法（2.5 秒内，而且之后没人开枪、跳过）：这局重新装弹了
function freshReload(view){
  const r=game.round,at=r?.rules_changed_at;
  return ['running','paused'].includes(game.phase)&&view.mode==='idle'&&at&&serverNow()-at<2500&&at>(r.shots[0]?.time||0)&&at>(r.last_skip?.time||0)?at:null;
}

function render(){
  if(!game)return;
  const view=currentView(),r=game.round,c=game.config,phase=game.phase;
  const rules=phase!=='enrolling'&&r?.rules?r.rules:c;
  // 每一下的特效只放一次：转弹巢、连开的每一下咔嗒、最后揭晓 砰/咔嗒
  const key=view.shot?`${view.shot.number}:${view.mode}:${view.pull}`:'',skip=freshSkip(view),reload=freshReload(view);
  // 重新装弹：上膛声 + 喊一声「装弹」，只放一次
  if(reload&&seenReload!==reload){
    seenReload=reload;sound('cock');
    const bang=$('#bang');bang.hidden=false;bang.className='skip';bang.textContent='装弹';void bang.offsetWidth;bang.classList.add('show');
  }
  // 跳过：喊一声「跳过」+ 嗖的一声，只放一次
  if(skip&&seenSkip!==skip.time){
    seenSkip=skip.time;sound('skip');
    const bang=$('#bang');bang.hidden=false;bang.className='skip';bang.textContent='跳过';void bang.offsetWidth;bang.classList.add('show');
  }
  // 枪声按音频时钟一次排好：转弹巢声马上响，连开的每一下、最后的砰/咔嗒都精确排在对应时刻。
  // 不靠画面刷新触发，页面在后台（定时器被降速）时也不会漏掉枪声。
  if(view.shot&&view.mode!=='idle'&&soundShot!==view.shot.number){
    const shot=view.shot,pulls=volleyOf(shot).length;soundShot=shot.number;
    if(view.mode==='spin')sound('spin');
    for(let i=0;i<pulls;i++){
      const at=(shot.time+SPIN_MS+i*pullOf(shot)-serverNow())/1000,last=i===pulls-1;
      if(!last&&at<-.3)continue;// 中途才打开画面：已经过去的那几下空枪不补
      sound(last?(shot.hit?'bang':'click'):'dry',Math.max(0,at),{step:i,total:shot.count||pulls,brave:last&&!shot.hit&&pulls>=3});
    }
  }
  if(key!==stageKey){
    stageKey=key;
    if(view.mode==='idle'&&game.phase==='running'&&r?.shots.length)sound('turn');
    if(view.mode==='idle'&&game.phase==='finished'&&r?.winner_id)sound('win');
    if(view.mode==='reveal'||view.mode==='pull'){
      const hit=view.mode==='reveal'&&view.shot.hit,bang=$('#bang');
      bang.hidden=false;bang.className=hit?'':view.mode==='pull'?'miss pull':'miss';bang.textContent=hit?'砰！':'咔嗒';void bang.offsetWidth;bang.classList.add('show');
      if(hit){$('#flash').classList.remove('go');void $('#flash').offsetWidth;$('#flash').classList.add('go');stage.classList.remove('shake');void stage.offsetWidth;stage.classList.add('shake');}
    }
  }
  if(view.mode!=='reveal'&&view.mode!=='pull'&&!skip&&!reload)$('#bang').hidden=true;
  // 这一局一共扣了几下扳机（连开算好几下）
  // 正在演的那次连开，只算已经演到的几下，免得数字先剧透
  const unseen=view.mode==='idle'||!view.shot?0:volleyOf(view.shot).length-(view.mode==='spin'?0:view.pull+1);
  const pulled=(r?.shots||[]).reduce((sum,x)=>sum+volleyOf(x).length,0)-unseen,roundLabel=`第 ${r?.number||1} 局`;
  if(phase==='enrolling'){
    const last=game.players.at(-1);
    setPoster(last,{note:last?'新牛仔入场':'DEAD OR ALIVE',sub:'招募中'});
    setStatus(`弹幕发「${c.keyword}」加入对决`,game.players.length?`已有 <b>${game.players.length}</b> 位牛仔 · 等主播开局`:'还没有人报名');
  }else if(view.mode==='spin'){
    const p=shooterOf(view.shot),n=view.shot.count||1;
    setPoster(p,{note:n>1?`连开 ${n} 枪……`:'扣动扳机……',sub:n>1?`赌命 ${percent(view.shot.risk)}`:roundLabel});
    setStatus(n>1?`${p.name} 要连开 ${n} 枪！`:`${p.name} 扣动扳机`,view.shot.auto?'超时，替他扣了扳机……':n>1?`中弹概率 <b>${percent(view.shot.risk)}</b> · 弹巢转动中……`:'弹巢转动中……');
  }else if(view.mode==='pull'){
    const p=shooterOf(view.shot),n=view.shot.count,k=view.pull+1;
    setPoster(p,{note:`第 ${k} 枪 · 空膛`,sub:`连开 ${n} 枪`});
    setStatus(`咔嗒！第 ${k} 枪是空膛`,`还剩 <b>${n-k}</b> 枪……`);
  }else if(view.mode==='reveal'){
    const p=shooterOf(view.shot),n=view.shot.count||1,k=volleyOf(view.shot).length;
    if(view.shot.hit){setPoster(p,{stamp:'中弹',dead:true,note:'BANG!',sub:n>1?`连开 ${n} 枪`:roundLabel});setStatus(n>1?`砰！${p.name} 第 ${k} 枪中弹`:`砰！${p.name} 中弹了`,n>1&&k<n?`连开 ${n} 枪，没撑过第 ${k} 枪`:'');}
    else{setPoster(p,{stamp:'安全',stampClass:'safe',note:n>1?`连开 ${n} 枪全空`:'活下来了',sub:n>1?`连开 ${n} 枪`:roundLabel});setStatus(n>1?`${n} 枪全是空膛！`:'咔嗒！是空膛',`${escapeHtml(p.name)} ${n>1?'胆子真大，':''}活下来了`);}
  }else if(phase==='finished'){
    // 一局结束：倒数自动开下一局，随时能报名
    const next=r.next_round_at?Math.max(0,Math.ceil((r.next_round_at-serverNow())/1000)):null;
    const sub=(next!==null?`下一局 <b>${next}</b> 秒后开始`:'等主播开下一局')+` · 弹幕发「${escapeHtml(c.keyword)}」加入`;
    if(r.winner_id){const w=byId(r.winner_id);setPoster(w,{stamp:'幸存',stampClass:'win',note:'最后的幸存者',sub:`第 ${r.number||1} 局结束`});setStatus(`最后的幸存者：${w?.name||''}`,sub);}
    else{const s=r.shots.find(s=>s.hit),p=s&&shooterOf(s);setPoster(p,{stamp:'中弹',dead:true,note:'本局出局',sub:`第 ${r.number||1} 局结束`});setStatus(`${p?.name||''} 中弹 · 本局结束`,sub);}
  }else{
    const p=byId(r.turn_id);
    setPoster(p,{note:'轮到你了',sub:r.shots.length?roundLabel:`${roundLabel} · 第一个开枪`});
    if(reload){
      setPoster(p,{note:'轮到你了',sub:'重新装弹'});
      setStatus('重新装弹！',`弹巢换成 <b>${rules.chambers}</b> 格 · <b>${rules.bullets}</b> 发子弹${rules.mode==='elimination'?' · 淘汰赛':''} · 从第一格开始`);
    }else if(skip){
      setPoster(p,{note:'轮到你了',sub:skip.host?`${skip.name} 被跳过`:`${skip.name} 把这一枪让给你`});
      setStatus(skip.host?`跳过 ${skip.name}`:`${skip.name} 跳过了！`,`轮到 <b>${escapeHtml(p?.name||'下一位')}</b> · 弹巢没转，这一枪的风险留给你`);
    }else setStatus(`轮到 ${p?.name||'下一位'}`,(r.shots.length?'':'顺序已重新洗牌 · ')+fireKey(p));
  }
  // 倒计时条：一局结束后自动开下一局
  const nextFuse=phase==='finished'&&view.mode==='idle'&&r?.next_round_at;
  $('#fuse').hidden=!nextFuse;$('#fuse').classList.toggle('next',!!nextFuse);
  if(nextFuse){const total=c.auto_next_seconds*1000||1,left=Math.max(0,r.next_round_at-serverNow());$('#fuse-bar').style.transform=`scaleX(${Math.min(1,left/total)})`;}
  $('#paused').hidden=phase!=='paused';
  const alive=game.players.filter(p=>p.status==='alive').length,playing=game.players.filter(p=>p.status!=='waiting').length;
  $('#meta').hidden=phase==='finished'&&view.mode==='idle'&&game.leaderboard?.length;
  $('#meta').innerHTML=(r?.number?`<span>第<b>${r.number}</b>局</span>`:'')+`<span>弹巢<b>${rules.chambers}</b></span><span>实弹<b>${rules.bullets}</b></span><span>已开<b>${pulled}</b>枪</span>`+(rules.mode==='elimination'&&phase!=='enrolling'?`<span>存活<b>${alive}</b>/${playing}</span>`:'')+(rules.mode==='elimination'?'<span>淘汰赛</span>':'');
  renderOdds(view);
  renderBoard(view);
  paintCylinder(view);
  renderQueue(view);
}
// ---- 紧张感：这一枪的中弹概率 + 连开几枪的风险 + 心跳（概率越高跳得越快越响）+ 画面四周泛红 ----
let lastOdds=null,nextBeat=0,pipStamp='';
function renderOdds(view){
  const r=game.round,running=['running','paused'].includes(game.phase),shot=view.shot;
  if(running&&view.mode==='idle'&&r?.odds)lastOdds=r.odds;
  // 连开几枪：动画期间显示这次连开的总风险，下面一排小圆点一下一下亮
  const volley=view.mode!=='idle'&&shot&&(shot.count||1)>1;
  // 转弹巢时继续显示「这一枪」的概率（服务器那边已经算到下一枪了）
  const odds=volley?null:running&&view.mode==='idle'?r?.odds:view.mode==='spin'?lastOdds:null;
  const el=$('#odds');el.hidden=!odds&&!volley;
  const p=volley?shot.risk:odds?odds.live/odds.left:0;
  stage.style.setProperty('--danger',odds&&view.mode==='idle'&&game.phase==='running'||view.mode==='pull'?(Math.max(0,p-.15)*.9).toFixed(2):'0');
  if(!odds&&!volley){nextBeat=0;return;}
  el.className='odds '+(p>=1?'max':p>=.5?'high':p>=.25?'mid':'low')+(view.mode==='spin'?' spinning':'');
  $('#odds-label').textContent=volley?`连开 ${shot.count} 枪中弹概率`:'这一枪中弹概率';
  $('#odds-pct').textContent=percent(p);
  $('#odds-detail').textContent=volley?(view.mode==='reveal'?(shot.hit?`第 ${volleyOf(shot).length} 枪中弹`:'全部空膛！'):view.mode==='spin'?'弹巢转动中……':`已经空了 ${view.pull+1} 枪`+(shot.count>12?` · 共 ${shot.count} 枪`:'')):p>=1?'最后一格，躲不掉了':`${odds.live} 发子弹 · 剩 ${odds.left} 格`;
  $('#odds-bar').style.transform=`scaleX(${Math.max(.04,p)})`;
  // 小圆点：灰 = 空膛，红 = 中弹，金框 = 正在开，暗 = 中弹后没开的
  // 连开超过 12 枪圆点变小，超过 40 枪就不画圆点了（下面的文字照样数着）
  const shown=view.mode==='spin'?0:view.pull+1,pulls=volley?volleyOf(shot).length:0,showPips=volley&&shot.count<=40;
  const pips=showPips?Array.from({length:shot.count},(_,i)=>i>=pulls?(shown>=pulls?'skip':''):i<shown?(i===pulls-1&&shot.hit?'hit':'empty'):'').map((cls,i)=>`<i class="${cls}${i===shown-1?' now':''}"></i>`).join(''):'';
  if(pips!==pipStamp){pipStamp=pips;$('#odds-pips').innerHTML=pips;}
  $('#odds-pips').hidden=!showPips;$('#odds-pips').classList.toggle('dense',showPips&&shot.count>12);
  // 平时：列出连开几枪各是多少风险，提醒观众可以赌一把（弹巢格子多就列大一点的枪数）
  const picks=!odds?[]:odds.left<=12?[2,3,4]:odds.left<=30?[2,5,10]:[5,10,20];
  const table=!volley&&odds&&view.mode==='idle'?picks.filter(n=>n<=odds.left).map(n=>`<span>${n}枪 <b>${percent(volleyRisk(odds.live,odds.left,n))}</b></span>`).join(''):'';
  $('#odds-volley').hidden=!table;if($('#odds-volley').dataset.key!==table){$('#odds-volley').dataset.key=table;$('#odds-volley').innerHTML=table?'<small>连开</small>'+table:'';}
  if(volley){nextBeat=0;return;}
  // 心跳：概率 20% 以上才开始，从每 1.1 秒一下到每 0.35 秒一下
  if(game.phase!=='running'||view.mode!=='idle'||p<.2){nextBeat=0;return;}
  const now=performance.now();
  if(now>=nextBeat){
    sound('beat',0,{level:p});
    el.classList.remove('beat');void el.offsetWidth;el.classList.add('beat');
    nextBeat=now+Math.max(350,1250-900*p);
  }
}
// ---- 最强幸存者榜：一局结束时显示前 5 名 ----
let boardStamp='';
function renderBoard(view){
  const list=game.leaderboard||[],show=game.phase==='finished'&&view.mode==='idle'&&list.length>0;
  $('#board').hidden=!show;if(!show)return;
  const top=list.slice(0,5),stamp=JSON.stringify(top);
  if(stamp===boardStamp)return;boardStamp=stamp;
  $('#board-list').innerHTML=top.map((x,i)=>`<li><span class="b-rank">${['🥇','🥈','🥉'][i]||i+1}</span><span class="b-face">${faceHtml(x)}</span><span class="b-name">${escapeHtml(x.name)}</span><span class="b-score">存活 <b>${x.survived}</b>/${x.played}</span></li>`).join('');
}
function renderQueue(view){
  const players=game.players,r=game.round,now=serverNow();
  const turnId=view.mode==='idle'?r?.turn_id:view.shot?.id;
  // 正在转弹巢/连开的人，揭晓前不标中弹
  const deadIds=new Set(players.filter(p=>p.status==='dead'&&!((view.mode==='spin'||view.mode==='pull')&&p.id===view.shot?.id)).map(p=>p.id));
  // 单人模式：中弹的那位在揭晓后也标成中弹
  if((r?.rules||game.config).mode==='single'&&game.phase==='finished'&&view.mode==='idle')for(const id of r.loser_ids)deadIds.add(id);
  const MAX=9,turnIndex=Math.max(0,players.findIndex(p=>p.id===turnId));
  let start=0;if(players.length>MAX)start=Math.min(Math.max(0,turnIndex-3),players.length-MAX+1);
  const shown=players.slice(start,start+(players.length>MAX?MAX-1:MAX));
  const stamp=JSON.stringify([shown.map(p=>[p.id,p.face,p.name,p.character,p.status,deadIds.has(p.id),p.message&&now-p.message.time<6000?p.message.sequence:0]),turnId,start,players.length,game.host_id,shuffledAt]);
  if(stamp===queueStamp)return;queueStamp=stamp;
  // 新一局刚洗完牌：卡片一张张发出来
  $('#queue').classList.toggle('dealt',performance.now()-shuffledAt<1500);
  $('#queue').innerHTML=shown.map((p,i)=>{
    const m=p.message&&now-p.message.time<6000?p.message:null,note={turn:'未轮到你',dead:'已出局',wait:'等动画演完',waiting:'下局再上',noskip:game.config.skips?'跳过次数用完了':'这局不能跳过',alone:'没人能接',fire:'',skip:'',chat:''}[m?.kind]||'';
    return `<li class="${p.id===turnId?'turn':''} ${deadIds.has(p.id)?'dead':''} ${p.status==='waiting'?'waiting':''} ${p.id===game.host_id?'host':''}" title="${escapeHtml(p.name)}"><span class="q-no">${start+i+1}</span><div class="q-photo"><img class="look-${p.character}" src="${IMAGE(p.character)}" alt=""></div><div class="q-face">${faceHtml(p)}</div><span class="q-name">${escapeHtml(p.name)}</span>${m?`<span class="q-msg ${m.kind}">${escapeHtml(m.text)}${note?' · '+note:''}</span>`:''}</li>`;
  }).join('')+(players.length>start+shown.length?`<li class="more">+${players.length-start-shown.length}</li>`:'')||'';
}
function cue(prev,next){
  if(!prev||seenShot===null)return;
  if(next.players.length>prev.players.length)sound('join');
  // 新的一局（手动开局或倒数结束自动开）：洗牌声 + 上膛，名单卡片重新发一遍
  if(next.phase==='running'&&next.round?.number&&next.round.number!==prev.round?.number){sound('start');shuffledAt=performance.now();}
}
function update(next){
  // 控制台「直播画面声音」的两个音量，先设好再放这次的声音
  window.RouletteSound?.setVolume({effects:(next.config.effects_volume??100)/100,music:(next.config.music_volume??100)/100});
  cue(game,next);
  game=next;clockOffset=next.now-Date.now();
  // 刚打开画面时，已经演完的那一枪不再重放
  const shot=next.round?.shots[0];
  if(seenShot===null){seenShot=shot?.number||0;if(shot&&serverNow()-shot.time>=holdOf(shot))stageKey=`${shot.number}:idle:-1`;}
  render();
}
// 主播在画面上点弹巢 = 替当前轮到的人扣扳机（OBS 里点不到，只在网页里能点）
$('#cylinder').addEventListener('click',async()=>{
  if(!game||!hostCanFire(currentView())||!document.body.classList.contains('editable'))return;
  pending=true;
  try{
    const response=await fetch('/api/roulette/action',{method:'POST',headers:{'Content-Type':'application/json','X-Luobo-Platform':game.platform},body:JSON.stringify({action:'fire'})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'操作失败');update(data.state);
  }catch(error){notice(error.message);}
  finally{pending=false;}
});
function notice(text){const el=$('#connection');el.textContent=text;el.hidden=false;clearTimeout(notice.timer);notice.timer=setTimeout(()=>{el.hidden=true;},2500);}
const source=new LuoboEvents('/api/events?roulette=1');
source.addEventListener('roulette',event=>update(JSON.parse(event.data)));
source.onopen=()=>$('#connection').hidden=true;
source.onerror=()=>{$('#connection').textContent='连接中断，正在重连…';$('#connection').hidden=false;};
// 后台也照常刷新（浏览器会把后台定时器降到每秒一次，动画慢一点没关系，枪声已经按音频时钟排好）
setInterval(()=>{if(game)render();},200);
