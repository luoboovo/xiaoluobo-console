// 桌面版的隐藏窗口：录电脑正在放的声音（系统回放，不是麦克风），算音量和 12 段频谱，大约每秒 12 次交给主进程。
// 不把声音再放出来（不接 destination），只分析。
const BANDS=12;
let timer=0,context=null,stream=null;
window.startMeter=async()=>{
  if(timer)return 'running';
  stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:1,width:64,height:36},audio:true});
  const audio=stream.getAudioTracks()[0];
  // 只要声音：画面那一路直接停掉，不占 CPU
  for(const track of stream.getVideoTracks())track.stop();
  if(!audio){stream.getTracks().forEach(t=>t.stop());throw new Error('没有录到电脑的声音');}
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
  audio.addEventListener('ended',()=>window.songMeter?.ended());
  return 'started';
};
window.stopMeter=()=>{clearInterval(timer);timer=0;stream?.getTracks().forEach(t=>t.stop());stream=null;context?.close().catch(()=>{});context=null;};
