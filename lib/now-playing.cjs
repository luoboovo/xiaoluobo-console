const {spawn}=require('node:child_process');
const {EventEmitter}=require('node:events');

// 读 Windows 的「正在播放」（系统媒体控制，音量弹窗里看到的那个）：QQ音乐、网易云、酷狗、Spotify、浏览器里放的歌，
// 只要播放器把歌名报给了 Windows 就能读到。开一个 PowerShell 常驻，每 1.5 秒打一行 JSON：[{app,title,artist,status}]。
// 只在 Windows 上能用；读不到（没装、被禁用、播放器不报）时 state.available=false，点歌台照常用。
const SCRIPT=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1'})[0]
function Wait-Op($op,[Type]$type){$task=$asTask.MakeGenericMethod($type).Invoke($null,@($op));[void]$task.Wait(5000);$task.Result}
$null=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
$mgr=Wait-Op ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
while($true){
  $list=@()
  foreach($s in $mgr.GetSessions()){
    try{$p=Wait-Op ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]);$list+=[pscustomobject]@{app=$s.SourceAppUserModelId;title=$p.Title;artist=$p.Artist;status=$s.GetPlaybackInfo().PlaybackStatus.ToString()}}catch{}
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject @($list)))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 1500
}`;
// 播放器 ID 换成好认的名字
const APPS=[[/qqmusic/i,'QQ音乐'],[/cloudmusic|netease/i,'网易云音乐'],[/kugou/i,'酷狗音乐'],[/kuwo/i,'酷我音乐'],[/spotify/i,'Spotify'],[/chrome/i,'Chrome'],[/msedge|edge/i,'Edge'],[/firefox/i,'Firefox'],[/zunemusic|music\.ui/i,'媒体播放器'],[/electron|claude/i,'浏览器']];
const appName=id=>APPS.find(([re])=>re.test(String(id||'')))?.[1]||String(id||'').replace(/\.exe$/i,'').split(/[!\\]/).pop().slice(0,20)||'播放器';
// 好几个播放器同时开着：正在放的优先，其次暂停的；同一档里先报的优先
function pick(list){
  const rank={Playing:0,Paused:1};
  const usable=(Array.isArray(list)?list:[]).filter(x=>x&&typeof x.title==='string'&&x.title.trim());
  usable.sort((a,b)=>(rank[a.status]??2)-(rank[b.status]??2));
  const x=usable[0];
  return x?{title:x.title.trim().slice(0,80),artist:String(x.artist||'').trim().slice(0,60),app:appName(x.app),playing:x.status==='Playing'}:null;
}

class NowPlaying extends EventEmitter{
  constructor({platform=process.platform,spawnProcess=spawn,retryMs=10000}={}){
    super();this.platform=platform;this.spawn=spawnProcess;this.retryMs=retryMs;
    this.child=null;this.wanted=false;this.timer=null;this.state={available:platform==='win32',running:false,track:null,error:''};
  }
  set(next){
    const before=JSON.stringify(this.state);this.state={...this.state,...next};
    if(JSON.stringify(this.state)!==before)this.emit('state',this.state);
  }
  start(){
    this.wanted=true;
    if(this.platform!=='win32'){this.set({available:false,error:'只有 Windows 能读到播放器的歌名'});return;}
    if(this.child||this.timer)return;
    let child;
    try{child=this.child=this.spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],{windowsHide:true,stdio:['ignore','pipe','pipe']});}
    catch(error){this.child=null;this.set({error:`读歌名失败：${error.message}`});return this.retry();}
    let buffer='',errors='';
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      buffer+=chunk;let at;
      while((at=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,at).trim();buffer=buffer.slice(at+1);
        if(!line.startsWith('['))continue;
        try{this.set({running:true,error:'',track:pick(JSON.parse(line))});}catch{}
      }
      if(buffer.length>100000)buffer='';
    });
    child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-2000);});
    child.on('error',error=>{this.set({error:`读歌名失败：${error.message}`});});
    child.on('exit',()=>{
      if(this.child!==child)return;
      this.child=null;this.set({running:false,track:null,...(this.wanted?{error:errors.trim()?'读不到播放器的歌名（这台电脑的 Windows 可能不支持）':''}:{})});
      if(this.wanted)this.retry();
    });
  }
  retry(){clearTimeout(this.timer);this.timer=setTimeout(()=>{this.timer=null;if(this.wanted)this.start();},this.retryMs);this.timer.unref?.();}
  stop(){
    this.wanted=false;clearTimeout(this.timer);this.timer=null;
    const child=this.child;this.child=null;
    if(child)try{child.kill();}catch{}
    this.set({running:false,track:null,error:''});
  }
}
module.exports={NowPlaying,pick,appName,SCRIPT};
