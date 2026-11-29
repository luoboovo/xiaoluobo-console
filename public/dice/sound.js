// 摇骰子音效：摇骰盅、扣盅用真实录音（public/dice/sounds，来自 Freesound 上 2BACH 的「Dice sounds (yatzy style)」，CC0 授权）；
// 录音还没加载好或加载失败时用合成的顶上。掀盅、豹子的烟花、赢了的锣鼓小调、输了的「哇哇」用 WebAudio 合成。
(function(){
  let ctx,master,dry,wet;
  let volume=1;// 控制台「直播画面声音」里调的音量，0～1
  function init(){
    if(ctx)return ctx;
    ctx=new AudioContext();
    const comp=ctx.createDynamicsCompressor();comp.threshold.value=-10;comp.knee.value=6;comp.ratio.value=3;comp.attack.value=.004;comp.release.value=.2;
    const limit=ctx.createDynamicsCompressor();limit.threshold.value=-2;limit.knee.value=0;limit.ratio.value=20;limit.attack.value=.001;limit.release.value=.1;
    master=ctx.createGain();master.gain.value=.9;master.connect(comp).connect(limit).connect(ctx.destination);
    dry=ctx.createGain();dry.connect(master);
    // 茶馆里的一点混响
    const len=Math.floor(ctx.sampleRate*1.4),ir=ctx.createBuffer(2,len,ctx.sampleRate);
    for(let ch=0;ch<2;ch++){const d=ir.getChannelData(ch);for(let i=0;i<len;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/len,3);}
    const verb=ctx.createConvolver();verb.buffer=ir;wet=ctx.createGain();wet.gain.value=.4;wet.connect(verb).connect(master);
    load();
    return ctx;
  }
  // ---- 真实录音：三段 3 颗骰子在扣着的骰盅里摇、一段 6 颗快摇（4 颗以上用）、三下骰盅扣在绒布桌上；每次随机挑一段，听起来不重复 ----
  const SAMPLES={shake:['shake-a','shake-b','shake-c'],shakeMany:['shake-many'],slam:['slam-a','slam-b','slam-c']};
  const buffers={};let loading=null;
  function load(){
    return loading||(loading=Promise.all(Object.values(SAMPLES).flat().map(async name=>{
      try{const response=await fetch('/dice/sounds/'+name+'.mp3');if(response.ok)buffers[name]=await ctx.decodeAudioData(await response.arrayBuffer());}catch{}
    })));
  }
  const pick=list=>list[Math.floor(Math.random()*list.length)];
  // 放一段录音；dur 比录音短就在结尾淡出。录音没加载好返回 false，由合成的顶上
  function sample(t,name,{gain=1,dur}={}){
    const buffer=buffers[name];if(!buffer)return false;
    const s=ctx.createBufferSource(),g=ctx.createGain(),len=Math.min(dur||buffer.duration,buffer.duration);
    s.buffer=buffer;g.gain.setValueAtTime(gain,t);g.gain.setValueAtTime(gain,t+Math.max(0,len-.1));g.gain.linearRampToValueAtTime(0,t+len);
    s.connect(g).connect(out(1,{reverb:.06}));s.start(t,0,len+.02);return true;
  }
  function out(gain,{reverb=0}={}){
    const g=ctx.createGain();g.gain.value=gain*volume;g.connect(dry);
    if(reverb){const s=ctx.createGain();s.gain.value=reverb;g.connect(s).connect(wet);}
    return g;
  }
  const noiseCache={};
  function noiseBuffer(dur,curve){
    const key=dur+':'+curve;if(noiseCache[key])return noiseCache[key];
    const b=ctx.createBuffer(1,Math.max(1,Math.ceil(ctx.sampleRate*dur)),ctx.sampleRate),d=b.getChannelData(0);
    for(let i=0;i<d.length;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/d.length,curve);
    return noiseCache[key]=b;
  }
  function noise(t,dur,{gain=1,type='lowpass',freq=2000,q=.7,curve=3,dest}){
    const s=ctx.createBufferSource(),f=ctx.createBiquadFilter(),g=ctx.createGain();
    s.buffer=noiseBuffer(dur,curve);f.type=type;f.frequency.value=freq;f.Q.value=q;g.gain.value=gain;
    s.connect(f).connect(g).connect(dest||out(1));s.start(t);
  }
  function tone(t,{freq=440,to,dur=.2,gain=.5,type='sine',dest,attack=.002}){
    const o=ctx.createOscillator(),g=ctx.createGain();o.type=type;o.frequency.setValueAtTime(freq,t);if(to)o.frequency.exponentialRampToValueAtTime(to,t+dur);
    g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(gain,t+attack);g.gain.exponentialRampToValueAtTime(.0001,t+dur);
    o.connect(g).connect(dest||out(1));o.start(t);o.stop(t+dur+.05);
  }
  // 拨弦（Karplus-Strong），听起来像古筝 / 琵琶
  const pluckCache={};
  function pluck(t,freq,{gain=.3,dur=1.6,bright=.55,dest}={}){
    const key=Math.round(freq)+':'+dur+':'+bright;
    let buf=pluckCache[key];
    if(!buf){
      const n=Math.ceil(ctx.sampleRate*dur),p=Math.round(ctx.sampleRate/freq);buf=ctx.createBuffer(1,n,ctx.sampleRate);const d=buf.getChannelData(0);
      for(let i=0;i<p;i++)d[i]=Math.random()*2-1;
      const decay=.995;for(let i=p;i<n;i++)d[i]=decay*((1-bright/2)*d[i-p]+(bright/2)*(d[i-p+1]??0));
      pluckCache[key]=buf;
    }
    const s=ctx.createBufferSource(),g=ctx.createGain();s.buffer=buf;g.gain.value=gain;s.connect(g).connect(dest||out(1,{reverb:.35}));s.start(t);
  }
  const NOTE=n=>440*Math.pow(2,(n-69)/12);
  // 骰子撞骰盅：很短的「咔」——高频的硬碰撞 + 一点木头的共鸣
  function clack(t,bus,level=1){
    noise(t,.012+Math.random()*.01,{gain:.7*level,type:'bandpass',freq:2600+Math.random()*2600,q:2.5,curve:5,dest:bus});
    tone(t,{freq:1100+Math.random()*900,dur:.035,gain:.08*level,type:'triangle',dest:bus});
  }
  // 小锣：带一点下滑的金属声
  function gong(t,{freq=420,gain=.35,dur=1.8}={}){
    const bus=out(1,{reverb:.5});
    [1,1.48,2.02,2.74].forEach((m,i)=>tone(t,{freq:freq*m,to:freq*m*.97,dur:dur/(1+i*.5),gain:gain/(1+i*1.3),type:'sine',dest:bus,attack:.004}));
    noise(t,.05,{gain:.25*gain,type:'highpass',freq:3000,dest:bus});
  }
  const sounds={
    // 摇骰盅：真实录音；没有录音时合成——一下一下地甩，每甩一下里面的骰子撞好几声
    shake(t,{dur=1.45,dice=3}={}){
      if(sample(t,pick(dice>=4?SAMPLES.shakeMany:SAMPLES.shake),{dur}))return;
      const bus=out(.75,{reverb:.12});
      noise(t,.08,{gain:.35,type:'lowpass',freq:500,curve:2,dest:bus});
      let at=.06;
      while(at<dur-.05){
        const stroke=.13+Math.random()*.05;
        // 甩到头：手掌带着骰盅的闷声
        tone(t+at,{freq:110+Math.random()*30,to:70,dur:.07,gain:.16,dest:bus});
        const hits=3+Math.floor(Math.random()*3);
        for(let i=0;i<hits;i++)clack(t+at+i*(.018+Math.random()*.022),bus,.6+Math.random()*.5);
        at+=stroke;
      }
    },
    // 「咚」扣在桌上：真实录音；没有录音时合成——低频重击 + 木头 + 里面的骰子最后滚两下
    slam(t){
      if(sample(t,pick(SAMPLES.slam)))return;
      const bus=out(1,{reverb:.2});
      tone(t,{freq:95,to:42,dur:.32,gain:.85,dest:bus});
      noise(t,.12,{gain:.7,type:'lowpass',freq:420,curve:3,dest:bus});
      tone(t,{freq:240,to:170,dur:.12,gain:.25,type:'triangle',dest:bus});
      const small=out(.6);[.05,.09,.16,.25].forEach((d,i)=>clack(t+d,small,1-i*.2));
    },
    // 掀盅：「唰」一下 + 一声清脆的叮
    open(t){
      noise(t,.28,{gain:.35,type:'bandpass',freq:1800,q:.8,curve:1.5,dest:out(.7)});
      tone(t+.12,{freq:1568,dur:.9,gain:.18,dest:out(1,{reverb:.5})});tone(t+.12,{freq:2349,dur:.6,gain:.08,dest:out(1,{reverb:.5})});
    },
    // 豹子：烟花升空 + 炸开 + 锣
    triple(t){
      const bus=out(.8,{reverb:.4});
      for(const [d,f] of [[0,0],[.35,1],[.7,2]]){
        const o=ctx.createOscillator(),g=ctx.createGain();o.type='sine';o.frequency.setValueAtTime(600+f*80,t+d);o.frequency.exponentialRampToValueAtTime(2400+f*200,t+d+.45);
        g.gain.setValueAtTime(.0001,t+d);g.gain.exponentialRampToValueAtTime(.07,t+d+.05);g.gain.exponentialRampToValueAtTime(.0001,t+d+.45);o.connect(g).connect(bus);o.start(t+d);o.stop(t+d+.5);
        noise(t+d+.48,.5,{gain:.7,type:'lowpass',freq:1600,curve:2.5,dest:bus});
        for(let i=0;i<10;i++)noise(t+d+.55+Math.random()*.5,.02,{gain:.35,type:'highpass',freq:3500,curve:4,dest:bus});
      }
      gong(t+.2,{freq:360,gain:.4,dur:2.2});
    },
    // 赢了：锣 + 一段欢快的五声音阶
    win(t){
      gong(t,{freq:440,gain:.32});
      [[72,0],[74,.14],[76,.28],[79,.42],[81,.56],[84,.78]].forEach(([n,d])=>pluck(t+.15+d,NOTE(n),{gain:.3,bright:.7}));
      [[60,.78],[67,.78]].forEach(([n,d])=>pluck(t+.15+d,NOTE(n),{gain:.26,dur:2.2,bright:.45}));
    },
    // 输了（受罚）：滑下去的「哇哇哇——」
    lose(t){
      const bus=out(.5,{reverb:.25}),f=ctx.createBiquadFilter();f.type='lowpass';f.frequency.value=1200;f.connect(bus);
      [[0,311,294],[.32,294,277],[.64,277,220]].forEach(([d,a,b],i)=>{
        const o=ctx.createOscillator(),g=ctx.createGain(),len=i===2?.9:.3;o.type='sawtooth';o.frequency.setValueAtTime(a,t+d);o.frequency.linearRampToValueAtTime(b,t+d+len);
        g.gain.setValueAtTime(0,t+d);g.gain.linearRampToValueAtTime(.22,t+d+.03);g.gain.setValueAtTime(.22,t+d+len-.08);g.gain.linearRampToValueAtTime(0,t+d+len);
        o.connect(g).connect(f);o.start(t+d);o.stop(t+d+len+.02);
      });
    },
    // 打平要加赛：两声小鼓 + 疑问的上滑拨弦
    tie(t){const bus=out(.8);[0,.16].forEach(d=>{tone(t+d,{freq:180,to:90,dur:.15,gain:.5,dest:bus});noise(t+d,.05,{gain:.3,type:'bandpass',freq:1200,dest:bus});});pluck(t+.4,NOTE(69),{gain:.25});pluck(t+.55,NOTE(74),{gain:.25});},
    // 猜大小开盅：人群「哇——」
    cheer(t){
      const bus=out(.5,{reverb:.4});
      for(let i=0;i<5;i++)noise(t+i*.03,1.3,{gain:.35,type:'bandpass',freq:500+i*260,q:1.4,curve:1.2,dest:bus});
      pluck(t+.1,NOTE(76),{gain:.22});pluck(t+.22,NOTE(81),{gain:.22});
    },
    // 有人报名：一声拨弦
    join(t){pluck(t,NOTE(67+[0,2,4,7,9][Math.floor(Math.random()*5)]),{gain:.24,bright:.7});},
    // 有人竞猜：轻轻的「啵」
    guess(t){tone(t,{freq:700+Math.random()*300,to:1200,dur:.08,gain:.08,dest:out(1)});},
    // 开局：小锣 + 拨弦
    start(t){gong(t,{freq:520,gain:.25,dur:1.4});[64,67,69].forEach((n,i)=>pluck(t+.25+i*.12,NOTE(n),{gain:.22}));},
  };
  window.DiceSound={
    // delay：几秒后再响（按音频时钟排，页面在后台也准时）
    // 第一次出声时录音可能还在加载：摇、扣这两种等加载完再按原定的时间放（时间已经过了就马上放）
    play(kind,delay=0,opts){
      try{
        init();if(ctx.state==='suspended')ctx.resume();
        const when=ctx.currentTime+.02+Math.max(0,delay||0),run=()=>{try{sounds[kind]?.(Math.max(when,ctx.currentTime+.01),opts);}catch{}};
        if(['shake','slam'].includes(kind)&&!Object.keys(buffers).length)load().then(run);else run();
      }catch{}
    },
    unlock(){try{init();if(ctx.state==='suspended')ctx.resume();}catch{}},
    setVolume(value){if(Number.isFinite(value))volume=Math.max(0,Math.min(1,value));},
  };
})();
