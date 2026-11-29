// 21点音效：发牌、翻牌、洗牌用真实录音（public/blackjack/sounds，来自 Freesound，全部 CC0 授权：
// el_boss「Playing Card Deal Variation 1」、RealSquink「Card Deal」、eggdeng「deal_five_cards」、Splashdust「flipCard」、
// CaptainYulef「Card」、Kodack「Riffle Card Shuffle」、VKProduktion「Shuffling cards (riffle) 03」）。
// 爆牌、黑杰克、赢、输这几声短的用 WebAudio 合成；录音没加载好时发牌、翻牌也用合成的顶上。
(function(){
  let ctx,master,dry,wet,volume=1;
  function init(){
    if(ctx)return ctx;
    ctx=new AudioContext();
    const comp=ctx.createDynamicsCompressor();comp.threshold.value=-10;comp.ratio.value=3;comp.attack.value=.004;comp.release.value=.2;
    const limit=ctx.createDynamicsCompressor();limit.threshold.value=-2;limit.knee.value=0;limit.ratio.value=20;limit.attack.value=.001;limit.release.value=.1;
    master=ctx.createGain();master.gain.value=.9;master.connect(comp).connect(limit).connect(ctx.destination);
    dry=ctx.createGain();dry.connect(master);
    // 石头古堡的长混响
    const len=Math.floor(ctx.sampleRate*2.4),ir=ctx.createBuffer(2,len,ctx.sampleRate);
    for(let ch=0;ch<2;ch++){const d=ir.getChannelData(ch);for(let i=0;i<len;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/len,2.4);}
    const verb=ctx.createConvolver();verb.buffer=ir;wet=ctx.createGain();wet.gain.value=.45;wet.connect(verb).connect(master);
    load();
    return ctx;
  }
  function out(gain,{reverb=0}={}){
    const g=ctx.createGain();g.gain.value=gain*volume;g.connect(dry);
    if(reverb){const s=ctx.createGain();s.gain.value=reverb;g.connect(s).connect(wet);}
    return g;
  }
  const SAMPLES={deal:['deal-a','deal-b','deal-c','deal-d'],flip:['flip-a','flip-b'],shuffle:['shuffle-a','shuffle-b']};
  const buffers={};let loading=null;
  function load(){
    return loading||(loading=Promise.all(Object.values(SAMPLES).flat().map(async name=>{
      try{const response=await fetch('/blackjack/sounds/'+name+'.mp3');if(response.ok)buffers[name]=await ctx.decodeAudioData(await response.arrayBuffer());}catch{}
    })));
  }
  const pick=list=>list[Math.floor(Math.random()*list.length)];
  function sample(t,name,gain=1){
    const buffer=buffers[name];if(!buffer)return false;
    const s=ctx.createBufferSource(),g=ctx.createGain();s.buffer=buffer;s.playbackRate.value=.96+Math.random()*.08;g.gain.value=gain;
    s.connect(g).connect(out(1,{reverb:.08}));s.start(t);return true;
  }
  const noiseCache={};
  function noise(t,dur,{gain=1,type='lowpass',freq=2000,q=.7,curve=3,dest}){
    const key=dur+':'+curve;let b=noiseCache[key];
    if(!b){b=ctx.createBuffer(1,Math.max(1,Math.ceil(ctx.sampleRate*dur)),ctx.sampleRate);const d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/d.length,curve);noiseCache[key]=b;}
    const s=ctx.createBufferSource(),f=ctx.createBiquadFilter(),g=ctx.createGain();s.buffer=b;f.type=type;f.frequency.value=freq;f.Q.value=q;g.gain.value=gain;
    s.connect(f).connect(g).connect(dest||out(1));s.start(t);
  }
  function tone(t,{freq=440,to,dur=.2,gain=.5,type='sine',dest,attack=.002}){
    const o=ctx.createOscillator(),g=ctx.createGain();o.type=type;o.frequency.setValueAtTime(freq,t);if(to)o.frequency.exponentialRampToValueAtTime(to,t+dur);
    g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(gain,t+attack);g.gain.exponentialRampToValueAtTime(.0001,t+dur);
    o.connect(g).connect(dest||out(1));o.start(t);o.stop(t+dur+.05);
  }
  const NOTE=n=>440*Math.pow(2,(n-69)/12);
  const sounds={
    deal(t){if(!sample(t,pick(SAMPLES.deal),.9))noise(t,.08,{gain:.5,type:'bandpass',freq:2500,q:.8,curve:2});},
    flip(t){if(!sample(t,pick(SAMPLES.flip)))noise(t,.12,{gain:.5,type:'bandpass',freq:1800,q:.8,curve:1.5});},
    shuffle(t){if(!sample(t,pick(SAMPLES.shuffle),.85))for(let i=0;i<18;i++)noise(t+i*.05,.03,{gain:.4,type:'bandpass',freq:2600,q:1.2});},
    // 爆牌：低沉的一击 + 玻璃碎裂的高频
    bust(t){
      const bus=out(.9,{reverb:.5});
      tone(t,{freq:70,to:34,dur:.6,gain:.8,dest:bus});noise(t,.4,{gain:.5,type:'lowpass',freq:300,curve:2,dest:bus});
      for(let i=0;i<9;i++)tone(t+.02+Math.random()*.25,{freq:2800+Math.random()*3500,dur:.18+Math.random()*.2,gain:.06,type:'triangle',dest:bus});
      noise(t+.01,.35,{gain:.35,type:'highpass',freq:4000,curve:2.5,dest:bus});
    },
    // 黑杰克 / 21 点：一串往上走的魔法铃声
    magic(t){const bus=out(.6,{reverb:.7});[76,79,83,88,91].forEach((n,i)=>{tone(t+i*.07,{freq:NOTE(n),dur:1.2,gain:.16,dest:bus});tone(t+i*.07,{freq:NOTE(n)*2.01,dur:.6,gain:.05,dest:bus});});},
    // 有人赢：教堂管风琴似的小三和弦上行
    win(t){
      const bus=out(.5,{reverb:.6});
      [[57,0],[60,.18],[64,.36],[69,.62]].forEach(([n,d])=>{for(const m of [1,2,3]){const o=ctx.createOscillator(),g=ctx.createGain();o.type='sine';o.frequency.value=NOTE(n)*m;g.gain.setValueAtTime(0,t+d);g.gain.linearRampToValueAtTime(.12/m,t+d+.05);g.gain.setValueAtTime(.12/m,t+d+.9);g.gain.linearRampToValueAtTime(0,t+d+1.6);o.connect(g).connect(bus);o.start(t+d);o.stop(t+d+1.7);}});
    },
    // 庄家通吃：低音下行
    lose(t){const bus=out(.5,{reverb:.6});[[45,0],[44,.35],[40,.7]].forEach(([n,d])=>{tone(t+d,{freq:NOTE(n),dur:1,gain:.3,type:'triangle',dest:bus});tone(t+d,{freq:NOTE(n)/2,dur:1.1,gain:.25,dest:bus});});},
    // 有人入座：乌鸦扇翅膀似的一下
    join(t){noise(t,.18,{gain:.35,type:'bandpass',freq:900,q:.6,curve:1.5,dest:out(.6,{reverb:.3})});tone(t+.05,{freq:NOTE(81),dur:.5,gain:.08,dest:out(1,{reverb:.6})});},
  };
  window.BlackjackSound={
    // 第一次出声时录音可能还在加载：录音类的等加载完按原定时间放（时间过了就马上放）
    play(kind,delay=0){
      try{
        init();if(ctx.state==='suspended')ctx.resume();
        const when=ctx.currentTime+.02+Math.max(0,delay||0),run=()=>{try{sounds[kind]?.(Math.max(when,ctx.currentTime+.01));}catch{}};
        if(SAMPLES[kind]&&!Object.keys(buffers).length)load().then(run);else run();
      }catch{}
    },
    unlock(){try{init();if(ctx.state==='suspended')ctx.resume();}catch{}},
    setVolume(value){if(Number.isFinite(value))volume=Math.max(0,Math.min(1,value));},
  };
})();
