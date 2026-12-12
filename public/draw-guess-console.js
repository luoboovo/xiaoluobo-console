import {$,api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';
import {scanPanel} from './relay-console.js';

// 你画我猜控制台：开始/暂停/跳过/结束、观众链接和二维码、玩家名单（让座、踢出）、设置。
const form=$('#draw-settings'),list=$('#draw-players');
let game,secret=null,pending=false,dirty=false,configStamp='',secretStamp='',listStamp='',showAnswer=false,kickArmed=null,kickTimer=0,secretTimer=0;
// 设置里勾上的种类、难度（改了没保存时也要留着，词库变了重画勾选框不能丢）
let chosenTopics=new Set(),chosenLevels=new Set(),topicStamp='';
const LEVEL_NAMES={easy:'简单',normal:'普通',hard:'困难'};
const TIMED=['choosing','drawing','reveal'];
const phaseOf=()=>game.phase==='paused'?game.turn?.paused_phase:game.phase;
function connectionNote(){$('#draw-live-note').textContent=dirty?'设置未保存':consoleState?.live?.status==='connected'?'':'请先连接直播间，观众才能发弹幕报名和猜词';}
function pointsText(points){return points.map(String).join(',');}
function rulesText(points){const [a,b,...rest]=points;let text=`${a} 分`;if(b!==undefined)text+=`，第二个 ${b} 分`;if(rest.length===1)text+=`，之后每人 ${rest[0]} 分`;else if(rest.length>1)text+=`，第三个起 ${rest.join('/')} 分（最后一项给之后所有人）`;return text;}
function render(next){
  if(next)game=next;if(!game)return;
  const s=game,t=s.turn,phase=phaseOf(),inGame=TIMED.includes(s.phase)||s.phase==='paused';
  $('#draw-status').textContent=s.phase==='enrolling'?`报名中 · ${s.players.length} 人`:s.phase==='finished'?'本局结束':s.phase==='paused'?'已暂停':t?`第${s.round}轮 · ${t.seat}号 ${t.drawer} ${{choosing:'选词中',drawing:'画画中',reveal:'公布答案'}[phase]||''}`:'';
  const start=$('#draw-start');
  start.textContent=s.phase==='paused'?'继续':s.phase==='finished'?'再开一局':'开始游戏';
  // 按钮一直能点，点了不能开始时直接说为什么（以前灰着不说原因）
  start.disabled=pending;
  const need=2-s.players.length;
  $('#draw-start-hint').textContent=['enrolling','finished'].includes(s.phase)?(dirty?'设置改了还没保存':need>0?`还差 ${need} 人报名才能开始`:''):'';
  start.hidden=TIMED.includes(s.phase);
  $('#draw-pause').hidden=!TIMED.includes(s.phase);$('#draw-pause').disabled=pending;
  $('#draw-skip').hidden=!inGame;$('#draw-skip').disabled=pending;$('#draw-skip').textContent=phase==='choosing'?'跳过这位':phase==='drawing'?'提前公布答案':'下一位';
  $('#draw-finish').hidden=!inGame;$('#draw-finish').disabled=pending;
  $('#draw-again').disabled=pending||inGame;$('#draw-add-test').disabled=pending;$('#draw-reset').disabled=pending;
  // 不禁用整个 fieldset：里面的「管理自己的词库」游戏中也要能点
  for(const el of form.elements)if(el.tagName!=='FIELDSET')el.disabled=pending||inGame;
  $('#draw-library-open').disabled=false;
  $('#draw-count').textContent=s.players.length;
  $('#draw-host-joins').checked=s.config.host_joins;$('#draw-host-joins').disabled=pending||inGame;$('#draw-host-board').hidden=!s.config.host_joins||!s.players.some(p=>p.host);
  $('#draw-show-qr').checked=s.config.show_qr;$('#draw-show-qr').disabled=pending;
  $('#draw-rule-keyword').textContent=s.config.keyword;$('#draw-rule-points').textContent=rulesText(s.config.points);$('#draw-rule-drawer').textContent=s.config.drawer_points;
  // 答案：只在主播控制台，默认遮住（控制台可能也在直播画面里）
  const word=secret?.word||'';
  $('#draw-answer').hidden=!(word&&['drawing','choosing','paused'].includes(s.phase)&&phase!=='choosing');
  $('#draw-answer-word').textContent=showAnswer?word:'●'.repeat([...word].length||2);$('#draw-answer-toggle').textContent=showAnswer?'遮住':'显示';
  renderForm();renderPlayers();connectionNote();
  // 回合或阶段变了：重新取一次答案（答案不在公开状态里）
  const stamp=JSON.stringify([s.phase,t?.seat,t?.topic,s.round]);
  if(stamp!==secretStamp){secretStamp=stamp;clearTimeout(secretTimer);secretTimer=setTimeout(()=>loadSecret().catch(()=>{}),100);}
}
function renderForm(){
  const c=game.config,stamp=JSON.stringify(c);
  if(!dirty&&stamp!==configStamp){
    configStamp=stamp;
    for(const key of ['keyword','choose_seconds','draw_seconds','rounds','reveal_seconds','drawer_points'])form.elements[key].value=c[key];
    form.elements.points.value=pointsText(c.points);
    chosenTopics=new Set(c.topics);chosenLevels=new Set(c.levels);
  }
  renderTopics();
}
// 某个种类在勾上的难度里有几个词
const countIn=t=>[...chosenLevels].reduce((n,l)=>n+(t.levels?.[l]||0),0);
function renderTopics(){
  const disabled=pending||TIMED.includes(game.phase)||game.phase==='paused';
  const stamp=JSON.stringify([game.topic_list,[...chosenTopics],[...chosenLevels],disabled]);
  if(stamp!==topicStamp){
    topicStamp=stamp;
    const box=t=>`<label class="${t.count?'':'draw-topic-empty'}" title="${t.count?`一共 ${t.count} 个词，勾上的难度里 ${countIn(t)} 个`:'这个种类还没有词'}"><input type="checkbox" name="topic" value="${escapeHtml(t.id)}" ${chosenTopics.has(t.id)?'checked':''} ${disabled?'disabled':''}>${escapeHtml(t.name)}<small>${t.count?countIn(t):'空'}</small></label>`;
    $('#draw-topics').innerHTML=game.topic_list.filter(t=>!t.custom).map(box).join('');
    const mine=game.topic_list.filter(t=>t.custom);
    $('#draw-custom-topics').innerHTML=mine.length?mine.map(box).join(''):'<span class="draw-topic-none">还没有。点下面「管理自己的词库」加种类和词</span>';
    $('#draw-levels').innerHTML=game.level_list.map(l=>`<label class="draw-level-${l.id}"><input type="checkbox" name="level" value="${l.id}" ${chosenLevels.has(l.id)?'checked':''} ${disabled?'disabled':''}>${l.name}</label>`).join('');
  }
  renderRange();
}
// 出题范围有几个词；没词时说清楚为什么、怎么办
function renderRange(){
  const el=$('#draw-range'),live=game.topic_list.filter(t=>chosenTopics.has(t.id));
  const builtin=live.filter(t=>!t.custom).reduce((n,t)=>n+countIn(t),0),mine=live.filter(t=>t.custom).reduce((n,t)=>n+countIn(t),0),total=builtin+mine;
  let text,tone='';
  if(!live.length){text='还没勾种类：至少勾一个，不然出不了题';tone='warn';}
  else if(!chosenLevels.size){text='还没勾难度：至少勾一个';tone='warn';}
  else if(!total&&live.every(t=>!t.count)){text=`勾上的「${live.map(t=>t.name).join('、')}」里还没有词：点「管理自己的词库」加词，或者再勾几个内置种类`;tone='warn';}
  else if(!total){text=`勾上的种类里没有「${[...chosenLevels].map(l=>LEVEL_NAMES[l]).join('、')}」难度的词：多勾几个难度或者种类`;tone='warn';}
  else{text=`出题范围：${total} 个词`+(builtin&&mine?`（内置 ${builtin} + 自己加的 ${mine}）`:mine?'（全是自己加的）':'（全是内置的）');if(total<10){text+='。词有点少，玩几轮就会重复';tone='warn';}}
  if(!dirty&&game.range_problem){text=game.range_problem;tone='warn';}
  el.textContent=text;el.dataset.tone=tone;
}
function renderPlayers(){
  const stamp=JSON.stringify([game.players,pending,kickArmed]);
  if(stamp===listStamp)return;listStamp=stamp;
  list.innerHTML=game.players.length?game.players.map(p=>{
    const name=escapeHtml(p.name),armed=kickArmed===p.id;
    return `<li data-player-id="${escapeHtml(p.id)}" class="${p.drawing?'drawing':''}"><span class="draw-seat">${p.seat}</span><span class="bomb-order-avatar">${p.face?`<img src="/api/avatar?url=${encodeURIComponent(p.face)}" alt="" loading="lazy">`:escapeHtml(Array.from(p.name)[0])}</span><span class="draw-player-name" title="${name}">${p.host?'👑 ':''}${name}${p.drawing?' ✏️':''}${p.guessed?' ✅':''}</span><span class="draw-player-seat" title="${p.online?'手机已连上':p.claimed?'已入座，手机暂时没连上':'还没打开链接入座'}">${p.online?'📱':p.claimed?'🪑':'·'}</span><span class="draw-player-score">${p.score}</span>${p.host?'<button class="draw-unseat" data-host-board title="在这台电脑上打开主播画板，轮到主播时在这里画">画板</button>':`<button class="draw-unseat" data-unseat ${pending||!p.claimed?'disabled':''} title="清掉这个号码绑定的手机，换手机或坐错了用">让座</button><button class="bomb-kick${armed?' armed':''}" data-kick aria-label="${armed?'确认踢出':'踢出'}${name}" ${pending?'disabled':''}>${armed?'确认':'踢出'}</button>`}</li>`;
  }).join(''):'<li class="lottery-empty">暂无玩家，等观众发弹幕报名</li>';
}
// 观众链接、二维码在页面最上面，和像素大富翁用同一套（relay-console.js）
const scan=scanPanel('draw',{read:async()=>secret=await api('/api/draw-guess/secret'),qrUrl:'/api/draw-guess/qr',off:'打开最上面的「你画我猜」开关，就会自动连好外网扫码。',
  newKey:async()=>{await action({action:'new_key'});$('#draw-frame').contentWindow?.postMessage({type:'draw-guess-qr'},location.origin);}});
async function loadSecret(){await scan.load();configStamp='';render();}
async function action(input){
  if(pending)return;
  pending=true;render();
  try{const result=await api('/api/draw-guess/action',input);render(result.state);return result.state;}
  finally{pending=false;render();}
}
const run=work=>async event=>{event?.preventDefault?.();try{await work(event);}catch(error){toast(error.message,true);}};
form.addEventListener('input',event=>{
  const box=event.target;
  if(box.name==='topic')box.checked?chosenTopics.add(box.value):chosenTopics.delete(box.value);
  if(box.name==='level')box.checked?chosenLevels.add(box.value):chosenLevels.delete(box.value);
  dirty=true;render();
});
// 种类快捷勾选：全选内置 / 只用自己加的 / 全不选
form.addEventListener('click',event=>{
  const button=event.target.closest('[data-draw-topics]');if(!button)return;
  const mode=button.dataset.drawTopics,mine=game.topic_list.filter(t=>t.custom);
  if(mode==='custom'&&!mine.some(t=>t.count))return toast('还没有自己加的词：先点「管理自己的词库」加种类和词',true);
  if(mode==='builtin')for(const t of game.topic_list)if(!t.custom)chosenTopics.add(t.id);
  if(mode==='custom')chosenTopics=new Set(mine.filter(t=>t.count).map(t=>t.id));
  if(mode==='none')chosenTopics=new Set();
  dirty=true;render();
});
form.addEventListener('submit',run(async()=>{
  const e=form.elements,points=e.points.value.split(/[,，\s]+/).filter(Boolean).map(Number);
  await action({action:'configure',config:{keyword:e.keyword.value,choose_seconds:Number(e.choose_seconds.value),draw_seconds:Number(e.draw_seconds.value),rounds:Number(e.rounds.value),reveal_seconds:Number(e.reveal_seconds.value),drawer_points:Number(e.drawer_points.value),points,topics:[...chosenTopics].filter(id=>game.topic_list.some(t=>t.id===id)),levels:[...chosenLevels]}});
  dirty=false;configStamp='';await loadSecret();toast('你画我猜设置已保存');
}));
function armKick(id){clearTimeout(kickTimer);kickArmed=id;kickTimer=setTimeout(()=>{kickArmed=null;render();},3000);render();}
list.onclick=run(async event=>{
  const row=event.target.closest('[data-player-id]');if(!row)return;
  const id=row.dataset.playerId,p=game.players.find(x=>x.id===id);if(!p)return;
  if(event.target.closest('[data-host-board]'))return openHostBoard();
  if(event.target.closest('[data-unseat]')){await action({action:'unseat',id});toast(`${p.seat}号的座位已清空，可以重新坐下`);return;}
  if(event.target.closest('[data-kick]')){if(kickArmed!==id)return armKick(id);clearTimeout(kickTimer);kickArmed=null;await action({action:'kick',id});toast(`已踢出 ${p.seat}号 ${p.name}`);}
});
$('#draw-start').onclick=run(async()=>{
  if(game.phase==='paused')return action({action:'resume'});
  if(dirty)throw new Error('右边的设置改了还没保存，先点「保存设置」');
  if(game.players.length<2)throw new Error(`至少要 2 人报名才能开始（现在 ${game.players.length} 人）。观众发弹幕「${game.config.keyword}」报名；没开右上角开关或没连直播间时收不到弹幕。一个人测试可以点「加测试玩家」`);
  await action({action:'start'});
});
function openHostBoard(){if(!secret)return toast('还在读取，稍等再点',true);window.open(secret.local+'#host='+encodeURIComponent(secret.host_token),'_blank');}
$('#draw-host-board').onclick=openHostBoard;
$('#draw-host-joins').onchange=run(async event=>{await action({action:'host_join',on:event.target.checked});toast(event.target.checked?'主播加入了，轮到主播时点「打开主播画板」画':'主播不参加了');});
$('#draw-add-test').onclick=run(async()=>{await action({action:'add_test'});toast('已加一个测试玩家');});
$('#draw-pause').onclick=run(()=>action({action:'pause'}));
$('#draw-skip').onclick=run(()=>action({action:'skip'}));
$('#draw-finish').onclick=run(async()=>{if(!confirm('现在结束游戏并公布排名？'))return;await action({action:'finish'});});
$('#draw-again').onclick=run(async()=>{await action({action:'again'});toast('名单保留，分数清零，可以重新开始');});
$('#draw-reset').onclick=()=>$('#draw-reset-dialog').showModal();
$('#draw-confirm-reset').onclick=run(async()=>{await action({action:'reset'});$('#draw-reset-dialog').close();toast('名单已清空，重新开放报名');});
$('#draw-show-qr').onchange=run(async event=>{await action({action:'toggle_qr',show_qr:event.target.checked});});
$('#draw-answer-toggle').onclick=()=>{showAnswer=!showAnswer;render();};
$('#draw-open').onclick=()=>window.open('/draw-guess/','_blank');
$('#draw-copy').onclick=run(async()=>{await navigator.clipboard.writeText(location.origin+'/draw-guess/');toast('你画我猜画面地址已复制，直播软件使用 1280 × 720');});
addEventListener('draw-guess-state',event=>render(event.detail));
addEventListener('console-state',connectionNote);
async function load(){render(await api('/api/draw-guess/state'));await loadSecret();}
addEventListener('view-changed',event=>{if(event.detail==='draw-guess')load().catch(error=>toast(error.message,true));});
load().catch(error=>toast(error.message,true));

// —— 自己的词库（弹窗）：左边种类，右边这个种类的词；内置的只能看 ——
const libDialog=$('#draw-library-dialog'),libMain=$('#draw-lib-main');
// 弹窗里的点击不能 preventDefault（「加种类」是表单提交按钮）
const safe=work=>async event=>{try{await work(event);}catch(error){toast(error.message,true);}};
let lib=null,libPick='',libLevel='all',libEditing=null,libBusy=false,libResult=null,libDraft='',libDraftLevel='normal';
const levelOptions=selected=>Object.entries(LEVEL_NAMES).map(([id,name])=>`<option value="${id}" ${id===selected?'selected':''}>${name}</option>`).join('');
const libCategory=()=>lib?.categories.find(c=>c.id===libPick);
const libBuiltin=()=>libPick.startsWith('b:')?lib?.builtin.find(t=>t.id===libPick.slice(2)):null;
function levelChips(words){
  const count=l=>words.filter(w=>w.word&&(l==='all'||w.level===l)).length;
  return `<div class="draw-lib-filter" role="group" aria-label="按难度看">${['all',...Object.keys(LEVEL_NAMES)].map(l=>`<button type="button" class="${libLevel===l?'active':''}" data-lib-level="${l}">${l==='all'?'全部':LEVEL_NAMES[l]} ${count(l)}</button>`).join('')}</div>`;
}
function renderLibrary(){
  if(!lib)return;
  const item=(id,name,count)=>`<li><button type="button" class="${libPick===id?'active':''}" data-lib-pick="${escapeHtml(id)}"><span>${escapeHtml(name)}</span><small>${count}</small></button></li>`;
  $('#draw-lib-custom').innerHTML=lib.categories.length?lib.categories.map(c=>item(c.id,c.name,c.words.length)).join(''):'<li class="draw-lib-none">还没有，先在上面加一个种类</li>';
  $('#draw-lib-builtin').innerHTML=lib.builtin.map(t=>item('b:'+t.id,t.name,t.words.length)).join('');
  const c=libCategory(),b=libBuiltin();
  if(b){
    const words=b.words.filter(w=>libLevel==='all'||w.level===libLevel);
    libMain.innerHTML=`<div class="draw-lib-title"><h3>${escapeHtml(b.name)}</h3><span class="draw-lib-tag">内置</span></div><p class="draw-lib-note">内置的词不能改。不想出这个种类的题，在设置里把它的勾去掉就行。难度是按字数、常不常见、好不好画分的。</p>${levelChips(b.words)}<ul class="draw-lib-chips">${words.map(w=>`<li class="lv-${w.level}" title="${LEVEL_NAMES[w.level]}">${escapeHtml(w.word)}</li>`).join('')}</ul>`;
    return;
  }
  // 重画前先记住粘贴框里还没加进去的字
  const box=libMain.querySelector('#draw-lib-text');if(box){libDraft=box.value;libDraftLevel=libMain.querySelector('#draw-lib-level').value;}
  if(!c){libMain.innerHTML='<p class="draw-lib-empty">左边点一个种类看里面的词；想加自己的词，先在左上角写个种类名字（比如「动物」「食物」「成语」）点「加种类」。</p>';return;}
  const used=game?.config.topics.includes(c.id);
  const words=c.words.filter(w=>libLevel==='all'||w.level===libLevel);
  const r=libResult&&libResult.id===c.id?libResult:null;
  libMain.innerHTML=`<div class="draw-lib-title"><input id="draw-lib-name" value="${escapeHtml(c.name)}" maxlength="10" aria-label="种类名字" autocomplete="off"><button type="button" class="button white-button" id="draw-lib-rename">改名</button><button type="button" class="button white-button draw-lib-danger" id="draw-lib-delete">删除这个种类</button></div>
    ${used?'':`<p class="draw-lib-warn">出题现在没用上这个种类。<button type="button" class="text-button" id="draw-lib-use">在设置里勾上它</button></p>`}
    <div class="draw-lib-add"><label for="draw-lib-text">批量加词：一行一个，后面可以空一格写难度（简单 / 普通 / 困难），重复的词会自动去掉</label><textarea id="draw-lib-text" rows="5" placeholder="熊猫 简单&#10;长颈鹿&#10;画蛇添足 困难">${escapeHtml(libDraft)}</textarea>
    <div class="draw-lib-add-row"><label>没写难度的算<select id="draw-lib-level">${levelOptions(libDraftLevel)}</select></label><button type="button" class="button dark-button" id="draw-lib-add">加进去</button></div>
    ${r?`<p class="draw-lib-result" data-tone="${r.tone}">${escapeHtml(r.text)}</p>`:''}</div>
    ${c.words.length?levelChips(c.words):''}
    <ul class="draw-lib-words">${c.words.length?words.map(w=>`<li data-lib-word="${escapeHtml(w.word)}">${libEditing===w.word?`<input class="draw-lib-edit" value="${escapeHtml(w.word)}" maxlength="12" aria-label="改词">`:`<button type="button" class="draw-lib-word" data-lib-edit title="点一下改字">${escapeHtml(w.word)}</button>`}<select data-lib-word-level aria-label="${escapeHtml(w.word)} 的难度" class="lv-${w.level}">${levelOptions(w.level)}</select><button type="button" class="draw-lib-remove" data-lib-remove aria-label="删除 ${escapeHtml(w.word)}">删除</button></li>`).join('')||'<li class="draw-lib-none">这个难度下没有词</li>':'<li class="draw-lib-none">这个种类还没有词，在上面粘贴进去，一行一个</li>'}</ul>`;
  if(libEditing){const input=libMain.querySelector('.draw-lib-edit');input?.focus();input?.select();}
}
async function libAction(input){
  if(libBusy)return null;libBusy=true;
  try{const result=await api('/api/draw-guess/library',input);lib={...lib,...result.library};return result;}
  finally{libBusy=false;renderLibrary();}
}
async function openLibrary(){
  lib=await api('/api/draw-guess/library');
  if(!libPick||!libCategory()&&!libBuiltin())libPick=lib.categories[0]?.id||(lib.builtin[0]?'b:'+lib.builtin[0].id:'');
  libEditing=null;libResult=null;renderLibrary();
  if(!libDialog.open)libDialog.showModal();
}
$('#draw-library-open').onclick=run(openLibrary);
$('#draw-lib-new').addEventListener('submit',run(async event=>{
  const input=event.target.elements.name,name=input.value.trim();
  if(!name)throw new Error('先写上种类名字，比如「动物」');
  const result=await libAction({action:'add_category',name});if(!result)return;
  input.value='';libPick=result.id;libLevel='all';libResult=null;renderLibrary();
  libMain.querySelector('#draw-lib-text')?.focus();toast(`已加种类「${name}」，现在可以往里面加词了`);
}));
libDialog.addEventListener('click',safe(async event=>{
  const t=event.target;
  const pick=t.closest('[data-lib-pick]');if(pick){if(pick.dataset.libPick!==libPick){const box=$('#draw-lib-text');if(box?.value.trim()&&!confirm('粘贴框里还有没加进去的词，换种类会清掉。确定换吗？'))return;libDraft='';}libPick=pick.dataset.libPick;libLevel='all';libEditing=null;libResult=null;const box=$('#draw-lib-text');if(box)box.value='';return renderLibrary();}
  const level=t.closest('[data-lib-level]');if(level){libLevel=level.dataset.libLevel;return renderLibrary();}
  const c=libCategory();if(!c)return;
  if(t.closest('#draw-lib-add')){
    const text=$('#draw-lib-text').value;
    const result=await libAction({action:'add_words',id:c.id,text,level:$('#draw-lib-level').value});if(!result)return;
    const parts=[`加了 ${result.added.length} 个词`];
    if(result.duplicates.length)parts.push(`${result.duplicates.length} 个重复的自动去掉了（${result.duplicates.slice(0,5).join('、')}${result.duplicates.length>5?'…':''}）`);
    if(result.full)parts.push(`${result.full} 个没加：词库满了（每个种类最多 ${lib.limits.words} 个词）`);
    if(result.bad.length)parts.push(`${result.bad.length} 行没加：${result.bad[0].reason}（没加的留在框里，改好再点一次）`);
    libResult={id:c.id,text:parts.join('；'),tone:result.bad.length||result.full||!result.added.length?'warn':'ok'};
    // 加进去的从框里拿掉，没加成的留着改
    $('#draw-lib-text').value=result.bad.map(b=>b.line).join('\n');
    renderLibrary();
    return;
  }
  if(t.closest('#draw-lib-rename')){const name=$('#draw-lib-name').value.trim();if(name===c.name)return;if(await libAction({action:'rename_category',id:c.id,name}))toast(`改名为「${name}」`);return;}
  if(t.closest('#draw-lib-delete')){
    if(!confirm(`删除种类「${c.name}」和里面的 ${c.words.length} 个词？删了找不回来。`))return;
    if(await libAction({action:'delete_category',id:c.id})){libPick=lib.categories[0]?.id||'';renderLibrary();toast(`已删除「${c.name}」`);}
    return;
  }
  if(t.closest('#draw-lib-use')){
    chosenTopics.add(c.id);
    if(dirty||TIMED.includes(game.phase)||game.phase==='paused'){render();toast(TIMED.includes(game.phase)||game.phase==='paused'?'游戏进行中不能改出题设置，结束后再勾':'已在设置里勾上，记得点「保存设置」');return;}
    await action({action:'configure',config:{topics:[...chosenTopics].filter(id=>game.topic_list.some(x=>x.id===id))}});configStamp='';render();renderLibrary();toast(`出题已用上「${c.name}」`);return;
  }
  const row=t.closest('[data-lib-word]');if(!row)return;
  libResult=null;
  const word=row.dataset.libWord;
  if(t.closest('[data-lib-edit]')){libEditing=word;return renderLibrary();}
  if(t.closest('[data-lib-remove]')){if(await libAction({action:'delete_words',id:c.id,words:[word]}))toast(`已删除「${word}」`);}
}));
libDialog.addEventListener('change',safe(async event=>{
  const select=event.target.closest('[data-lib-word-level]'),c=libCategory();if(!select||!c)return;
  libResult=null;
  await libAction({action:'update_word',id:c.id,word:select.closest('[data-lib-word]').dataset.libWord,level:select.value});
}));
// 改字：回车或点别处保存，Esc 取消
async function finishEdit(input,save){
  const c=libCategory(),word=libEditing;if(!c||word===null)return;
  libEditing=null;
  const next=input.value.trim();
  if(!save||next===word){renderLibrary();return;}
  try{await libAction({action:'update_word',id:c.id,word,new_word:next});}catch(error){toast(error.message,true);}
}
libDialog.addEventListener('keydown',event=>{
  const input=event.target.closest('.draw-lib-edit');
  if(input&&(event.key==='Enter'||event.key==='Escape')){event.preventDefault();event.stopPropagation();finishEdit(input,event.key==='Enter');}
  if(event.target.id==='draw-lib-text'&&event.key==='Enter'&&event.ctrlKey){event.preventDefault();$('#draw-lib-add').click();}
});
libDialog.addEventListener('focusout',event=>{const input=event.target.closest?.('.draw-lib-edit');if(input&&libEditing!==null)finishEdit(input,true);});
