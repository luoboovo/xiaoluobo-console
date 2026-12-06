import {$,api,toast,escapeHtml} from './console-shared.js';

// 授权：配置 → 授权。显示本机机器码，粘贴激活码解锁收费功能；锁着的功能在各页面上显示 🔒。
let state=null,busy=false;
export const licenseAllows=id=>!state||!state.locked.includes(id);
export function openLicense(){
  const dialog=$('#settings-dialog');if(!dialog.open)dialog.showModal();
  $('#license-section').scrollIntoView({block:'start'});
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
    status.textContent=paid.length?`还没有授权：有 ${state.locked.length} 个功能需要授权才能用。买了兑换码就填在下面；也可以把机器码发给小萝卜。`:'现在所有功能都能直接用。买了兑换码就填在下面；也可以把机器码发给小萝卜。';
  }else status.textContent=`${l.error}。可以粘贴新的激活码。`;
  if(l.status==='ok'&&l.days_left!=null&&l.days_left<=7)status.textContent+=' · 快到期了，记得续费';
  const shown=[...new Set([...paid,...(l.status==='ok'&&l.features[0]!=='*'?l.features:[])])].filter(id=>state.features.some(f=>f.id===id));
  $('#license-features').innerHTML=l.status==='ok'&&l.features[0]==='*'?'<span class="license-chip open">全部功能已解锁</span>'
    :shown.map(id=>{const open=!state.locked.includes(id);return `<span class="license-chip ${open?'open':''}">${open?'✓':'🔒'} ${escapeHtml(nameOf(id))}</span>`;}).join('');
  $('#license-remove').hidden=l.status==='none';
  $('#license-policy').textContent=state.policy_error?`收费清单没更新成功：${state.policy_error}`:'';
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
