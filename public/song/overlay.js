// 点歌台画面：订阅 song-request，画「正在唱」和排队列表；放不下就把列表复制一份循环往上滚。
// ?preview=1：控制台里的预览，透明时铺棋盘格、不透明时铺灰底，看得出效果。
const params=new URLSearchParams(location.search),preview=params.has('preview');
const $=selector=>document.querySelector(selector);
const board=$('#board'),list=$('#list'),win=$('#win');
const STAR='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.7 6.3.9-4.55 4.45 1.07 6.25L12 17.15 6.38 20.1l1.07-6.25L2.9 9.4l6.3-.9z" fill="#EF9F27" stroke="#BA7517" stroke-width="1" stroke-linejoin="round"/></svg>';
const NOTE='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5.5l11-2V16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><circle cx="6.5" cy="18" r="3" fill="currentColor"/><circle cx="17.5" cy="16" r="3" fill="currentColor"/></svg>';
let game=null,lastToast=0,layoutKey='';
// CD 唱片机：bars 是 12 根频谱条；heardAt = 上次听到声音的时间；peak 用来把音量自动放大到看得出跳动
const BAR_COUNT=12,cd=$('#cd'),bars=$('#bars');
bars.append(...Array.from({length:BAR_COUNT},()=>document.createElement('i')));
let heardAt=0,audioAt=0,peak=.2;

