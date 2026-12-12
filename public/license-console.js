import {$,api,toast,escapeHtml} from './console-shared.js';

// 授权：配置 → 授权。显示本机机器码，粘贴激活码解锁收费功能；锁着的功能在各页面上显示 🔒。
let state=null,busy=false;
export const licenseAllows=id=>!state||!state.locked.includes(id);
export function openLicense(){
  const dialog=$('#settings-dialog');if(!dialog.open)dialog.showModal();
  document.querySelector('[data-settings-pane="license"]')?.click();
  load();
}
const nameOf=id=>state?.features.find(f=>f.id===id)?.name||id;
function render(next){
  if(next)state=next;if(!state)return;
  const l=state.license,paid=state.paid;
  $('#license-machine').textContent=state.machine;
  const status=$('#license-status');
  status.classList.toggle('license-bad',['expired','revoked','machine','invalid'].includes(l.status));
  const valid=state.licenses.filter(item=>item.status==='ok'),terms=Object.values(state.terms),soon=terms.some(term=>term.soon);
  if(l.status==='ok'){
    const until=valid.length>1?`共 ${valid.length} 份授权，每个功能各算各的时间`:l.expires?`到期：${l.expires}（还剩 ${l.days_left} 天）`:'永久有效';
    status.textContent=`已授权${l.customer?`给「${l.customer}」`:''} · ${until}`;
  }else if(l.status==='none'){
    status.textContent=paid.length?`下面 ${state.locked.length} 个功能要授权才能用。有兑换码就填进最下面的「激活授权」；也可以把机器码发给小萝卜。`:'现在所有功能都能直接用。';
  }else status.textContent=`${l.error}。可以粘贴新的激活码。`;
  if(l.status==='ok'&&soon)status.textContent+=valid.length>1?' · 有功能快到期了，记得续费':' · 快到期了，记得续费';
  // 授权状态：标题旁和左边菜单上的小标签
  const [badgeText,badgeTone]=l.status==='ok'?[soon?'快到期':'已授权',soon?'wait':'ok']:l.status==='none'?(state.locked.length?[`未授权 · ${state.locked.length} 个功能锁着`,'wait']:['不需要授权','ok']):[l.status==='expired'?'已过期':'授权无效','bad'];
  for(const [id,text] of [['#license-badge',badgeText],['#license-nav-badge',badgeText.split(' · ')[0]]]){const el=$(id);el.hidden=false;el.textContent=text;el.className=`${id==='#license-badge'?'settings-badge':'settings-tab-badge'} ${badgeTone}`;}
  const shown=[...new Set([...paid,...(l.status==='ok'&&l.features[0]!=='*'?l.features:[])])].filter(id=>state.features.some(f=>f.id===id));
  $('#license-features-head').querySelector('h4').textContent=l.status==='ok'?'授权包含的功能':'需要授权的功能';
  $('#license-features').innerHTML=l.status==='ok'&&l.features[0]==='*'&&valid.length===1?'<div class="license-card open"><b>全部功能已解锁</b></div>':featureCards(shown);
  $('#license-remove').hidden=l.status==='none';
  $('#license-policy').textContent=state.policy_error?`收费清单没更新成功：${state.policy_error}`:'';
}
// 这张卡用到哪天：里面几项到期日不一样时，写最早的那个。
function termText(ids){
  const terms=ids.map(id=>state.terms[id]).filter(Boolean),live=terms.filter(term=>'expires' in term),ended=terms.filter(term=>term.ended);
  if(ids.some(id=>state.locked.includes(id)))return ended.length?`${ended.map(term=>term.ended).sort().at(-1)} 已到期`:'';
  if(!live.length)return '';
  const dated=live.filter(term=>term.expires).sort((a,b)=>a.expires<b.expires?-1:1);
  if(!dated.length)return '永久有效';
  const mixed=dated.length<live.length||dated.at(-1).expires!==dated[0].expires;
  return `${mixed?'最早的一项到期':'到期'}：${dated[0].expires}（还剩 ${dated[0].days_left} 天）`;
}
// 「机器人 · 欢迎进场」这类子功能收进「直播机器人」一张卡里，不再一个个小标签挤成一堆。
function featureCards(ids){
  const groups=new Map();
  for(const id of ids){
    const name=nameOf(id),match=name.match(/^(.+?) · (.+)$/),key=match?match[1]:name;
    if(!groups.has(key))groups.set(key,{title:key,items:[],ids:[]});
    const group=groups.get(key);group.ids.push(id);if(match)group.items.push(match[2]);
  }
  // 子功能组并到名字以它结尾的主功能上（「机器人」并到「直播机器人」）
  for(const [key,group] of groups)if(group.items.length&&!group.ids.some(id=>!/ · /.test(nameOf(id)))){
    const parent=[...groups.values()].find(other=>other!==group&&!other.items.length&&other.title.endsWith(key));
    if(parent){parent.items.push(...group.items);parent.ids.push(...group.ids);groups.delete(key);}
  }
  return [...groups.values()].map(group=>{
    const locked=group.ids.filter(id=>state.locked.includes(id)).length,open=!locked;
    const count=group.items.length?`<small>含 ${group.items.length} 项</small>`:'';
    return `<div class="license-card ${open?'open':''}"><div class="license-card-head"><b>${escapeHtml(group.title)}</b>${count}<span class="license-card-state">${open?'已解锁':'需要授权'}</span></div>${group.items.length?`<p>${group.items.map(escapeHtml).join('、')}</p>`:''}${termText(group.ids)?`<p class="license-card-term${group.ids.some(id=>state.terms[id]?.soon)?' soon':''}">${escapeHtml(termText(group.ids))}</p>`:''}</div>`;
  }).join('');
}
// 激活方式：兑换码 / 激活码，一次只显示一种
for(const button of document.querySelectorAll('[data-license-mode]'))button.addEventListener('click',()=>{
  for(const other of document.querySelectorAll('[data-license-mode]')){const on=other===button;other.classList.toggle('active',on);other.setAttribute('aria-selected',String(on));}
  for(const pane of document.querySelectorAll('[data-license-pane]'))pane.hidden=pane.dataset.licensePane!==button.dataset.licenseMode;
});
// 「兑换成功：像素大富翁，可以用到 2026-12-14」
function doneText(title,done){
  if(!done)return title;
  const names=done.features[0]==='*'?['全部功能']:[...new Set(done.features.map(id=>nameOf(id.split('.')[0])))];
  return `${title}：${names.slice(0,4).join('、')}${names.length>4?' 等':''}，${done.expires?`可以用到 ${done.expires}`:'永久有效'}`;
}
async function load(){try{render(await api('/api/license'));}catch(error){$('#license-status').textContent='无法读取：'+error.message;}}
async function run(work){
  if(busy)return;busy=true;
  for(const id of ['#license-activate','#license-redeem','#license-remove','#license-refresh'])$(id).disabled=true;
  try{await work();}catch(error){toast(error.message,true);}
  finally{busy=false;for(const id of ['#license-activate','#license-redeem','#license-remove','#license-refresh'])$(id).disabled=false;}
}
addEventListener('license-state',event=>render(event.detail));
$('#settings-button').addEventListener('click',load);
$('#license-copy').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(state?.machine||$('#license-machine').textContent);toast('机器码已复制，发给小萝卜就行');}
  catch{toast('复制失败，请手动选中机器码复制',true);}
});
$('#license-activate').addEventListener('click',()=>run(async()=>{
  const code=$('#license-code').value.trim();
  if(!code)throw new Error('请先粘贴激活码');
  const result=await api('/api/license/activate',{code});
  render(result.license);$('#license-code').value='';
  toast(doneText('激活成功',result.license.activated));
}));
$('#license-redeem').addEventListener('click',()=>run(async()=>{
  const code=$('#license-redeem-code').value.trim();
  if(!code)throw new Error('请先填兑换码');
  const button=$('#license-redeem'),label=button.textContent;button.textContent='兑换中…';
  try{const result=await api('/api/license/redeem',{code});render(result.license);$('#license-redeem-code').value='';toast(doneText('兑换成功',result.license.activated));}
  finally{button.textContent=label;}
}));
$('#license-redeem-code').addEventListener('keydown',event=>{if(event.key==='Enter')$('#license-redeem').click();});
$('#license-remove').addEventListener('click',()=>run(async()=>{
  if(!confirm('删除这台电脑上的全部授权？收费功能会被锁上，之后可以重新填兑换码或激活码。'))return;
  render((await api('/api/license/remove',{})).license);toast('授权已删除');
}));
$('#license-refresh').addEventListener('click',()=>run(async()=>{
  const result=await api('/api/license/refresh',{});render(result.license);
  toast(result.license.policy_error?result.license.policy_error:'已是最新的收费清单',!!result.license.policy_error);
}));
