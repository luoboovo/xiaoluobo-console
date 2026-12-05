const path=require('node:path');

// 桌面版点歌台的「听电脑声音」：开一个看不见的窗口录系统回放的声音（Windows 的 loopback），
// 算出音量和频谱，交给服务器广播给点歌台画面，CD 唱片就跟着声音转、跳。
// 只在点歌台开了 CD 唱片机时运行；关掉就把窗口关了，不占资源。
// setDevice(名字)：改录某个录音设备（机架的虚拟声卡），'' = 录电脑回放；watch(fn) 收录音设备列表和录音状态。
function createAudioMeter({BrowserWindow,session,desktopCapturer,ipcMain,pageUrl,log=()=>{}}){
  const partition='xiaoluobo-song-meter';
  const meterSession=session.fromPartition(partition);
  // 页面要录屏时直接给第一个屏幕 + 系统声音，不弹选择框
  meterSession.setDisplayMediaRequestHandler((request,callback)=>{
    desktopCapturer.getSources({types:['screen']}).then(sources=>callback(sources[0]?{video:sources[0],audio:'loopback'}:{})).catch(()=>callback({}));
  });
  meterSession.setPermissionRequestHandler((contents,permission,callback)=>callback(permission==='media'||permission==='display-capture'));
  // 列录音设备要看得到名字：这个隐藏窗口一直有录音权限
  meterSession.setPermissionCheckHandler((contents,permission)=>permission==='media');
  let win=null,onFrame=null,retry=null,device='',info={devices:[],device:'',error:''};const watchers=new Set();
  const tell=next=>{const before=JSON.stringify(info);info={...info,...next};if(JSON.stringify(info)!==before)for(const fn of watchers)try{fn(info);}catch{}};
  const wanted=()=>!!onFrame;
  const fromMeter=event=>win&&!win.isDestroyed()&&event.sender===win.webContents;
  ipcMain.on('song-meter-frame',(event,data)=>{
    if(!fromMeter(event)||!onFrame||!data||typeof data!=='object')return;
    const level=Number(data.level);const bands=Array.isArray(data.bands)?data.bands.slice(0,16).map(v=>Math.max(0,Math.min(1,Number(v)||0))):[];
    if(Number.isFinite(level))onFrame({level:Math.max(0,Math.min(1,level)),bands});
  });
  ipcMain.on('song-meter-devices',(event,list)=>{
    if(!fromMeter(event)||!Array.isArray(list))return;
    tell({devices:[...new Set(list.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim().slice(0,100)))].slice(0,40)});
  });
  ipcMain.on('song-meter-status',(event,data)=>{if(fromMeter(event)&&data&&typeof data==='object')tell({device:String(data.device||'').slice(0,100),error:String(data.error||'').slice(0,200)});});
  ipcMain.on('song-meter-ended',event=>{if(fromMeter(event)){close();again();}});
  function close(){const old=win;win=null;if(old&&!old.isDestroyed())old.destroy();}
  function again(){clearTimeout(retry);if(wanted())retry=setTimeout(open,10000);}
  async function open(){
    if(!wanted()||win)return;
    // 服务器还没开好（刚启动时）：等一秒再来
    const url=pageUrl();if(!url){clearTimeout(retry);retry=setTimeout(open,1000);return;}
    const current=win=new BrowserWindow({show:false,width:200,height:120,skipTaskbar:true,webPreferences:{partition,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,preload:path.join(__dirname,'audio-meter-preload.cjs')}});
    current.on('closed',()=>{if(win===current){win=null;again();}});
    try{
      await current.loadURL(url);
      await current.webContents.executeJavaScript(`window.startMeter(${JSON.stringify(device)})`,true);
    }catch(error){
      log('warn','song.audio_meter_failed',{error:String(error?.message||error).slice(0,200)});
      if(win===current){close();again();}
    }
  }
  return {
    owns:target=>!!win&&target===win,
    start(listener){onFrame=listener;open();},
    stop(){onFrame=null;clearTimeout(retry);if(win&&!win.isDestroyed())win.webContents.executeJavaScript('window.stopMeter()').catch(()=>{});close();tell({device:'',error:''});},
    // 换录哪一路：正在录就关掉重开（马上重开，不等 10 秒）
    setDevice(name){
      const next=String(name||'').slice(0,100);if(next===device)return;
      device=next;tell({device:next,error:''});
      if(wanted()){clearTimeout(retry);close();open();}
    },
    watch(fn){watchers.add(fn);fn(info);return()=>watchers.delete(fn);}
  };
}
module.exports={createAudioMeter};
