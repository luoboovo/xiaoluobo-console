import {api,toast,escapeHtml} from './console-shared.js';
import {state as consoleState} from './app.js';

// 挂机踢人卡片：每个有报名名单的游戏右侧一张（<article class="idle-kick-card" data-idle-game="dice">），
// 勾选/改分钟马上保存；服务器每 15 秒检查一次。
let snapshot=null;
const cards=()=>[...document.querySelectorAll('.idle-kick-card[data-idle-game]')];
const clock=time=>new Date(time).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});

function build(card){
  card.innerHTML=`<div class="lottery-card-title"><h2>挂机踢人</h2></div>
<label class="idle-kick-switch"><input type="checkbox" name="on"><span>报名的观众挂机就自动踢出</span></label>
<div class="lottery-field-pair idle-kick-tiers"><label>第一档 / 分钟<input name="first" type="number" min="1" max="59" step="1" required></label><label>第二档 / 分钟<input name="second" type="number" min="2" max="60" step="1" required></label></div>
<p class="lottery-help">发弹幕、送礼、点赞都算在玩。超过第一档没动静：不在直播间就踢，还在就留着；超过第二档：在不在直播间都踢。踢人不打断游戏，轮到他就跳到下一位；被踢的人回来还能再报名。主播自己不会被踢。</p>
<p class="lottery-help idle-kick-note" hidden></p>
<ul class="idle-kick-recent" hidden></ul>`;
  const game=card.dataset.idleGame,on=card.querySelector('[name=on]'),first=card.querySelector('[name=first]'),second=card.querySelector('[name=second]');
  const save=async body=>{
    card.classList.add('saving');
    try{const result=await api('/api/idle-kick/action',{action:'configure',game,...body});snapshot=result.state;toast(body.on===true?'已开启挂机踢人':body.on===false?'已关闭挂机踢人':'挂机时间已保存');}
    catch(error){toast(error.message,true);}
    finally{card.classList.remove('saving');render();}
  };
  on.addEventListener('change',()=>save({on:on.checked}));
  const minutes=()=>{
    const a=Number(first.value),b=Number(second.value);
    if(!Number.isInteger(a)||!Number.isInteger(b))return toast('分钟数要填整数',true);
    save({first:a,second:b});
  };
  first.addEventListener('change',minutes);second.addEventListener('change',minutes);
  card.dataset.built='1';
}
function render(){
  if(!snapshot)return;
  const douyin=consoleState?.config?.platform==='douyin';
  for(const card of cards()){
    if(!card.dataset.built)build(card);
    const rule=snapshot.games?.[card.dataset.idleGame];if(!rule)continue;
    const on=card.querySelector('[name=on]'),first=card.querySelector('[name=first]'),second=card.querySelector('[name=second]');
    on.checked=rule.on;
    // 正在输入的分钟数不覆盖
    if(document.activeElement!==first)first.value=rule.first;
    if(document.activeElement!==second)second.value=rule.second;
    card.classList.toggle('off',!rule.on);
    const note=card.querySelector('.idle-kick-note');
    note.hidden=!(rule.on&&douyin);
    note.textContent='抖音暂时查不到谁在直播间，所以第一档不会踢人，只按第二档踢。';
    const recent=(snapshot.recent||[]).filter(item=>item.game===card.dataset.idleGame).slice(0,3),list=card.querySelector('.idle-kick-recent');
    list.hidden=!recent.length;
    list.innerHTML=recent.map(item=>`<li><time>${clock(item.time)}</time> 踢出 <strong>${escapeHtml(item.name)}</strong> · ${escapeHtml(item.reason)}</li>`).join('');
  }
}
window.addEventListener('idle-kick-state',event=>{snapshot=event.detail;render();});
window.addEventListener('console-state',render);
api('/api/idle-kick/state').then(state=>{if(!snapshot){snapshot=state;render();}}).catch(()=>{});
