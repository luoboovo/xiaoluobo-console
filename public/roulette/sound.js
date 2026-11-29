// 西部轮盘音效：全部用 WebAudio 现场合成（不带音频文件）。
// 转轮棘轮声、心跳、上膛、空枪、枪声（爆裂 + 低频轰鸣 + 酒馆混响 + 回声）、弹壳落地、吉他拨弦配乐。
(function(){
  let ctx,master,dry,wet,echo;
  // 控制台「直播画面声音」里调的两个音量：effects = 枪声、咔嗒、心跳等音效；music = 吉他拨弦配乐。0～1。
  const volume={effects:1,music:1};
  function init(){
    if(ctx)return ctx;
    ctx=new AudioContext();
    // 压缩 + 限幅：枪声要响，但不能削波变成「噗噗」的破音
    const comp=ctx.createDynamicsCompressor();comp.threshold.value=-8;comp.knee.value=6;comp.ratio.value=3;comp.attack.value=.006;comp.release.value=.25;
    const limit=ctx.createDynamicsCompressor();limit.threshold.value=-2;limit.knee.value=0;limit.ratio.value=20;limit.attack.value=.001;limit.release.value=.1;
    const trim=ctx.createGain();trim.gain.value=1;
    master=ctx.createGain();master.gain.value=.9;master.connect(comp).connect(trim).connect(limit).connect(ctx.destination);
    dry=ctx.createGain();dry.connect(master);
    // 酒馆混响：衰减白噪声当冲激响应
    const len=Math.floor(ctx.sampleRate*2.2),ir=ctx.createBuffer(2,len,ctx.sampleRate);
    for(let ch=0;ch<2;ch++){const d=ir.getChannelData(ch);for(let i=0;i<len;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/len,2.6);}
    const verb=ctx.createConvolver();verb.buffer=ir;wet=ctx.createGain();wet.gain.value=.55;wet.connect(verb).connect(master);
    // 峡谷回声：带低通的反馈延迟
    echo=ctx.createDelay(1);echo.delayTime.value=.27;const fb=ctx.createGain();fb.gain.value=.38;const lp=ctx.createBiquadFilter();lp.type='lowpass';lp.frequency.value=1600;
    echo.connect(lp).connect(fb).connect(echo);const echoOut=ctx.createGain();echoOut.gain.value=.5;lp.connect(echoOut).connect(master);
    return ctx;
  }
  function out(gain,{reverb=0,delay=0}={},kind='effects'){
    const g=ctx.createGain();g.gain.value=gain*volume[kind];g.connect(dry);
    if(reverb){const s=ctx.createGain();s.gain.value=reverb;g.connect(s).connect(wet);}
    if(delay){const s=ctx.createGain();s.gain.value=delay;g.connect(s).connect(echo);}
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
  // 拨弦（Karplus-Strong），像木吉他 / 班卓琴
  const pluckCache={};
  function pluck(t,freq,{gain=.35,dur=1.6,bright=.5,dest}={}){
    const key=Math.round(freq)+':'+dur+':'+bright;
    let buf=pluckCache[key];
    if(!buf){
      const n=Math.ceil(ctx.sampleRate*dur),p=Math.round(ctx.sampleRate/freq);buf=ctx.createBuffer(1,n,ctx.sampleRate);const d=buf.getChannelData(0);
      for(let i=0;i<p;i++)d[i]=Math.random()*2-1;
      const decay=.996;for(let i=p;i<n;i++)d[i]=decay*((1-bright/2)*d[i-p]+(bright/2)*(d[i-p+1]??0));
      pluckCache[key]=buf;
    }
    const s=ctx.createBufferSource(),g=ctx.createGain();s.buffer=buf;g.gain.value=gain;s.connect(g).connect(dest||out(1,{reverb:.35},'music'));s.start(t);
  }
  const NOTE=n=>440*Math.pow(2,(n-69)/12);
  const sounds={
    // 转弹巢：棘轮咔咔声由快到慢 + 金属嗡鸣，最后上膛两声
    spin(t,dur=1.3){
      const bus=out(.45,{reverb:.15});
      let at=0,step=.028;
      while(at<dur-.22){noise(t+at,.018,{gain:.55,type:'bandpass',freq:3200+Math.random()*900,q:3,curve:4,dest:bus});tone(t+at,{freq:2600+Math.random()*400,dur:.03,gain:.06,type:'triangle',dest:bus});at+=step;step*=1.075;}
      noise(t,dur*.8,{gain:.18,type:'bandpass',freq:900,q:2,curve:1.4,dest:bus});
      // 心跳：咚-咚
      for(const k of [0,.55]){tone(t+.08+k,{freq:70,to:40,dur:.18,gain:.45,dest:out(1)});tone(t+.26+k,{freq:60,to:35,dur:.2,gain:.35,dest:out(1)});}
      sounds.cock(t+dur-.2);
    },
    // 击锤扳起：咔-哒
    cock(t){const bus=out(1,{reverb:.2});noise(t,.03,{gain:.9,type:'bandpass',freq:1800,q:4,dest:bus});tone(t,{freq:1400,dur:.04,gain:.12,type:'square',dest:bus});noise(t+.09,.025,{gain:1,type:'bandpass',freq:3000,q:5,dest:bus});tone(t+.09,{freq:2400,dur:.05,gain:.1,type:'square',dest:bus});},
    // 空枪：干脆的「咔」+ 松一口气的吉他上行；连开好几枪都活下来（brave）弹一整段
    click(t,{brave=false}={}){
      const bus=out(.8,{reverb:.45,delay:.2});
      noise(t,.04,{gain:1.2,type:'highpass',freq:2500,dest:bus});tone(t,{freq:3100,to:1800,dur:.06,gain:.25,type:'triangle',dest:bus});noise(t+.012,.05,{gain:.6,type:'bandpass',freq:900,q:2,dest:bus});
      (brave?[52,56,59,64,68,71,76]:[52,56,59,64]).forEach((n,i)=>pluck(t+.35+i*.09,NOTE(n),{gain:.28,bright:.6,dur:brave&&i===6?2.2:1.6}));
    },
    // 连开中间的每一下：棘轮一格 + 击锤空打，不带吉他；后面跟一声心跳，越往后越重、越高
    dry(t,{step=0,total=2}={}){
      const k=Math.min(1,(step+1)/Math.max(1,total)),bus=out(.75,{reverb:.3,delay:.12});
      noise(t,.016,{gain:.5,type:'bandpass',freq:3400,q:3,curve:4,dest:bus});
      noise(t+.06,.035,{gain:1.1,type:'highpass',freq:2500,dest:bus});tone(t+.06,{freq:2900+step*90,to:1700,dur:.05,gain:.22,type:'triangle',dest:bus});
      tone(t+.32,{freq:64,to:38,dur:.2,gain:.3+.45*k,dest:out(1)});noise(t+.32,.06,{gain:.2+.25*k,type:'lowpass',freq:180,dest:out(1)});
    },
    // 枪声：爆裂 + 胸腔低频 + 混响尾巴 + 峡谷回声，接着弹壳叮当落地，再来一段下行的不祥和弦
    bang(t){
      const bus=out(1,{reverb:.8,delay:.5});
      // 「啪」的爆裂：极短的宽频脉冲
      noise(t,.012,{gain:2,type:'highpass',freq:900,curve:1,dest:bus});
      // 「砰」的主体：枪口气浪
      noise(t,.28,{gain:2,type:'lowpass',freq:3200,curve:4.5,dest:bus});
      noise(t+.004,.7,{gain:1,type:'lowpass',freq:650,curve:3,dest:bus});
      // 胸口一震的低频
      tone(t,{freq:130,to:34,dur:.55,gain:1.4,dest:out(1)});
      tone(t,{freq:70,to:30,dur:.9,gain:.6,dest:out(1)});
      // 弹壳：三下弹跳，越来越轻
      [[.55,.5],[.78,.3],[.93,.18],[1.02,.1]].forEach(([d,g])=>{const f=4200+Math.random()*1500;tone(t+d,{freq:f,dur:.18,gain:g*.35,type:'sine',dest:out(1,{reverb:.3})});tone(t+d,{freq:f*1.51,dur:.12,gain:g*.2,dest:out(1)});});
      // 低沉的拨弦下行（E → B♭ 三全音）
      [[40,.25],[46,.5],[39,.85]].forEach(([n,d])=>pluck(t+d,NOTE(n),{gain:.28,dur:2.4,bright:.35}));
    },
    // 等开枪时的心跳：咚-咚，level 是中弹概率 0～1，越高越响、越闷
    beat(t,{level=.3}={}){
      const v=.22+.6*Math.min(1,level),bus=out(1);
      tone(t,{freq:62,to:38,dur:.2,gain:v,dest:bus});noise(t,.06,{gain:v*.5,type:'lowpass',freq:180,dest:bus});
      tone(t+.17,{freq:54,to:34,dur:.22,gain:v*.75,dest:bus});noise(t+.17,.06,{gain:v*.35,type:'lowpass',freq:160,dest:bus});
    },
    // 轮到下一位：马刺叮铃
    turn(t){for(let i=0;i<5;i++){const f=5200+Math.random()*2200;tone(t+i*.045+Math.random()*.02,{freq:f,dur:.25,gain:.07,type:'sine',dest:out(1,{reverb:.4})});}pluck(t+.05,NOTE(64),{gain:.18,bright:.7});},
    // 有人跳过：「嗖」的一下甩过去 + 两下往下走的拨弦（像耸耸肩）
    skip(t){
      const bus=out(.7,{reverb:.2});
      for(let i=0;i<6;i++)noise(t+i*.03,.09,{gain:.32-i*.04,type:'bandpass',freq:900+i*650,q:2.2,curve:2,dest:bus});
      pluck(t+.18,NOTE(62),{gain:.24,bright:.6});pluck(t+.34,NOTE(57),{gain:.22,bright:.5});
    },
    // 有人报名：一声拨弦 + 马刺
    join(t){pluck(t,NOTE(59+[0,3,5,7][Math.floor(Math.random()*4)]),{gain:.25,bright:.7});for(let i=0;i<3;i++)tone(t+.04*i,{freq:6000+Math.random()*1500,dur:.18,gain:.05,dest:out(1,{reverb:.3})});},
    // 开局：洗牌（打乱顺序）的哗啦声 + 上膛 + 一段西部小调
    start(t){
      const bus=out(.5,{reverb:.15});for(let i=0;i<14;i++)noise(t+i*.024+Math.random()*.008,.02,{gain:.45,type:'bandpass',freq:2400+Math.random()*1800,q:1.5,curve:3,dest:bus});
      sounds.cock(t+.42);[52,57,59,64,62,59,57].forEach((n,i)=>pluck(t+.72+i*.16,NOTE(n),{gain:.3,bright:.6}));
    },
    // 最后的幸存者：胜利的拨弦旋律
    win(t){[[52,0],[59,.18],[64,.36],[68,.54],[71,.72],[76,.98]].forEach(([n,d])=>pluck(t+d,NOTE(n),{gain:.32,dur:2,bright:.65}));[40,47,52].forEach(n=>pluck(t+.98,NOTE(n),{gain:.3,dur:2.6,bright:.4}));},
  };
  window.RouletteSound={
    // delay：几秒后再响（按音频时钟排，页面在后台也准时）
    play(kind,delay=0,opts){try{init();if(ctx.state==='suspended')ctx.resume();sounds[kind]?.(ctx.currentTime+.02+Math.max(0,delay||0),opts);}catch{}},
    unlock(){try{init();if(ctx.state==='suspended')ctx.resume();}catch{}},
    // 调音量：之后排的声音按新音量（每个声音只有几秒，拖动时马上就能听出来）
    setVolume({effects,music}={}){
      if(Number.isFinite(effects))volume.effects=Math.max(0,Math.min(1,effects));
      if(Number.isFinite(music))volume.music=Math.max(0,Math.min(1,music));
    },
  };
})();
