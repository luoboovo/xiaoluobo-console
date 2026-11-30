const $=selector=>document.querySelector(selector),stage=$('#stage');
const params=new URLSearchParams(location.search);
const ART=name=>`/blackjack/assets/${name}.webp`;
const SUIT={S:'spade',H:'heart',C:'club',D:'diamond'},SYMBOL={S:'♠',H:'♥',C:'♣',D:'♦'};
// 爆牌、停牌后在中间多停一会儿，给大家看清楚
const HOLD_MS=1700;
let game,clockOffset=0,pending=false,panelStamp='',boardStamp='',focusStamp='',seen=null,lastRound=null;

function fit(){const scale=Math.min(innerWidth/1280,innerHeight/720);stage.style.transform=`scale(${scale})`;stage.style.left=(innerWidth-1280*scale)/2+'px';stage.style.top=(innerHeight-720*scale)/2+'px';}
addEventListener('resize',fit);fit();
if(!window.obsstudio)document.body.classList.add('editable');
const serverNow=()=>Date.now()+clockOffset;
const escapeHtml=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
function faceHtml(player){
  const first=escapeHtml(Array.from(player?.name||'？')[0]||'？');
  return player?.face?`${first}<img src="/api/avatar?url=${encodeURIComponent(player.face)}" alt="" data-face>`:first;
}
function setText(selector,value){const el=$(selector),text=String(value);if(el.textContent!==text)el.textContent=text;}
function setHtml(el,html){if(el.dataset.html!==html){el.innerHTML=html;el.dataset.html=html;}}

// ---- 音效（sound.js：发牌、翻牌、洗牌是真实录音）。控制台预览可以一键静音 ----
const previewMuteKey='blackjack-preview-muted';
function isMuted(){if(params.has('mute'))return true;if(!params.has('preview'))return false;try{return localStorage.getItem(previewMuteKey)==='1';}catch{return false;}}
function sound(kind,delay=0){if(!isMuted())window.BlackjackSound?.play(kind,delay);}
window.blackjackTrySound=volume=>{const s=window.BlackjackSound;if(!s)return;s.setVolume(volume);s.unlock();s.play('shuffle');[1.7,1.95,2.2].forEach(d=>s.play('deal',d));s.play('flip',2.7);};
addEventListener('error',event=>{if(event.target?.matches?.('img[data-face]'))event.target.remove();else if(event.target?.matches?.('img'))event.target.classList.add('missing');},true);
addEventListener('pointerdown',()=>window.BlackjackSound?.unlock());
// 挂在父页面上的监听必须在预览卸载时摘掉，否则父页面一直引用这个预览，整页（图片、声音）都释放不掉。
try{if(parent!==window){const unlock=()=>window.BlackjackSound?.unlock();parent.addEventListener('pointerdown',unlock,true);addEventListener('pagehide',()=>{try{parent.removeEventListener('pointerdown',unlock,true);}catch{}},{once:true});}}catch{}