function text(el,value){el.textContent=value;return el;}
function mark(style,index,song){
  const el=document.createElement('span');el.className='mark';
  if(style==='carrot')el.textContent=String(index+1);
  else if(style==='bunny'){
    // 有头像就放头像（经本机 /api/avatar 代取），取不到再退回名字的第一个字
    const first=Array.from(song.user||'？')[0]||'？';
    if(song.face){const img=document.createElement('img');img.alt='';img.dataset.face=first;img.src=`/api/avatar?url=${encodeURIComponent(song.face)}`;el.classList.add('photo');el.append(img);}
    else el.textContent=first;
  }
  else el.innerHTML=style==='cloud'?STAR:NOTE;
  return el;
}
function row(style,song,index){
  const li=document.createElement('li');li.className='row';
  li.append(mark(style,index,song),text(document.createElement('span'),song.song),text(document.createElement('span'),song.user));
  li.children[1].className='song';li.children[2].className='who';
  return li;
}
function render(){
  if(!game)return;
  const c=game.config,style=c.style;
  board.className=`style-${style} ${c.transparent?'see':'solid'}`;
  document.documentElement.style.setProperty('--scale',String((c.font_scale||100)/100));
  // 每块的字体（空 = 跟风格）
  window.LuoboFonts?.apply(board,'font',c.fonts||{});
  for(const [key,prop,attr] of [['text_color','--text-color','text'],['sub_color','--sub-color','sub']]){
    if(c[key]){board.style.setProperty(prop,c[key]);board.dataset[attr]='';}else{board.style.removeProperty(prop);delete board.dataset[attr];}
  }
  if(!pending)layout=c.layout||{};applyLayout();
  document.body.classList.toggle('preview',preview);
  document.body.classList.toggle('see',c.transparent);document.body.classList.toggle('live',!c.transparent);
  $('#title').textContent=c.title;
  $('#tip').textContent=`弹幕发「${c.keyword} 歌名」`;
  document.title=`${c.title} · 小萝卜`;
  const now=$('#now');
  now.classList.toggle('empty',!game.current);
  $('#now-song').textContent=game.current?game.current.song:'还没开始唱';
  $('#now-user').textContent=game.current?game.current.user:'';
  renderCd();
  renderGoal();
  $('#count').textContent=game.songs.length?`排队 ${game.songs.length} 首`:'';
  const key=JSON.stringify([style,game.songs.map(s=>[s.id,s.song,s.user,s.face||''])]);
  if(key!==layoutKey){layoutKey=key;fill();}
  const add=game.log.find(item=>item.kind==='add');
  if(add&&add.time>lastToast){
    if(lastToast)toast(add.text.replace(/，排第\d+首$/,''));
    lastToast=add.time;
  }
}
// 列表放得下就静止；放不下就再接一份同样的列表，整体往上滚一半（无缝循环），速度按歌数算
function fill(){
  const style=game.config.style;
  list.classList.remove('rolling');list.style.animationDuration='';list.replaceChildren();
  if(!game.songs.length){const empty=document.createElement('li');empty.className='empty-row';empty.textContent=`排队空空的，快来${game.config.keyword}吧`;list.append(empty);return;}
  game.songs.forEach((song,i)=>list.append(row(style,song,i)));
  requestAnimationFrame(()=>{
    if(list.scrollHeight<=win.clientHeight+2)return;
    game.songs.forEach((song,i)=>list.append(row(style,song,i)));
    list.style.animationDuration=`${Math.max(8,game.songs.length*2.2)}s`;
    list.classList.add('rolling');
  });
}
// 连唱进度：「100首连唱 23/100」+ 进度条；数字变了跳一下，唱满了变成完成的样子
let goalShown=-1;
function renderGoal(){
  const c=game.config,el=$('#goal');
  el.hidden=!c.goal;if(!c.goal){goalShown=-1;return;}
  const count=game.goal_count||0,target=c.goal_target||100;
  $('#goal-title').textContent=c.goal_title||`${target}首连唱`;
  $('#goal-count').textContent=String(count);
  $('#goal-target').textContent=`/${target}`;
  el.style.setProperty('--p',String(Math.min(1,count/target)));
  el.classList.toggle('done',count>=target);
  if(goalShown>=0&&count!==goalShown){el.classList.remove('bump');void el.offsetWidth;el.classList.add('bump');}
  goalShown=count;
}
function renderCd(){
  const c=game.config,p=game.player||{},t=p.track;
  cd.hidden=!c.cd;if(!c.cd)return;
  const now=Date.now(),sound=now-heardAt<1500,frames=now-audioAt<3000;
  // 选定了音源：只有它在放才转（电脑声音是整体录的，别的软件出声不算）
  cd.classList.toggle('on',c.source?!!t?.playing:sound||!!t?.playing);
  // 没收到声音数据：播放器说在放就让频谱条自己跳
  cd.classList.toggle('fake',!frames);
  const cover=$('#cd-cover'),src=t?.cover?`/api/song/cover/${t.cover}`:'';
  if(cover.dataset.src!==src){cover.dataset.src=src;cover.hidden=true;cd.classList.remove('has-cover');if(src)cover.src=src;else cover.removeAttribute('src');}
  $('#cd-title').textContent=t?t.title:c.source?`等「${c.source_name||'播放器'}」放歌…`:sound?'♪ 音乐中…':'等音乐响起来…';
  $('#cd-app').textContent=t?[t.artist,t.app].filter(Boolean).join(' · ')||'电脑在放':'电脑在放';
}
// 电脑声音一帧（大约每秒 12 次）：频谱条按最近的最大值自动缩放
function audio(frame){
  if(!frame){audioAt=0;heardAt=0;for(const bar of bars.children)bar.style.transform='';if(game)renderCd();return;}
  // 选定了音源但它没在放：频谱条趴着（别的软件的声音不算）
  const muted=!!game?.config.source&&!game.player?.track?.playing;
  const values=muted?[]:Array.isArray(frame.bands)?frame.bands:[];
  const top=Math.max(0,...values);
  audioAt=Date.now();if(!muted&&(top>.04||frame.level>.02))heardAt=audioAt;
  peak=Math.max(.15,peak*.985,top);
  Array.from(bars.children).forEach((bar,i)=>{
    const v=values.length?values[Math.floor(i*values.length/BAR_COUNT)]||0:0;
    bar.style.transform=`scaleY(${Math.max(.1,Math.min(1,v/peak)).toFixed(2)})`;
  });
  if(game&&!game.config.cd)return;
  if(game)renderCd();
}
// 声音停了以后过一会儿让 CD 停下来
setInterval(()=>{if(game&&game.config.cd)renderCd();},1000);
const cover=$('#cd-cover');
cover.addEventListener('load',()=>{if(cover.dataset.src){cover.hidden=false;cd.classList.add('has-cover');}});
// 头像加载失败：换回名字的第一个字
list.addEventListener('error',event=>{const img=event.target;if(!img?.matches?.('img[data-face]'))return;const mark=img.parentElement;mark.classList.remove('photo');mark.textContent=img.dataset.face;},true);
cover.addEventListener('error',()=>{cover.hidden=true;cd.classList.remove('has-cover');});
// ---- 自由布局：鼠标按住标题、CD、正在唱、排队拖到想要的位置，松手自动保存（OBS 里不能拖） ----
const PARTS=['head','goal','cd','now','list'];
let layout={},press=null,pending=0;
function applyLayout(){
  for(const key of PARTS){
    const el=document.querySelector(`[data-part="${key}"]`),p=(press?.moved&&press.key===key?press.pos:layout[key])||{x:0,y:0};
    el.style.setProperty('--dx',String(p.x));el.style.setProperty('--dy',String(p.y));
  }
}
if(!window.obsstudio)document.body.classList.add('editable');
addEventListener('dragstart',event=>event.preventDefault());
board.addEventListener('pointerdown',event=>{
  if(event.button!==0||!game||window.obsstudio)return;
  const part=event.target.closest('[data-part]');if(!part)return;
  const key=part.dataset.part;press={key,id:event.pointerId,x:event.clientX,y:event.clientY,start:layout[key]||{x:0,y:0},moved:false};
});
addEventListener('pointermove',event=>{
  if(!press||event.pointerId!==press.id)return;
  const dx=event.clientX-press.x,dy=event.clientY-press.y;
  if(!press.moved){if(Math.hypot(dx,dy)<5)return;press.moved=true;document.body.classList.add('dragging-layout');document.querySelector(`[data-part="${press.key}"]`).classList.add('dragging');}
  const round=v=>Math.round(Math.max(-100,Math.min(100,v))*10)/10;
  press.pos={x:round(press.start.x+dx/innerWidth*100),y:round(press.start.y+dy/innerHeight*100)};applyLayout();
});
async function finishDrag(event){
  if(!press||event.pointerId!==press.id)return;
  const done=press;press=null;document.body.classList.remove('dragging-layout');document.querySelector('.dragging')?.classList.remove('dragging');
  if(!done.moved||!game)return;
  layout={...layout,[done.key]:done.pos};applyLayout();pending++;
  try{
    const response=await fetch('/api/song/action',{method:'POST',headers:{'Content-Type':'application/json','X-Luobo-Platform':game.platform},body:JSON.stringify({action:'layout',layout})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'布局保存失败');
    if(!--pending){game=data.state;render();}
  }catch(error){if(!--pending){layout=game.config.layout||{};applyLayout();}toast(error.message);}
}
addEventListener('pointerup',finishDrag);addEventListener('pointercancel',finishDrag);
function toast(message){
  const el=$('#toast');el.hidden=true;el.textContent=message;void el.offsetWidth;el.hidden=false;
  clearTimeout(toast.timer);toast.timer=setTimeout(()=>{el.hidden=true;},3300);
}
addEventListener('resize',()=>{layoutKey='';render();});
const source=new LuoboEvents('/api/events?song=1');
source.addEventListener('song-request',event=>{
  const next=JSON.parse(event.data);
  // 第一次拿到状态时不弹「谁点了什么」，只记下最新一条
  if(!game)lastToast=next.log.find(item=>item.kind==='add')?.time||1;
  game=next;render();
});
source.addEventListener('song-audio',event=>audio(JSON.parse(event.data)));
source.onopen=()=>{$('#connection').hidden=true;};
source.onerror=()=>{$('#connection').textContent='连接中断，正在重连…';$('#connection').hidden=false;};

// 字体列表读到以后（本机没装的字体才知道去哪下载）再套一次
if(typeof addEventListener==='function')addEventListener('luobo-fonts',()=>{if(game)LuoboFonts.apply(board,'font',game.config.fonts||{});});
window.LuoboFonts?.ready();
