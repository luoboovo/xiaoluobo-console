// 骰子大冒险只有摇骰子的声音：用摇骰子游戏里的真实录音（/dice/sounds，CC0 授权）。
(function(){
  const NAMES=['shake-a','shake-b','shake-c'],buffers={};let ctx,out,volume=.8,loading;
  function init(){
    if(ctx)return;
    ctx=new AudioContext();out=ctx.createGain();out.gain.value=volume;out.connect(ctx.destination);
    loading=Promise.all(NAMES.map(name=>fetch('/dice/sounds/'+name+'.mp3').then(r=>r.ok?r.arrayBuffer():Promise.reject()).then(data=>ctx.decodeAudioData(data)).then(buffer=>{buffers[name]=buffer;}).catch(()=>{})));
  }
  window.GridSound={
    // delay、dur 都是秒；录音还没加载好就等加载完，错过的部分跳过不补
    shake(index,delay,dur){
      try{
        init();if(ctx.state==='suspended')ctx.resume().catch(()=>{});
        const start=ctx.currentTime+delay;
        loading.then(()=>{
          const buffer=buffers[NAMES[index%NAMES.length]],at=Math.max(start,ctx.currentTime),length=start+dur-at;if(!buffer||length<.2||ctx.state!=='running')return;
          const source=ctx.createBufferSource(),gain=ctx.createGain(),end=at+Math.min(length,buffer.duration);source.buffer=buffer;
          gain.gain.setValueAtTime(0,at);gain.gain.linearRampToValueAtTime(1,at+.04);gain.gain.setValueAtTime(1,Math.max(at+.05,end-.25));gain.gain.linearRampToValueAtTime(0,end);
          source.connect(gain).connect(out);source.start(at);source.stop(end+.02);
        });
      }catch{}
    },
    unlock(){try{init();if(ctx.state==='suspended')ctx.resume().catch(()=>{});}catch{}},
    setVolume(value){volume=Math.max(0,Math.min(1,value));if(out)out.gain.value=volume;}
  };
})();
