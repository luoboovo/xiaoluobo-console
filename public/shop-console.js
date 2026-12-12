import {$,api,toast,escapeHtml} from './console-shared.js';
import {openLicense} from './license-console.js';

// 自助下单：去爱发电付款 → 爱发电自动发兑换码 → 回来填上就解锁。商品列表在 lib/shop.cjs。
// 两个地方显示：「配置 → 授权」里的购买卡片（#license-shop），和上锁功能自己页面顶上的一条（[data-shop="功能编号"]）。
// 有专门商品的去商品页，没有的去小萝卜的爱发电主页。
let items=[],home='',license=null;
const nameOf=id=>license.features.find(f=>f.id===id)?.name||id;
const itemOf=feature=>items.find(item=>item.features.includes(feature));
// 锁着 → 购买；过期了 → 续费；快到期 → 提醒；用得好好的 → 不显示
function needs(features){
  if(!license)return '';
  const locked=features.filter(id=>license.locked.includes(id));
  if(locked.length)return locked.some(id=>license.terms[id]?.ended)?'renew':'buy';
  return features.some(id=>license.terms[id]?.soon)?'soon':'';
}
function noteOf(item,need){
  const terms=item.features.map(id=>license.terms[id]).filter(Boolean);
  if(need==='soon'){const term=terms.filter(x=>x.soon).sort((a,b)=>a.expires<b.expires?-1:1)[0];return `${term.expires} 到期（还剩 ${term.days_left} 天）。天数从兑换那天开始算，不会和剩下的叠加，码可以先买好，到期再填。`;}
  if(need==='renew')return `${terms.map(x=>x.ended).filter(Boolean).sort().at(-1)} 已经到期，再买一份就能接着用。`;
  const locked=item.features.filter(id=>license.locked.includes(id));
  return item.features.length>1?`开通：${locked.map(nameOf).join('、')}`:'买完就能用机器人的功能。';
}
const row=(name,note,buy,label)=>`<li><div><b>${escapeHtml(name)}</b><span>${escapeHtml(note)}</span></div><div class="shop-actions"><button class="button dark-button" type="button" data-shop-buy="${escapeHtml(buy)}">${label} ↗</button><button class="text-button" type="button" data-shop-copy="${escapeHtml(buy)}">复制链接</button></div></li>`;
function render(){
  const box=$('#license-shop'),shown=items.map(item=>({item,need:needs(item.features)})).filter(x=>x.need);
  // 锁着、又没有专门商品的功能（机器人的子功能算在机器人里）
  const others=license?license.locked.filter(id=>!id.includes('.')&&!itemOf(id)):[];
  box.hidden=!shown.length&&!others.length;
  if(!box.hidden)box.innerHTML=`<div class="shop-head"><b>自己下单，自动发兑换码</b><span>不用等我在线，付完款马上能用。</span></div>
    <ul class="shop-items">${shown.map(({item,need})=>row(item.name,noteOf(item,need),item.id,need==='buy'?'去购买':'去续费')).join('')}${others.length?row(others.map(nameOf).join('、'),'还没有单独上架，到我的爱发电主页看看，或者直接联系我。','home','去爱发电主页'):''}</ul>
    <ol class="shop-steps"><li><b>去付款</b>点「去购买」，浏览器会打开爱发电（要先登录爱发电）</li><li><b>拿兑换码</b>付款后爱发电自动把兑换码发给你</li><li><b>回来填</b>填进下面的「激活授权」，马上解锁</li></ol>
    <button class="text-button" type="button" data-contact-open>没收到码、填不上？带上订单号联系我</button>`;
  for(const bar of document.querySelectorAll('[data-shop]')){
    const feature=bar.dataset.shop,item=itemOf(feature),features=[feature],need=needs(features),ok=license&&(item||home);
    bar.hidden=!ok||!need||need==='soon';if(bar.hidden)continue;
    const text=item?bar.dataset.shopText||'可以自动下单：去爱发电付款，自动发兑换码，填上就能用。':'到我的爱发电主页看看有没有上架，或者直接联系我开通。';
    bar.innerHTML=`<div class="shop-bar-text"><b>🔒 ${escapeHtml(bar.dataset.shopName||nameOf(feature))}${need==='renew'?'已经到期':'需要授权'}</b><span>${escapeHtml(text)}</span></div><div class="shop-actions"><button class="button dark-button" type="button" data-shop-buy="${item?escapeHtml(item.id):'home'}">${!item?'去爱发电主页':need==='renew'?'去续费':'去购买'} ↗</button><button class="button white-button" type="button" data-shop-code>我有兑换码</button><button class="text-button" type="button" data-contact-open>有问题联系我</button></div>`;
  }
}
// 打开授权页，光标放到兑换码框里
function enterCode(){
  openLicense();
  document.querySelector('[data-license-mode="redeem"]').click();
  $('#license-redeem-code').scrollIntoView({block:'center'});$('#license-redeem-code').focus({preventScroll:true});
}
const urlOf=id=>id==='home'?home:items.find(item=>item.id===id)?.url;
document.addEventListener('click',async event=>{
  if(event.target.closest('[data-shop-code]'))return enterCode();
  const buy=event.target.closest('[data-shop-buy]'),copy=event.target.closest('[data-shop-copy]'),url=urlOf(buy?.dataset.shopBuy||copy?.dataset.shopCopy);
  if(!url)return;
  if(copy){
    try{await navigator.clipboard.writeText(url);toast('链接已复制，用手机或浏览器打开都行');}catch{toast('复制失败',true);}
    return;
  }
  window.open(url,'_blank','noopener');
  // 联系方式里点的只是去主页逛逛，不用跳到填码的地方
  if(buy.closest('#contact-dialog'))return;
  enterCode();toast('已在浏览器打开爱发电，付完款把兑换码填到这里');
});
addEventListener('license-state',event=>{license=event.detail;render();});
(async()=>{
  try{({items,home}=await api('/api/shop'));license=license||await api('/api/license');render();}catch{}
})();
