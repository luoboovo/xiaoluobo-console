const $=selector=>document.querySelector(selector),stage=$('#bomb-stage'),rows=new Map();
const colors=['#dbe9d2','#e3eacc','#d0e4de','#e9d8cb','#dcd8e9','#e8e0bf'];
let game,clockOffset=0,page=0,gridStamp='',lastGuess='',hostPending=false,scale=1,sceneName='';
function fit(){scale=Math.min(innerWidth/1280,innerHeight/720);stage.style.transform=`scale(${scale})`;stage.style.left=(innerWidth-1280*scale)/2+'px';stage.style.top=(innerHeight-720*scale)/2+'px';}
addEventListener('resize',fit);fit();
function avatar(player){
  const el=document.createElement('div');el.className='avatar';el.textContent=Array.from(player.name)[0]||'？';
  if(player.face){const img=document.createElement('img');img.alt=player.name+'的头像';img.src='/api/avatar?url='+encodeURIComponent(player.face);img.onerror=()=>img.remove();el.append(img);}
  return el;
}
function showAvatar(holder,player){
  const key=JSON.stringify([player.id,player.face]);
  if(holder.dataset.avatar!==key){holder.replaceChildren(avatar(player));holder.dataset.avatar=key;}
}
function renderPlayers(){
  const ids=new Set(game.players.map(p=>p.id));
  for(const [id,row]of rows)if(!ids.has(id)){row.remove();rows.delete(id);}
  const latest=[null,null];
  game.players.forEach((p,i)=>{
    let row=rows.get(p.id);
    if(!row){
      row=document.createElement('div');row.className='player';row.style.setProperty('--avatar-color',colors[i%colors.length]);
      const portrait=document.createElement('div');portrait.className='portrait';const name=document.createElement('span');name.className='player-name';name.textContent=p.name;name.title=p.name;const position=document.createElement('span');position.className='queue-position';portrait.append(avatar(p),position,name);
      const speech=document.createElement('div');speech.className='speech';speech.hidden=true;speech.append(document.createElement('strong'),document.createElement('small'));
      row.append(portrait,speech);rows.set(p.id,row);row.face=p.face;
    }
    const parent=i%2?$('#players-right'):$('#players-left'),before=parent.children[Math.floor(i/2)];if(before!==row)parent.insertBefore(row,before||null);
    const queued=game.config.guess_mode==='queue',current=queued&&(['running','paused'].includes(game.phase)?game.round.turn_id:game.phase==='enrolling'?game.players[0]?.id:null)===p.id;
    row.classList.toggle('current-turn',current);row.classList.toggle('is-host',p.id===game.host_id);row.querySelector('.queue-position').hidden=!queued;row.querySelector('.queue-position').textContent=i+1;
    if(current)row.setAttribute('aria-current','step');else row.removeAttribute('aria-current');
    if(row.face!==p.face){row.querySelector('.avatar').replaceWith(avatar(p));row.face=p.face;}
    const m=p.message,speech=row.querySelector('.speech'),fresh=m&&game.phase!=='paused'&&Date.now()+clockOffset-m.time<8000;
    speech.hidden=!fresh;
    if(fresh&&row.sequence!==m.sequence){
      row.sequence=m.sequence;speech.querySelector('strong').textContent=m.text;speech.querySelector('small').textContent={low:'',high:'',hit:'💥',outside:'超出范围',cooldown:'CD 中',turn:'未轮到你',chat:''}[m.kind];speech.className='speech '+m.kind;
      void speech.offsetWidth;speech.classList.add('pop');
      const side=i%2;if(!latest[side]||m.sequence>latest[side].sequence)latest[side]={row,sequence:m.sequence};
    }
  });
  for(const message of latest)if(message){const row=message.row,parent=row.parentElement,top=row.offsetTop-parent.offsetTop;if(top<parent.scrollTop||top+row.offsetHeight>parent.scrollTop+parent.clientHeight)parent.scrollTop=Math.max(0,top-parent.clientHeight/2+row.offsetHeight/2);}
}
// 主播已报名：只有轮到主播（排队模式）才能点；没报名：随时可以点数字介入
function hostCanClick(){
  if(game.phase!=='running')return false;
  const me=game.players.find(p=>p.id===game.host_id);
  return !me||game.config.guess_mode!=='queue'||game.round.turn_id===me.id;
}
function renderGrid(){
  const {config:c,round:r,players}=game,stamp=JSON.stringify([game.platform,c.min,c.max,page]),grid=$('#number-grid');
  if(stamp!==gridStamp){
    gridStamp=stamp;grid.replaceChildren();
    const start=c.min+page*100,end=Math.min(c.max,start+99);
    for(let value=start;value<=end;value++){
      const cell=document.createElement('div');cell.className='number-cell';cell.dataset.number=value;cell.dataset.tone=value%6;cell.setAttribute('role','listitem');
      const portrait=document.createElement('div');portrait.className='tile-avatar';const number=document.createElement('span');number.textContent=value;cell.append(portrait,number);grid.append(cell);
    }
  }
  const byId=new Map([...players,game.host].filter(Boolean).map(p=>[p.id,p])),last=r?.guesses[0],guessedBy=r?.guessed_by||Object.fromEntries((r?.guesses||[]).map(g=>[g.value,g.id]));
  for(const cell of grid.children){
    const value=Number(cell.dataset.number),player=byId.get(guessedBy[value]);
    cell.className='number-cell'+(r&&(value<r.min||value>r.max)?' outside':'')+(player?' guessed':'')+(last?.value===value?' latest':'')+(game.phase==='exploded'&&value===r.secret?' hit':'')+(value>9999?' wide':'')+(hostCanClick()&&value>=r.min&&value<=r.max&&!player?' clickable':'')+(player&&(player.id===game.host?.id||player.id===game.host_id)?' by-host':'');
    if(player)showAvatar(cell.querySelector('.tile-avatar'),player);
    cell.setAttribute('aria-label',value+(player?'，'+player.name+'猜过':r&&(value<r.min||value>r.max)?'，已排除':'，可猜'));
  }
  $('#grid-pages').hidden=c.max-c.min<100;$('#grid-previous').disabled=page===0;$('#grid-next').disabled=c.min+(page+1)*100>c.max;
}
function update(next){
  const changed=game&&(game.platform!==next.platform||game.config.min!==next.config.min||game.config.max!==next.config.max);
  if(changed){for(const row of rows.values())row.remove();rows.clear();page=0;lastGuess='';}
  const last=next.round?.guesses[0],key=last?JSON.stringify([last.time,last.value]):'';
  if(key!==lastGuess){page=last?Math.floor((last.value-next.config.min)/100):0;lastGuess=key;}
  announce(game,next);
  game=next;clockOffset=next.now-Date.now();stage.className=next.phase;renderWaiting();
  applyScene(next.config.scene);if(!layoutPending)layout=next.config.layout||{};applyLayout();renderRange();
  const done=next.phase==='exploded';$('#explosion').hidden=!done;
  if(done){const loser=next.players.find(p=>p.id===next.round.loser_id)||(next.round.loser_id===next.host?.id?next.host:null);showAvatar($('#loser-avatar'),loser);$('#loser-name').textContent=loser.name;$('#secret-number').textContent=next.round.secret;}
  $('#bomb-announcement').textContent=done?`${$('#loser-name').textContent}踩中${next.round.secret}`:next.phase==='enrolling'?'等待开始':next.phase==='paused'?'已暂停':`可猜范围${next.round.min}到${next.round.max}`;
  if(next.config.guess_mode==='queue'&&next.phase==='running')$('#bomb-announcement').textContent+='，轮到'+next.players.find(p=>p.id===next.round.turn_id)?.name;
  renderGrid();renderPlayers();
}
// ---- 候补：游戏中发口令的观众先候补，下一局自动加入 ----
function renderWaiting(){
  const waiting=game.waiting||[],hint=$('#waiting-hint');
  hint.hidden=!waiting.length;if(hint.hidden)return;
  const key=JSON.stringify(waiting.slice(-5).map(p=>[p.id,p.face]));
  if(hint.dataset.key!==key){hint.dataset.key=key;$('#waiting-faces').replaceChildren(...waiting.slice(-5).map(p=>avatar(p)));}
  $('#waiting-text').textContent=`候补 ${waiting.length} 人 · 下一局加入`;
}
// 画面上方的短提示：有人候补、有人发弹幕重开
function announce(before,next){
  if(!before)return;
  const r=next.round,b=before.round;
  if(r?.started_by&&r.started_at!==b?.started_at)return flash(`🔁 ${r.started_by} 重开了一局`);
  const old=new Set((before.waiting||[]).map(p=>p.id)),added=(next.waiting||[]).filter(p=>!old.has(p.id));
  if(added.length)flash(`${added.map(p=>p.name).slice(0,2).join('、')}${added.length>2?` 等 ${added.length} 人`:''} 已候补，下一局加入`);
}
function flash(text){
  const el=$('#bomb-notice');el.textContent=text;el.hidden=false;el.classList.remove('show');void el.offsetWidth;el.classList.add('show');
  clearTimeout(flash.timer);flash.timer=setTimeout(()=>{el.hidden=true;},3600);
}
// ---- 画面场景：换背景、换「炸弹」的样子（酒瓶 / 气球 / 水雷）----
const SCENE_ICON={classic:'💣',tavern:'🍾',carnival:'🎈',ocean:'🌊'};
const DECO={
  classic:'',
  tavern:`<svg viewBox="0 0 1280 720" preserveAspectRatio="none"><defs><radialGradient id="lamp"><stop offset="0" stop-color="#ffd27a" stop-opacity=".55"/><stop offset="1" stop-color="#ffd27a" stop-opacity="0"/></radialGradient></defs>${[150,1130].map(x=>`<circle cx="${x}" cy="120" r="170" fill="url(#lamp)"/><line x1="${x}" y1="0" x2="${x}" y2="70" stroke="#2a160b" stroke-width="3"/><path d="M${x-34} 108 L${x-16} 70 H${x+16} L${x+34} 108Z" fill="#7a4a24" stroke="#2a160b" stroke-width="3"/><ellipse cx="${x}" cy="112" rx="12" ry="7" fill="#ffe7a8"/>`).join('')}<g fill="#5a3218" stroke="#2a160b" stroke-width="4">${[[40,600],[1160,600]].map(([x,y])=>`<rect x="${x}" y="${y}" width="80" height="110" rx="20"/><line x1="${x}" y1="${y+28}" x2="${x+80}" y2="${y+28}"/><line x1="${x}" y1="${y+82}" x2="${x+80}" y2="${y+82}"/>`).join('')}</g></svg>`,
  carnival:`<svg viewBox="0 0 1280 720" preserveAspectRatio="none"><g fill="#fff" opacity=".85"><ellipse cx="180" cy="90" rx="70" ry="24"/><ellipse cx="220" cy="74" rx="44" ry="26"/><ellipse cx="1080" cy="120" rx="80" ry="26"/><ellipse cx="1120" cy="102" rx="46" ry="28"/></g><g opacity=".3" stroke="#c2185b" stroke-width="5" fill="none"><circle cx="140" cy="520" r="170"/><circle cx="140" cy="520" r="20" fill="#c2185b"/>${Array.from({length:12},(_,i)=>{const a=i*Math.PI/6;return `<line x1="140" y1="520" x2="${140+170*Math.cos(a)}" y2="${520+170*Math.sin(a)}"/><circle cx="${140+170*Math.cos(a)}" cy="${520+170*Math.sin(a)}" r="16" fill="#ffd23f"/>`;}).join('')}<path d="M80 720 L140 520 L200 720"/></g><g opacity=".35"><path d="M1060 720 V560 L1160 470 L1260 560 V720Z" fill="#ff6b81"/><path d="M1060 560 L1160 470 L1260 560" stroke="#fff" stroke-width="8" fill="none"/></g><path d="M0 8 Q320 60 640 8 T1280 8" stroke="#8d6e63" stroke-width="2" fill="none"/>${Array.from({length:26},(_,i)=>{const x=i*51+10,y=8+Math.abs(Math.sin(x/640*Math.PI))*26;return `<path d="M${x} ${y} l12 0 l-6 18z" fill="${['#ff6b81','#ffd23f','#4fc3f7','#81c784'][i%4]}"/>`;}).join('')}</svg>`,
  ocean:`<svg viewBox="0 0 1280 720" preserveAspectRatio="none"><g fill="#bfefff" opacity=".07"><path d="M200 0 L320 0 L120 720 L0 720Z"/><path d="M560 0 L640 0 L520 720 L420 720Z"/><path d="M980 0 L1080 0 L1240 720 L1120 720Z"/></g><path d="M0 680 Q160 650 320 676 T640 670 T960 680 T1280 668 V720 H0Z" fill="#c9a66b" opacity=".55"/><g fill="none" stroke="#2e8b57" stroke-width="10" stroke-linecap="round" opacity=".55"><path d="M40 720 Q20 660 50 610 T40 500"/><path d="M80 720 Q100 650 70 590"/><path d="M1220 720 Q1250 640 1215 580 T1230 470"/><path d="M1180 720 Q1160 660 1190 610"/></g><g class="bubbles" fill="none" stroke="#bfefff" stroke-width="2" opacity=".45">${[[110,520,9],[130,470,6],[118,420,11],[1160,560,8],[1145,500,12],[1170,430,6],[640,700,7]].map(([x,y,r],i)=>`<circle cx="${x}" cy="${y}" r="${r}" style="animation-delay:-${i*1.3}s"/>`).join('')}</g></svg>`
};
function applyScene(scene='classic'){
  if(scene===sceneName)return;sceneName=scene;
  for(const name of [...document.body.classList])if(name.startsWith('scene-'))document.body.classList.remove(name);document.body.classList.add('scene-'+scene);
  $('#scene-deco').innerHTML=DECO[scene]||'';$('.range-icon').textContent=SCENE_ICON[scene]||'💣';
}
// ---- 剩余范围提示 ----
function renderRange(){
  const hint=$('#range-hint'),{phase,round:r,config:c}=game;
  hint.hidden=phase==='exploded';if(hint.hidden)return;
  const min=r&&phase!=='enrolling'?r.min:c.min,max=r&&phase!=='enrolling'?r.max:c.max;
  $('.range-label').textContent=phase==='enrolling'?'范围':phase==='paused'?'暂停 · 剩余':'剩余';
  $('#range-text').textContent=`${min} ~ ${max}`;$('#range-count').textContent=`共 ${max-min+1} 个`;
}
// ---- 自由布局：鼠标按住左右观众、数字面板、剩余范围直接拖动，松手自动保存 ----
const PARTS=['left','right','board','range'];
let layout={},press=null,layoutPending=0,suppressClick=false;
function applyLayout(){
  for(const key of PARTS){const el=stage.querySelector(`[data-part="${key}"]`),p=(press?.moved&&press.key===key?press.pos:layout[key])||{x:0,y:0};el.style.setProperty('--dx',p.x+'px');el.style.setProperty('--dy',p.y+'px');}
}
if(!window.obsstudio)document.body.classList.add('editable');
stage.addEventListener('dragstart',event=>event.preventDefault());
stage.addEventListener('pointerdown',event=>{
  if(event.button!==0||!game)return;
  const part=event.target.closest('[data-part]');if(!part||event.target.closest('#grid-pages button'))return;
  const key=part.dataset.part;press={key,id:event.pointerId,x:event.clientX,y:event.clientY,start:layout[key]||{x:0,y:0},moved:false};
});
addEventListener('pointermove',event=>{
  if(!press||event.pointerId!==press.id)return;
  const dx=(event.clientX-press.x)/scale,dy=(event.clientY-press.y)/scale;
  if(!press.moved){if(Math.hypot(dx,dy)<6)return;press.moved=true;document.body.classList.add('dragging-layout');stage.querySelector(`[data-part="${press.key}"]`).classList.add('dragging');}
  press.pos={x:Math.round(press.start.x+dx),y:Math.round(press.start.y+dy)};applyLayout();
});
async function finishDrag(event){
  if(!press||event.pointerId!==press.id)return;
  const done=press;press=null;document.body.classList.remove('dragging-layout');stage.querySelector('.dragging')?.classList.remove('dragging');
  if(!done.moved)return;
  suppressClick=true;setTimeout(()=>{suppressClick=false;},0);
  layout={...layout,[done.key]:done.pos};applyLayout();layoutPending++;
  try{
    const response=await fetch('/api/number-bomb/action',{method:'POST',headers:{'Content-Type':'application/json','X-Luobo-Platform':game.platform},body:JSON.stringify({action:'layout',layout})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'布局保存失败');
    if(!--layoutPending)update(data.state);
  }catch(error){if(!--layoutPending){layout=game.config.layout||{};applyLayout();}notice(error.message);}
}
addEventListener('pointerup',finishDrag);addEventListener('pointercancel',finishDrag);
stage.addEventListener('click',event=>{if(suppressClick){event.stopPropagation();event.preventDefault();}},true);
// 主播随时介入：点画面上还能猜的数字，直接以「主播」身份猜
function notice(text){const el=$('#bomb-connection');el.textContent=text;el.hidden=false;clearTimeout(notice.timer);notice.timer=setTimeout(()=>{el.hidden=true;},2500);}
$('#number-grid').addEventListener('click',async event=>{
  const cell=event.target.closest('.number-cell.clickable');if(!cell||hostPending)return;
  hostPending=true;cell.classList.add('pressed');
  try{
    const response=await fetch('/api/number-bomb/action',{method:'POST',headers:{'Content-Type':'application/json','X-Luobo-Platform':game.platform},body:JSON.stringify({action:'guess',value:Number(cell.dataset.number)})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'操作失败');
    update(data.state);
  }catch(error){notice(error.message);}
  finally{hostPending=false;cell.classList.remove('pressed');}
});
$('#grid-previous').onclick=()=>{if(page>0){page--;renderGrid();}};
$('#grid-next').onclick=()=>{if(game.config.min+(page+1)*100<=game.config.max){page++;renderGrid();}};
const source=new LuoboEvents('/api/events?bomb=1');
source.addEventListener('number-bomb',event=>update(JSON.parse(event.data)));
source.onopen=()=>$('#bomb-connection').hidden=true;
source.onerror=()=>{$('#bomb-connection').textContent='连接中断，正在重连…';$('#bomb-connection').hidden=false;};
setInterval(()=>{if(game&&!document.hidden)renderPlayers();},1000);
