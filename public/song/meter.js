// 桌面版的隐藏窗口：录一路声音，算音量和 12 段频谱，大约每秒 12 次交给主进程。
// 默认录电脑正在放的声音（系统回放 loopback）；选了「声音来源」就录那个录音设备——
// 机架的虚拟声卡（VB-Cable、Voicemeeter、机架直播声卡……）在 Windows 里就是一个录音设备。
// 不把声音再放出来（不接 destination），只分析。
const BANDS=12;
let timer=0,context=null,stream=null;

// 录音设备列表（只要名字）：第一次拿不到名字时先申请一下录音权限再列
async function inputs(){
  const list=async()=>(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput'&&!['default','communications'].includes(d.deviceId));
  let found=await list();
  if(found.length&&found.every(d=>!d.label)){
    try{const probe=await navigator.mediaDevices.getUserMedia({audio:true});probe.getTracks().forEach(t=>t.stop());}catch{}
    found=await list();
  }
  return found.filter(d=>d.label);
}
async function report(){
  try{window.songMeter?.devices((await inputs()).map(d=>d.label));}catch{window.songMeter?.devices([]);}
}
navigator.mediaDevices.addEventListener('devicechange',()=>{report();});

async function open(device){
  if(!device){
    const captured=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:1,width:64,height:36},audio:true});
    // 只要声音：画面那一路直接停掉，不占 CPU
    for(const track of captured.getVideoTracks())track.stop();
    if(!captured.getAudioTracks()[0]){captured.getTracks().forEach(t=>t.stop());throw new Error('没有录到电脑的声音');}
    return captured;
  }
  const match=(await inputs()).find(d=>d.label===device);
  if(!match)throw new Error(`找不到录音设备「${device}」（拔掉了或者机架没开）`);
  // 机架出来的声音已经处理好了：不要降噪、回声消除、自动音量，免得频谱被压平
  return navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:match.deviceId},echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
}

window.startMeter=async(device='')=>{
  if(timer)return 'running';
  await report();
  try{stream=await open(String(device||''));}
  catch(error){
    const text=/NotAllowed|Permission/i.test(String(error?.name||error))?'Windows 不让这个程序用录音设备（设置 → 隐私 → 麦克风 里打开「允许桌面应用访问麦克风」）':String(error?.message||error).slice(0,120);
    window.songMeter?.status({device:String(device||''),error:text});
    throw error;
  }
  const audio=stream.getAudioTracks()[0];
  context=new AudioContext();
  const analyser=context.createAnalyser();analyser.fftSize=1024;analyser.smoothingTimeConstant=.55;
  context.createMediaStreamSource(new MediaStream([audio])).connect(analyser);
  const freq=new Uint8Array(analyser.frequencyBinCount),wave=new Float32Array(analyser.fftSize);
  // 频段按对数分（低音分得细一点），只看 60Hz～12kHz
  const hz=context.sampleRate/analyser.fftSize,edges=Array.from({length:BANDS+1},(_,i)=>Math.max(1,Math.round(60*Math.pow(12000/60,i/BANDS)/hz)));
  timer=setInterval(()=>{
    analyser.getByteFrequencyData(freq);analyser.getFloatTimeDomainData(wave);
    let sum=0;for(const v of wave)sum+=v*v;
    const level=Math.min(1,Math.sqrt(sum/wave.length)*3.2);
    const bands=edges.slice(0,BANDS).map((from,i)=>{const to=Math.max(from+1,edges[i+1]);let top=0;for(let k=from;k<to&&k<freq.length;k++)top=Math.max(top,freq[k]);return Math.round(top/255*100)/100;});
    window.songMeter?.frame({level:Math.round(level*100)/100,bands});
  },80);
  window.songMeter?.status({device:String(device||''),error:''});
  audio.addEventListener('ended',()=>window.songMeter?.ended());
  return 'started';
};
window.stopMeter=()=>{clearInterval(timer);timer=0;stream?.getTracks().forEach(t=>t.stop());stream=null;context?.close().catch(()=>{});context=null;};