// ---- 点数（和服务器一样算）：只算已经发到桌上的牌 ----
function handValue(codes){
  let sum=0,aces=0;
  for(const code of codes){const r=code.slice(0,-1);if(r==='A'){aces++;sum+=1;}else sum+=['J','Q','K'].includes(r)?10:Number(r);}
  return aces>0&&sum+10<=21?sum+10:sum;
}
const shown=cards=>cards.filter(c=>serverNow()>=c.at);
// 庄家的暗牌：翻开时间到了才显示正面
function dealerCards(){
  const d=game.round.dealer,revealed=d.revealed&&serverNow()>=d.revealed_at;
  return shown(d.cards).map((c,i)=>i===1&&!revealed?{...c,code:null}:c);
}
// ---- 一张牌：牌面底图 + 角上的点数和花色 + 中间的花色或人物；暗牌就是牌背 ----
function img(src,className){const el=document.createElement('img');el.src=src;el.alt='';if(className)el.className=className;return el;}
function cardEl(code){
  const el=document.createElement('div');el.className='card';
  if(!code){el.classList.add('back');el.append(img(ART('card-back'),'art'));return el;}
  const rank=code.slice(0,-1),suit=code.slice(-1);
  el.classList.add('HD'.includes(suit)?'red':'black');
  el.append(img(ART('card-front'),'art'));
  for(const corner of ['tl','br']){const c=document.createElement('span');c.className='corner '+corner;const b=document.createElement('b');b.textContent=rank;c.append(b,img(ART('suit-'+SUIT[suit])));el.append(c);}
  el.append(['J','Q','K'].includes(rank)?img(ART('face-'+rank.toLowerCase()),'court'):img(ART('suit-'+SUIT[suit]),rank==='A'?'pip ace':'pip'));
  el.title=rank+SYMBOL[suit];
  return el;
}
// 只往后加新发的牌（动画只演一次）；暗牌翻开时换成正面并演翻牌
function paintHand(box,cards,key){
  const codes=cards.map(c=>c.code??'?');
  const old=box.dataset.key===key?(box.dataset.codes||'').split(',').filter(Boolean):null;
  if(!old||old.length>codes.length||old.some((c,i)=>c!==codes[i]&&!(c==='?'&&codes[i]!=='?'))){box.replaceChildren();box.dataset.key=key;box.dataset.codes='';return paintHand(box,cards,key);}
  codes.forEach((code,i)=>{
    if(i<old.length&&old[i]===code)return;
    const el=cardEl(cards[i].code);
    if(i<old.length){el.classList.add('flip');box.children[i].replaceWith(el);}
    else{el.classList.add('in');box.append(el);}
  });
  box.dataset.codes=codes.join(',');
}
// ---- 中间这一手：轮到的人；刚爆牌/停牌的人多停一会儿 ----
function focusId(){
  const r=game.round;if(!r)return null;
  // 中间只放观众的牌（庄家的牌在上面）
  const last=(r.log||[]).find(x=>!x.dealer);
  if(last&&last.state!=='playing'&&serverNow()-last.time<HOLD_MS)return last.id;
  if(r.turn_id==='dealer')return null;
  return r.turn_id||last?.id||null;
}
const dealerTurn=()=>game.phase!=='finished'&&game.round?.turn_id==='dealer';
function settled(){const r=game.round;return game.phase==='finished'&&serverNow()>=(r?.settle_at||0);}
function nameOf(id){return game.players.find(p=>p.id===id)||{name:'？'};}
function setStatus(main,sub='',face=null){
  setText('#status-main',main);setHtml($('#status-sub'),sub);
  const box=$('#status-face');box.hidden=!face;setHtml(box,face?faceHtml(face):'');
}
function paintStatus(){
  const s=game,c=s.config,r=s.round;
  if(s.phase==='enrolling'||!r)return setStatus(`发弹幕「${c.keyword}」入座`,s.players.length?`已入座 <b>${s.players.length}</b> 人 · 等主播开始`:'入座后轮流要牌，和庄家比谁更接近 21 点');
  const last=r.log?.[0],now=serverNow();
  if(s.phase==='finished'){
    if(!settled())return setStatus(last?.dealer?(last.state==='bust'?`庄家爆牌了！${last.total} 点`:last.move==='hit'?`庄家要了一张 · ${last.total} 点`:`庄家停牌 · ${last.total} 点`):'翻开庄家的暗牌…','');
    const d=r.dealer,res=Object.values(r.results||{}),won=res.filter(x=>x==='win'||x==='blackjack').length,push=res.filter(x=>x==='push').length;
    return setStatus(d.blackjack?'庄家黑杰克！':d.bust?`庄家爆牌！${d.total} 点`:`庄家 ${d.total} 点`,`赢 <b>${won}</b> 人${push?` · 平 ${push}`:''} · 输 ${res.length-won-push} 人`);
  }
  // 庄家回合：暗牌翻开后等主播决定；列出停着等比的人
  if(r.turn_id==='dealer'){
    if(now<(r.dealer.revealed_at||0))return setStatus('翻开庄家的暗牌…','');
    const vs=r.order.filter(id=>r.hands[id]?.state==='stand').map(id=>`${escapeHtml(nameOf(id).name)} ${r.hands[id].total}`);
    const total=handValue(dealerCards().map(c=>c.code).filter(Boolean));
    return setStatus(last?.dealer&&now-last.time<HOLD_MS?`庄家要了一张 · ${total} 点`:`庄家（主播）${total} 点`,`主播决定：<b>${escapeHtml(c.hit_keyword)}</b> 还是 <b>${escapeHtml(c.stand_keyword)}</b>？ · 要比的：${vs.slice(0,4).join('、')}${vs.length>4?` 等 ${vs.length} 人`:''}`);
  }
  if(last&&!last.dealer&&last.state!=='playing'&&now-last.time<HOLD_MS){
    const p=nameOf(last.id);
    return setStatus(last.state==='bust'?`${last.name} 爆牌了！`:last.total===21?`${last.name} 21 点！`:`${last.name} 停牌`,`${last.total} 点`,p);
  }
  if(now<(r.next_action_at||0)&&!last)return setStatus('发牌中…','');
  const turn=s.players.find(p=>p.id===r.turn_id);
  if(!turn)return setStatus('庄家亮牌…','');
  return setStatus(`轮到 ${turn.name}`,`发弹幕「<b>${escapeHtml(c.hit_keyword)}</b>」再拿一张 · 「<b>${escapeHtml(c.stand_keyword)}</b>」不要了`,turn);
}
// 庄家就是主播：上面放主播的头像和昵称（连上直播间才拿得到，没有就显示「庄」）
function paintDealerFace(){
  const p=game.dealer_profile||{};
  setHtml($('#dealer-face'),p.face?faceHtml({name:p.name||'庄',face:p.face}):'庄');
  setText('#dealer-name',p.name?`庄家 · ${p.name}`:'庄家 · 主播');
  $('#dealer').classList.toggle('active',dealerTurn()&&serverNow()>=(game.round?.dealer?.revealed_at||0));
}
function paintDealer(){
  paintDealerFace();
  const r=game.round,box=$('#dealer-hand'),pill=$('#dealer-total');
  if(!r){box.replaceChildren();box.dataset.key='';pill.hidden=true;return;}
  const cards=dealerCards();
  paintHand(box,cards,'d'+r.number);
  const codes=cards.map(c=>c.code).filter(Boolean);
  pill.hidden=!codes.length;
  const d=r.dealer,done=settled();
  setText('#dealer-total',done&&d.blackjack?'庄家黑杰克':done&&d.bust?`庄家爆牌 ${d.total}`:`庄家（主播）${handValue(codes)}`);
  pill.classList.toggle('bust',done&&d.bust);pill.classList.toggle('active',dealerTurn()&&serverNow()>=(d.revealed_at||0));
  $('#dealer-hand').classList.toggle('clickable',document.body.classList.contains('editable')&&dealerTurn()&&hostCanAct());
}
function paintPlayer(){
  const r=game.round,box=$('#player-hand'),label=$('#player-label');
  const id=r&&!settled()?focusId():null,h=id&&r.hands[id];
  label.hidden=!h;$('#fx-bust').hidden=true;$('#fx-blackjack').hidden=true;
  if(!h){box.replaceChildren();box.dataset.key='';return;}
  const cards=shown(h.cards),p=nameOf(id),total=handValue(cards.map(c=>c.code));
  paintHand(box,cards,r.number+':'+id);
  const all=cards.length===h.cards.length;
  setHtml($('#player-face'),faceHtml(p));setText('#player-name',p.name);
  setText('#player-total',all&&h.state==='blackjack'?'黑杰克！':all&&h.state==='bust'?`爆牌 ${total}`:`${total} 点`);
  const pillClass='total-pill '+(all?h.state:'');if($('#player-total').className!==pillClass)$('#player-total').className=pillClass;
  $('#fx-bust').hidden=!(all&&h.state==='bust');
  $('#fx-blackjack').hidden=!(all&&(h.state==='blackjack'||h.total===21));
}
// 一局结束后中间大字：赢了几个、庄家怎样
function paintStamp(){
  const el=$('#stamp'),r=game.round,show=!!r&&settled();
  el.hidden=!show;if(!show)return;
  const res=Object.entries(r.results||{}),wins=res.filter(([,x])=>x==='win'||x==='blackjack').map(([id])=>nameOf(id).name);
  setText('#stamp',wins.length?`赢家：${wins.slice(0,4).join('、')}${wins.length>4?` 等 ${wins.length} 人`:''}`:'庄家通吃');
  el.classList.toggle('sweep',!wins.length);
}
const RESULT={win:'赢',blackjack:'黑杰克',push:'平',lose:'输'};
function miniCards(cards){return cards.map(c=>`<i class="${'HD'.includes(c.code.slice(-1))?'red':''}">${c.code.slice(0,-1)}${SYMBOL[c.code.slice(-1)]}</i>`).join('');}
function paintPanel(){
  const s=game,r=s.round,done=settled(),now=serverNow();
  const order=r?.order||[],players=[...s.players].sort((a,b)=>(order.indexOf(a.id)+1||99)-(order.indexOf(b.id)+1||99));
  const turnId=s.phase==='running'?r?.turn_id:null;
  setText('#panel-title',s.phase==='enrolling'?`已入座 ${s.players.length} 人`:`第 ${r?.number||1} 局`);
  const MAX=done?6:11,turnIndex=Math.max(0,players.findIndex(p=>p.id===turnId));
  let start=0;if(players.length>MAX)start=Math.min(Math.max(0,turnIndex-3),players.length-MAX+1);
  const list=players.slice(start,start+(players.length>MAX?MAX-1:MAX));
  const rows=list.map(p=>{
    const h=r?.hands[p.id],cards=h?shown(h.cards):[],all=h&&cards.length===h.cards.length,res=done?r.results?.[p.id]:null;
    const state=all?h.state:'playing',m=p.message&&now-p.message.time<6000?p.message:null,note={turn:'还没轮到你',done:'已经停牌了',wait:'等牌发完',waiting:'下局再上'}[m?.kind]||'';
    const tag=p.status==='waiting'?'<em>下局上</em>':res?`<em class="${res}">${RESULT[res]}</em>`:state==='bust'?'<em class="lose">爆牌</em>':state==='blackjack'?'<em class="blackjack">黑杰克</em>':state==='stand'?'<em>停牌</em>':'';
    const mark=res==='win'||res==='blackjack'?`<img class="mark" src="${ART('crown')}" alt="">`:res==='lose'?`<img class="mark" src="${ART('skull')}" alt="">`:'';
    return {key:[p.id,p.name,p.face,p.status,cards.length,state,res,m?.sequence,p.id===turnId],html:`<li class="${p.id===turnId?'turn':''} ${res||state}"><span class="face">${faceHtml(p)}${mark}</span><span class="name">${escapeHtml(p.name)}${tag}</span>${cards.length?`<span class="minis">${miniCards(cards)}</span><b class="score">${handValue(cards.map(c=>c.code))}</b>`:''}${m&&note?`<span class="msg">${escapeHtml(m.text)} · ${note}</span>`:''}</li>`};
  });
  const stamp=JSON.stringify([rows.map(x=>x.key),start,players.length,s.phase]);
  if(stamp===panelStamp)return;panelStamp=stamp;
  $('#players').innerHTML=rows.map(x=>x.html).join('')+(players.length>start+list.length?`<li class="more">还有 ${players.length-start-list.length} 人</li>`:'')||`<li class="empty">还没有人入座<br>发弹幕「${escapeHtml(s.config.keyword)}」加入</li>`;
}
function paintBoard(){
  const list=game.leaderboard||[],show=settled()&&list.length>0;
  $('#board').hidden=!show;$('#panel').classList.toggle('with-board',show);if(!show)return;
  const top=list.slice(0,5),stamp=JSON.stringify(top);
  if(stamp===boardStamp)return;boardStamp=stamp;
  $('#board-list').innerHTML=top.map((x,i)=>`<li><span class="rank">${['🥇','🥈','🥉'][i]||i+1}</span><span class="face">${faceHtml(x)}</span><span class="name">${escapeHtml(x.name)}</span><span class="value">赢 <b>${x.wins}</b>/${x.played}</span></li>`).join('');
}
// ---- 声音：每张牌按它落到桌上的时间发一声；翻暗牌、爆牌、结算各一声 ----
function cue(){
  const r=game.round;if(!r)return;
  const now=serverNow(),events=[];
  if(r.number!==lastRound){lastRound=r.number;events.push(['start',r.started_at,'shuffle']);}
  for(const id of r.order)(r.hands[id]?.cards||[]).forEach((c,i)=>events.push([`${id}:${i}`,c.at,'deal']));
  r.dealer.cards.forEach((c,i)=>events.push([`d:${i}`,c.at,'deal']));
  if(r.dealer.revealed)events.push(['reveal',r.dealer.revealed_at,'flip']);
  for(const x of r.log||[])if(x.state==='bust'||x.state==='blackjack'||x.total===21)events.push([`log:${x.time}`,x.time+250,x.state==='bust'?'bust':'magic']);
  for(const id of r.order)if(r.hands[id]?.state==='blackjack')events.push([`bj:${id}`,r.hands[id].cards[1].at+200,'magic']);
  if(r.results){const res=Object.values(r.results);events.push(['settle',r.settle_at,res.some(x=>x==='win'||x==='blackjack')?'win':'lose']);}
  const first=seen===null;seen=seen||new Set();
  for(const [key,at,kind] of events){
    const k=r.number+':'+key;if(seen.has(k))continue;seen.add(k);
    if(!first&&at>now-400)sound(kind,Math.max(0,(at-now)/1000));
  }
}
function hostCanAct(){return game?.phase==='running'&&!pending&&serverNow()>=(game.round?.next_action_at||0)&&!!game.round?.turn_id;}
function render(){
  if(!game)return;
  setText('#title-sub',game.round?.number?`第 ${game.round.number} 局`:'BLACKJACK');
  $('#paused').hidden=game.phase!=='paused';
  paintDealer();paintPlayer();paintStamp();paintStatus();paintPanel();paintBoard();cue();
  $('#player-hand').classList.toggle('clickable',document.body.classList.contains('editable')&&hostCanAct());
}
function update(next){
  window.BlackjackSound?.setVolume((next.config.effects_volume??100)/100);
  if(game&&next.players.length>game.players.length)sound('join');
  game=next;clockOffset=next.now-Date.now();
  render();
}
// 主播在画面上点牌 = 要一张：轮到观众时替他要，庄家回合点庄家的牌就是庄家要（OBS 里点不到，只在网页里能点）
async function hostHit(){
  if(!game||!hostCanAct()||!document.body.classList.contains('editable'))return;
  pending=true;
  try{
    const response=await fetch('/api/blackjack/action',{method:'POST',headers:{'Content-Type':'application/json','X-Luobo-Platform':game.platform},body:JSON.stringify({action:'hit'})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'操作失败');update(data.state);
  }catch(error){notice(error.message);}
  finally{pending=false;}
}
$('#player-hand').addEventListener('click',()=>{if(!dealerTurn())hostHit();});
$('#dealer-hand').addEventListener('click',()=>{if(dealerTurn())hostHit();});
function notice(text){const el=$('#connection');el.textContent=text;el.hidden=false;clearTimeout(notice.timer);notice.timer=setTimeout(()=>{el.hidden=true;},2500);}
const source=new LuoboEvents('/api/events?blackjack=1');
source.addEventListener('blackjack',event=>update(JSON.parse(event.data)));
source.onopen=()=>$('#connection').hidden=true;
source.onerror=()=>{$('#connection').textContent='连接中断，正在重连…';$('#connection').hidden=false;};
// 牌按时间一张张落下：按帧刷新；窗口不出画面帧时（后台、被挡住）再用定时器兜底
function frame(){render();requestAnimationFrame(frame);}requestAnimationFrame(frame);
setInterval(render,100);
