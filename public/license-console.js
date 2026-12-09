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
  if(l.status==='ok'){
    const until=l.expires?`到期：${l.expires}（还剩 ${l.days_left} 天）`:'永久有效';
    status.textContent=`已授权${l.customer?`给「${l.customer}」`:''} · ${until}`;
  }else if(l.status==='none'){
    status.textContent=paid.length?`下面 ${state.locked.length} 个功能要授权才能用。买了兑换码，填进最下面的「激活授权」就行；也可以把机器码发给小萝卜。`:'现在所有功能都能直接用。';
  }else status.textContent=`${l.error}。可以粘贴新的激活码。`;
  if(l.status==='ok'&&l.days_left!=null&&l.days_left<=7)status.textContent+=' · 快到期了，记得续费';
  // 授权状态：标题旁和左边菜单上的小标签
  const soon=l.status==='ok'&&l.days_left!=null&&l.days_left<=7;
  const [badgeText,badgeTone]=l.status==='ok'?[soon?'快到期':'已授权',soon?'wait':'ok']:l.status==='none'?(state.locked.length?[`未授权 · ${state.locked.length} 个功能锁着`,'wait']:['不需要授权','ok']):[l.status==='expired'?'已过期':'授权无效','bad'];
  for(const [id,text] of [['#license-badge',badgeText],['#license-nav-badge',badgeText.split(' · ')[0]]]){const el=$(id);el.hidden=false;el.textContent=text;el.className=`${id==='#license-badge'?'settings-badge':'settings-tab-badge'} ${badgeTone}`;}
  const shown=[...new Set([...paid,...(l.status==='ok'&&l.features[0]!=='*'?l.features:[])])].filter(id=>state.features.some(f=>f.id===id));
  $('#license-features-head').querySelector('h4').textContent=l.status==='ok'?'授权包含的功能':'需要授权的功能';
  $('#license-features').innerHTML=l.status==='ok'&&l.features[0]==='*'?'<div class="license-card open"><b>全部功能已解锁</b></div>':featureCards(shown);
  $('#license-remove').hidden=l.status==='none';
  $('#license-policy').textContent=state.policy_error?`收费清单没更新成功：${state.policy_error}`:'';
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
    return `<div class="license-card ${open?'open':''}"><div class="license-card-head"><b>${escapeHtml(group.title)}</b>${count}<span class="license-card-state">${open?'已解锁':'需要授权'}</span></div>${group.items.length?`<p>${group.items.map(escapeHtml).join('、')}</p>`:''}</div>`;
  }).join('');
}
// 激活方式：兑换码 / 激活码，一次只显示一种
for(const button of document.querySelectorAll('[data-license-mode]'))button.addEventListener('click',()=>{
  for(const other of document.querySelectorAll('[data-license-mode]')){const on=other===button;other.classList.toggle('active',on);other.setAttribute('aria-selected',String(on));}
  for(const pane of document.querySelectorAll('[data-license-pane]'))pane.hidden=pane.dataset.licensePane!==button.dataset.licenseMode;
});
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
  toast('激活成功');
}));
$('#license-redeem').addEventListener('click',()=>run(async()=>{
  const code=$('#license-redeem-code').value.trim();
  if(!code)throw new Error('请先填兑换码');
  const button=$('#license-redeem'),label=button.textContent;button.textContent='兑换中…';
  try{const result=await api('/api/license/redeem',{code});render(result.license);$('#license-redeem-code').value='';toast('兑换成功，已经激活啦');}
  finally{button.textContent=label;}
}));
$('#license-redeem-code').addEventListener('keydown',event=>{if(event.key==='Enter')$('#license-redeem').click();});
$('#license-remove').addEventListener('click',()=>run(async()=>{
  if(!confirm('删除这台电脑上的授权？收费功能会被锁上，之后可以重新粘贴激活码。'))return;
  render((await api('/api/license/remove',{})).license);toast('授权已删除');
}));
$('#license-refresh').addEventListener('click',()=>run(async()=>{
  const result=await api('/api/license/refresh',{});render(result.license);
  toast(result.license.policy_error?result.license.policy_error:'已是最新的收费清单',!!result.license.policy_error);
}));
