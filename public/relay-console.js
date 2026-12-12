import {$,api,toast,escapeHtml} from './console-shared.js';
import {openLicense} from './license-console.js';

// 观众扫码：你画我猜、像素大富翁最上面的设置条里各有一块，共用这里。
// 默认走小萝卜的服务器（lib/relay-client.cjs 会自己连）；局域网、自己的内网穿透收在「其他方式」里。
// 状态变了就发 scan-links，让两个页面重新读链接和二维码。
const mains=[...document.querySelectorAll('[data-relay-main]')],toggles=[...document.querySelectorAll('[data-relay-toggle]')],views=new Map();
let state=null,busy=false;
function render(next){
  if(next){const changed=!state||state.online!==next.online||state.enabled!==next.enabled||state.locked!==next.locked;state=next;if(changed)dispatchEvent(new Event('scan-links'));}
  // 大按钮：要激活、或者被手动关掉时才出现；连着的时候没什么要点的
  for(const button of mains){
    button.hidden=!state?.available||!(state.locked||!state.enabled&&!state.auto);button.disabled=busy;
    button.textContent=state?.locked?'🔒 去激活外网扫码':'打开外网扫码';
  }
  for(const button of toggles){button.hidden=!state?.available||state.locked;button.disabled=busy;button.textContent=state?.enabled?'关闭外网扫码':'打开外网扫码';}
  for(const prefix of views.keys())status(prefix);
}
// 一句话说清楚现在观众能不能扫
function describe(links,off){
  if(links.relay)return ['ok','✅ <b>外网扫码已经开好</b>：外地观众扫直播画面上的二维码就能进，什么都不用再设。'];
  if(links.external&&links.public_running)return ['ok','✅ 正在用<b>你自己的内网穿透地址</b>，外地观众扫二维码就能进。'];
  const lan=links.public_running?'现在只有连着<b>同一个 Wi-Fi</b> 的手机能扫。':'现在观众还扫不了。';
  if(state?.available){
    if(state.locked)return ['warn',`🔒 外网扫码需要授权，激活后会自动连好。${lan}`];
    if(state.status==='connecting'||state.status==='online')return ['wait','⏳ 正在连外网，几秒钟就好…'];
    if(state.error)return ['warn',`⚠️ ${escapeHtml(state.error)}。${lan}`];
    if(!state.enabled)return state.auto?['warn',off||lan]:['warn',`外网扫码被关掉了。${lan}`];
  }
  if(links.public_enabled&&!links.public_running)return ['warn','⚠️ 局域网扫码的端口没能打开（可能被占用），去「公网只读访问设置」换一个端口。'];
  return ['warn',lan];
}
function status(prefix){
  const {links,off}=views.get(prefix),note=$(`#${prefix}-link-note`),[tone,html]=describe(links,off);
  note.innerHTML=html;note.dataset.tone=tone;
  $(`#${prefix}-open-lan`).hidden=links.public_enabled||links.relay;
  // 用不了外网扫码时（没授权、这个版本没有），其他方式直接摊开
  const more=$(`#${prefix}-scan-more`),need=tone==='warn'&&!!state&&(!state.available||state.locked);
  if(more.dataset.need!==String(need)){more.dataset.need=need;more.open=need;}
}
// 一个游戏的扫码区。read：读链接；after：读完再做什么；off：还没开始连时怎么说
export function scanPanel(prefix,{read,qrUrl,off,newKey}){
  const $$=id=>$(`#${prefix}-${id}`);
  let links=null,qrLink='',dirty=false;
  const run=work=>async event=>{event?.preventDefault?.();try{await work(event);}catch(error){toast(error.message,true);}};
  async function load(){
    links=await read();views.set(prefix,{links,off});status(prefix);
    $$('link').value=links.links[0]||links.local;
    if(document.activeElement!==$$('external')&&!dirty)$$('external').value=links.external_address||'';
    $$('port-note').innerHTML=`内网穿透要转发到本机端口 <b>${links.port}</b>（不是 3181）。`;
    const qr=$$('qr'),link=links.links[0]||'';
    if(!link){qrLink='';qr.hidden=true;}
    else if(link!==qrLink){qrLink=link;try{const result=await api(qrUrl);if(qrLink===link){qr.src=result.image;qr.hidden=!result.image;}}catch{qrLink='';qr.hidden=true;}}
    return links;
  }
  const publicView=async external=>{const result=await api('/api/public-view',{enabled:true,port:links.port,external});if(result.error)throw new Error(result.error);await load();};
  $$('external').addEventListener('input',()=>{dirty=true;});
  $$('external').addEventListener('keydown',event=>{if(event.key==='Enter')$$('external-save').click();});
  $$('external-save').onclick=run(async()=>{
    if(!links)return;
    const external=$$('external').value.trim();await publicView(external);dirty=false;
    toast(!external?'已清空内网穿透地址':links.relay?'已保存；外网扫码开着，二维码还是用外网扫码的地址':'已换成你的内网穿透地址，二维码也更新了');
  });
  $$('open-lan').onclick=run(async()=>{if(!links)return;await publicView(links.external_address||'');toast(links.public_running?'同一个 Wi-Fi 的手机可以扫码了':'端口没能打开，可能被占用了',!links.public_running);});
  $$('open-settings').onclick=()=>$('#settings-button').click();
  $$('try').onclick=()=>{if(links)window.open(links.local,'_blank');};
  $$('link-copy').onclick=run(async()=>{if(!links)return;await navigator.clipboard.writeText($$('link').value);toast(links.links[0]?'链接已复制，发给观众就能打开':'复制的是本机地址，观众打不开',!links.links[0]);});
  $$('new-key').onclick=run(async()=>{if(!confirm('换新链接后旧链接马上失效，已经入座的观众要重新扫码。确定吗？'))return;await newKey();await load();toast('已换成新链接');});
  addEventListener('scan-links',()=>{if(links)load().catch(()=>{});});
  return {load,get links(){return links;}};
}
async function turn(enabled){
  if(busy||!state)return;
  if(state.locked)return openLicense();
  busy=true;render();
  try{render(await api('/api/relay',{enabled}));}
  catch(error){toast(error.message,true);}
  finally{busy=false;render();}
}
for(const button of mains)button.onclick=()=>turn(true);
for(const button of toggles)button.onclick=()=>turn(!state.enabled);
addEventListener('relay-state',event=>render(event.detail));
api('/api/relay').then(render).catch(()=>{});
