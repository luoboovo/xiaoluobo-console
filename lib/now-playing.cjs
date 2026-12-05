const {spawn}=require('node:child_process');
const {EventEmitter}=require('node:events');
const crypto=require('node:crypto');
const MAX_COVERS=20,MAX_COVER_BYTES=3000000;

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
$null=[Windows.Storage.Streams.RandomAccessStreamReference,Windows.Storage.Streams,ContentType=WindowsRuntime]
$mgr=Wait-Op ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$covers=@{};$tries=@{};$next=0
$asStream=[System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead',[Type[]]@([Windows.Storage.Streams.IInputStream]))
# 封面：每首歌只读一次，读到了单独打一行 {"cover":编号,"type":...,"data":base64}，歌那一行只带编号
function Read-Cover($p,$key){
  if($covers.ContainsKey($key)){return $covers[$key]}
  if($covers.Count -gt 40){$covers.Clear();$tries.Clear()}
  # 播放器常常是先报歌名、过一会儿才给封面：没读到就下一轮再试，试 8 次（约 12 秒）还没有就算了
  $tries[$key]=1+[int]$tries[$key]
  if($tries[$key] -ge 8){$covers[$key]=''}
  if(-not $p.Thumbnail){return ''}
  try{
    $stream=Wait-Op ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    if(-not $stream){return ''}
    # PowerShell 5 看不到这个流的接口方法，用反射转成 .NET 的流再读；图片格式交给 Node 看文件头
    $net=$asStream.Invoke($null,@($stream))
    $memory=New-Object System.IO.MemoryStream
    $buffer=New-Object byte[] 65536
    while(($n=$net.Read($buffer,0,$buffer.Length)) -gt 0){$memory.Write($buffer,0,$n);if($memory.Length -gt 3000000){$covers[$key]='';return ''}}
    if($memory.Length -eq 0){return ''}
    $script:next++;$id="c$($script:next)";$covers[$key]=$id
    [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject ([pscustomobject]@{cover=$id;type='';data=[Convert]::ToBase64String($memory.ToArray())})))
    return $id
  }catch{return ''}
}
while($true){
  $list=@()
  foreach($s in $mgr.GetSessions()){
    try{$p=Wait-Op ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]);$cover=Read-Cover $p "$($s.SourceAppUserModelId)|$($p.Title)|$($p.Artist)";$list+=[pscustomobject]@{app=$s.SourceAppUserModelId;title=$p.Title;artist=$p.Artist;status=$s.GetPlaybackInfo().PlaybackStatus.ToString();cover=$cover}}catch{}
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject @($list)))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 1500
}`;
// 播放器 ID 换成好认的名字
const APPS=[[/qqmusic/i,'QQ音乐'],[/cloudmusic|netease/i,'网易云音乐'],[/kugou/i,'酷狗音乐'],[/kuwo/i,'酷我音乐'],[/spotify/i,'Spotify'],[/chrome/i,'Chrome'],[/msedge|edge/i,'Edge'],[/firefox/i,'Firefox'],[/zunemusic|music\.ui/i,'媒体播放器'],[/electron|claude/i,'浏览器']];
const appName=id=>APPS.find(([re])=>re.test(String(id||'')))?.[1]||String(id||'').replace(/\.exe$/i,'').split(/[!\\]/).pop().slice(0,20)||'播放器';
// 所有报了歌名的播放器（id = Windows 给的播放器 ID，点歌台按它选音源）：正在放的排前面，其次暂停的；同一档里先报的在前
function tracksOf(list){
  const rank={Playing:0,Paused:1};
  const usable=(Array.isArray(list)?list:[]).filter(x=>x&&typeof x.title==='string'&&x.title.trim());
  usable.sort((a,b)=>(rank[a.status]??2)-(rank[b.status]??2));
  return usable.slice(0,12).map(x=>({id:String(x.app||'').slice(0,200),title:x.title.trim().slice(0,80),artist:String(x.artist||'').trim().slice(0,60),app:appName(x.app),playing:x.status==='Playing',cover:String(x.cover||'')}));
}
// 自动挑一个：排第一的那个
const pick=list=>tracksOf(list)[0]||null;

// 播放器没说图片格式时看文件头
function sniff(bytes){
  if(bytes[0]===0x89&&bytes[1]===0x50)return 'image/png';
  if(bytes[0]===0xff&&bytes[1]===0xd8)return 'image/jpeg';
  if(bytes.slice(0,3).toString()==='GIF')return 'image/gif';
  if(bytes.slice(8,12).toString()==='WEBP')return 'image/webp';
  if(bytes[0]===0x42&&bytes[1]===0x4d)return 'image/bmp';
  return '';
}
class NowPlaying extends EventEmitter{
  constructor({platform=process.platform,spawnProcess=spawn,retryMs=10000}={}){
    super();this.platform=platform;this.spawn=spawnProcess;this.retryMs=retryMs;
    this.child=null;this.wanted=false;this.timer=null;
    // 封面：PowerShell 给的编号 → 图片内容的哈希（每次重开 PowerShell 编号从头算）；哈希 → 图片
    this.coverIds=new Map();this.covers=new Map();this.state={available:platform==='win32',running:false,track:null,tracks:[],error:''};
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
    let buffer='',errors='';this.coverIds.clear();
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      buffer+=chunk;let at;
      while((at=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,at).trim();buffer=buffer.slice(at+1);
        if(line.startsWith('{')){try{this.addCover(JSON.parse(line));}catch{}continue;}
        if(!line.startsWith('['))continue;
        try{const tracks=tracksOf(JSON.parse(line));for(const t of tracks)t.cover=this.coverIds.get(t.cover)||'';this.set({running:true,error:'',track:tracks[0]||null,tracks});}catch{}
      }
      if(buffer.length>MAX_COVER_BYTES*1.5)buffer='';
    });
    child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-2000);});
    child.on('error',error=>{this.set({error:`读歌名失败：${error.message}`});});
    child.on('exit',()=>{
      if(this.child!==child)return;
      this.child=null;this.set({running:false,track:null,tracks:[],...(this.wanted?{error:errors.trim()?'读不到播放器的歌名（这台电脑的 Windows 可能不支持）':''}:{})});
      if(this.wanted)this.retry();
    });
  }
  addCover({cover,type,data}){
    if(typeof cover!=='string'||typeof data!=='string')return;
    const bytes=Buffer.from(data,'base64');if(!bytes.length||bytes.length>MAX_COVER_BYTES)return;
    const mime=/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(String(type))?String(type).toLowerCase():sniff(bytes);if(!mime)return;
    const hash=crypto.createHash('sha256').update(bytes).digest('hex').slice(0,32);
    this.coverIds.set(cover,hash);this.covers.delete(hash);this.covers.set(hash,{type:mime,bytes});
    while(this.covers.size>MAX_COVERS)this.covers.delete(this.covers.keys().next().value);
  }
  cover(hash){return this.covers.get(String(hash))||null;}
  retry(){clearTimeout(this.timer);this.timer=setTimeout(()=>{this.timer=null;if(this.wanted)this.start();},this.retryMs);this.timer.unref?.();}
  stop(){
    this.wanted=false;clearTimeout(this.timer);this.timer=null;
    const child=this.child;this.child=null;
    if(child)try{child.kill();}catch{}
    this.set({running:false,track:null,tracks:[],error:''});
  }
}
module.exports={NowPlaying,pick,tracksOf,appName,SCRIPT};
