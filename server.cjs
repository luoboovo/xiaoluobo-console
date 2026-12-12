const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const QRCode = require('qrcode');
const { ConsoleServices } = require('./lib/services.cjs');
const { safeFace, createAvatarCache } = require('./lib/avatar.cjs');
const { FontLibrary } = require('./lib/fonts.cjs');
const { imageType } = require('./lib/image-type.cjs');
const { servePublic } = require('./lib/static-files.cjs');
const {createImageRenderer,imageEdge}=require('./lib/render-images.cjs');
const { TemplateLibrary, MAX_PACKAGE_BYTES } = require('./lib/templates.cjs');
const { ObsIntegration } = require('./lib/obs.cjs');
const { GiftSnapshot } = require('./lib/gift-snapshot.cjs');
const { GiftWall } = require('./lib/gift-wall.cjs');
const { GiftVideo } = require('./lib/gift-video.cjs');
const { HimeIntegration } = require('./lib/hime.cjs');
const { uploadMedia, serveMedia, serveFile } = require('./lib/overtime-media.cjs');
const { createPlatformGames } = require('./lib/platform-games.cjs');
const { exempt: idleExempt } = require('./lib/idle-kick.cjs');
const { uploadAsset,serveAsset } = require('./lib/feeding-assets.cjs');
const { pruneAssets,assetNames } = require('./lib/asset-cleanup.cjs');
const { createPanelGenerator } = require('./lib/game-panels.cjs');
const { WebSocketServer } = require('ws');
const LOTTERY_MODES=[...require('./lib/lottery.cjs').MODES,'grid'];
const { LiveRobot, AI_PROVIDERS } = require('./lib/robot.cjs');
const { RobotRooms } = require('./lib/robot-rooms.cjs');
const { FeatureSwitches } = require('./lib/feature-switches.cjs');
const { LiveMemory } = require('./lib/live-memory.cjs');
const { roomId } = require('./lib/protocol.cjs');
const { PublicView } = require('./lib/public-view.cjs');
const { RelayClient } = require('./lib/relay-client.cjs');
const { SHOP, SHOP_HOME } = require('./lib/shop.cjs');
const { EntrancePlayer } = require('./lib/entrance-player.cjs');
const { DrawGuessHub } = require('./lib/draw-guess-hub.cjs');
const { TOPICS: DRAW_TOPICS } = require('./lib/draw-guess-words.cjs');
const { FuwengHub } = require('./lib/fuweng-hub.cjs');
const { NowPlaying } = require('./lib/now-playing.cjs');
const { LicenseManager, readMachineId, formatMachine, readDefaultPolicy } = require('./lib/license.cjs');
const { LICENSE_PUBLIC_KEY, LICENSE_CLOUD_PUBLIC_KEY } = require('./lib/license-key.cjs');

// Overlay pages subscribe to one channel; everything else is a console page.
const CHANNELS = { bomb:new Set(['number-bomb']), draw:new Set(['draw-guess','draw-ink','draw-qr']), roulette:new Set(['roulette']), dice:new Set(['dice']), fuweng:new Set(['fuweng','fuweng-cue','fuweng-qr']), song:new Set(['song-request','song-audio']), blackjack:new Set(['blackjack']), mower:new Set(['mower']), battle:new Set(['battle']), lottery:new Set(['lottery']), feeding:new Set(['feeding','feeding-motion','feeding-physics']), overtime:new Set(['overtime','overtime-clock','overtime-media']), scene:new Set(['noodle','noodle-motion']), danmaku:new Set(['message','danmaku-history','danmaku','danmaku-demo']), entrance:new Set(['entrance','entrance-assets']), giftwall:new Set(['gift-wall','gift-wall-gift','gift-wall-try','gift-wall-clear','gift-video-play','gift-video-stop','gift-video-assets']) };
const MOTION = new Set(['noodle-motion','feeding-motion','feeding-physics','draw-ink','song-audio','fuweng-cue']);
// High-frequency frames bypass the 100ms state coalescing.
// 礼物墙的每一份礼物都要送到，不能被 100ms 合并掉。
const REALTIME = new Set([...MOTION,'overtime-clock','overtime-media','entrance','entrance-assets','gift-wall-gift','gift-wall-try','gift-wall-clear','gift-video-play','gift-video-stop']);
// 飘屏弹幕没授权时，那个画面只收状态（好显示「需要授权」），不收弹幕。
const accepts = (client, type, data) => client.floatLocked?.() && type !== 'danmaku' ? false : client.channel ? CHANNELS[client.channel].has(type)&&(type!=='lottery'||client.lotteryGame===data.game) : !(client.consoleOnly && MOTION.has(type));
const BODY_LIMITS = { '/api/robot/blindbox/import':5*1024*1024, '/api/templates/import':MAX_PACKAGE_BYTES, '/api/diagnostics/client':32768, '/api/feeding/motion':300000, '/api/gift-wall/image':4*1024*1024, '/api/gift-wall/long-image':42*1024*1024 };
const CLIENT_EVENTS = ['runtime_error','promise_error','page_stall','resource_error','operation_error'];
const DRAW_PLAYER_FILES = ['/draw/','/draw-guess/player.js','/draw-guess/player.css','/draw-guess/ink.js'];
// 像素大富翁的扫码玩家页：页面和图片本身不含数据，进游戏靠链接里的访问码
const fuwengPlayerFile = pathname => pathname === '/fuweng/play/' || /^\/fuweng\/(?:play\.(?:js|css)|board\.json|assets\/[a-z0-9-]+\.webp)$/.test(pathname);
const CLIENT_PAGES = ['/','/noodle/','/overtime/','/feeding/','/lottery/','/number-bomb/','/draw-guess/','/roulette/','/dice/','/fuweng/','/blackjack/','/mower/','/danmaku/','/danmaku/float/','/battle/','/entrance/','/song/','/gift-record/','/gift-effects/'];

// 机器码每次启动只读一次系统（测试里会反复启动）。
let machineOnce;
async function startServer(options = {}) {
  const diagnostics=options.diagnostics;
  const services = await new ConsoleServices({ dataDir: path.join(__dirname, '.local-data'), seedDir: path.join(__dirname, 'data'), ...options }).init();
  services.state.version = require('./package.json').version;
  const templates=await new TemplateLibrary(services.dataDir).init();
  const images=createImageRenderer(error=>diagnostics?.log('warn','images.resize_failed',{error}));
  const games={};
  const common={dataDir:services.dataDir,seedDir:services.seedDir,templates,feedingLegacyFiles:options.feedingLegacyFiles||[]};
  games.bilibili=await createPlatformGames({...common,platform:'bilibili',catalog:services.biliGifts.length>=12?services.biliGifts:require('./data/gifts.json').list,legacyFiles:options.overtimeLegacyFiles||[]});
  games.douyin=await createPlatformGames({...common,platform:'douyin',catalog:services.dyGifts.length>=12?services.dyGifts:require('./data/douyin-gifts.json').list,source:games.bilibili.noodle});
  let {noodle,overtime,feeding,lottery,numberBomb,drawGuess,roulette,dice,fuweng,blackjack,mower,battle,danmaku,idleKick,song}=games[services.platform];
  // 当前连接的直播间的主播账号：B站来自房间信息的 uid，抖音来自直播网页 roomInfo.anchor。
  const liveAnchor=()=>{
    const live=services.state.live||{};
    if(services.platform==='bilibili'){const uid=Number(live.anchorUid);return uid>0?{uid:String(uid),...(live.anchorName?{name:live.anchorName}:{}),...(live.anchorFace?{face:live.anchorFace}:{})}:null;}
    return live.anchor?.uid||live.anchor?.secUid?live.anchor:null;
  };
  // 这条弹幕是不是主播本人发的（按账号比对，不看昵称）
  const isAnchor=event=>{
    const anchor=liveAnchor();if(!anchor)return false;
    return !!(anchor.uid&&String(event.uid||'')===anchor.uid||anchor.secUid&&event.secUid===anchor.secUid);
  };
  // 弹幕姬的微信群名默认用直播间标题。
  const danmakuState=()=>({...danmaku.snapshot(),enabled:features.isOn('danmaku'),float_locked:!license.allows('danmaku_float'),liveTitle:String(services.state.live?.title||'').slice(0,60)});
  // 机器人设置跨平台共用；DeepSeek Key 和登录凭证一起加密保存。
  // 每个 AI 服务商一个 Key；旧版只存了 DeepSeek 的 deepseekKey，读取时沿用。
  const aiKeys=()=>services.secretData.aiKeys&&typeof services.secretData.aiKeys==='object'?services.secretData.aiKeys:{};
  const keyStore={
    get:provider=>aiKeys()[provider]||(provider==='deepseek'?services.secretData.deepseekKey||'':''),
    set:async(provider,key)=>{
      const previous=structuredClone(services.secretData);
      const next={...aiKeys()};
      if(services.secretData.deepseekKey&&!next.deepseek)next.deepseek=services.secretData.deepseekKey;
      if(key)next[provider]=key;else delete next[provider];
      services.secretData.aiKeys=next;delete services.secretData.deepseekKey;
      try{await services.secretStore.save(services.secretData);}
      catch(error){services.secretData=previous;throw error;}
    }
  };
  // 按机器码授权：激活码和「见过的最晚时间」跟登录凭证一起加密保存；收费清单定时从腾讯云拉（options.licenseOnline）。
  const licenseStore={
    load:async()=>services.secretData.license||null,
    save:async data=>{const previous=services.secretData.license;services.secretData.license=data;try{await services.secretStore.save(services.secretData);}catch(error){services.secretData.license=previous;throw error;}}
  };
  const machine=options.machine||await (machineOnce||=readMachineId()).catch(error=>{diagnostics?.log('warn','license.machine_failed',{error});return formatMachine(require('node:os').hostname());});
  const license=await new LicenseManager({publicKey:options.licensePublicKey||LICENSE_PUBLIC_KEY,licenseKeys:options.licenseCloudKeys||[LICENSE_CLOUD_PUBLIC_KEY],machine,store:licenseStore,defaultPolicy:options.licensePolicy??readDefaultPolicy(services.seedDir),fetchImpl:options.licenseFetch||globalThis.fetch,now:options.licenseNow,log:(level,event,data)=>diagnostics?.log(level,event,data)}).init();
  const allows=id=>license.allows(id);
  const robot=await new LiveRobot(services.dataDir,{services,diagnostics,keyStore,allows,fetchImpl:options.robotFetch||globalThis.fetch}).init();
  // 机器人的其他直播间（主直播间就是上面这个 robot），各自一套设置，共用登录账号和 AI Key。
  const robotRooms=await new RobotRooms({services,dataDir:services.dataDir,main:robot,robotOptions:{diagnostics,keyStore,allows,fetchImpl:options.robotFetch||globalThis.fetch},...(options.robotLink?{createLink:options.robotLink}:{})}).init();
  // 各玩法的总开关（默认全关）：关着的玩法不接直播间的礼物和弹幕。
  const publicView=await new PublicView(services.dataDir).init();
  // 送礼截图：每个直播间（主直播间 + 机器人里加的直播间）各一套设置、记录和后台直播画面。
  // 后台直播画面由桌面客户端提供（options.snapshotTools），网页版只能设置。暂时只支持B站。
  const snapshotTools=options.snapshotTools||null,snapshotRooms=new Map();
  let pushSnapshot=()=>{};
  async function openSnapshot(id){
    const main=id==='main',entry=main?null:robotRooms.extra.get(id);if(!main&&!entry)return null;
    const source=main?services:entry.link,live=snapshotTools?.newLiveCapture?.()||null;
    const short=main?'':String(entry.room).match(/(\d+)\D*$/)?.[1]||id;
    const defaultFolder=snapshotTools?.defaultFolder?(main?snapshotTools.defaultFolder:require('node:path').join(snapshotTools.defaultFolder,`直播间${short}`)):null;
    const snap=await new GiftSnapshot(main?services.dataDir:robotRooms.dirOf(id),{capture:live?options=>live.capture(options):null,viewer:()=>live?live.status():null,...(defaultFolder?{defaultFolder}:{}),platform:()=>main?services.platform:'bilibili',gifts:()=>main?services.gifts:source.gifts}).init();
    // 开了截图、这个直播间连着B站时，后台一直开着它的直播画面；否则关掉（省流量）。
    const sync=()=>{
      if(!live)return;
      const state=source.state.live||{},want=snap.config.enabled&&snap.platform()==='bilibili'&&['connected','connecting','reconnecting'].includes(state.status)&&state.roomId;
      live.sync(want?{room:String(state.roomId),cookie:services.secretData?.cookie||''}:null).catch(error=>diagnostics?.log('warn','live_capture.sync_failed',{error}));
    };
    const onEvent=event=>{Promise.resolve(snap.receive(event)).catch(error=>diagnostics?.log('warn','gift_snapshot.failed',{error}));};
    source.on('event',onEvent);source.on('state',sync);snap.on('state',()=>{pushSnapshot(id);sync();});live?.onStatus(()=>pushSnapshot(id));
    const record={snap,live,close:async()=>{source.off('event',onEvent);source.off('state',sync);live?.close();await snap.close();}};
    snapshotRooms.set(id,record);sync();return record;
  }
  await openSnapshot('main');
  // 机器人里加/删直播间时跟着加/删（排队做，不会重复打开）。
  let snapshotSync=Promise.resolve();
  const syncSnapshotRooms=()=>{snapshotSync=snapshotSync.then(async()=>{
    for(const id of robotRooms.extra.keys())if(!snapshotRooms.has(id))await openSnapshot(id);
    for(const [id,record]of snapshotRooms)if(id!=='main'&&!robotRooms.extra.has(id)){snapshotRooms.delete(id);await record.close();}
  }).catch(error=>diagnostics?.log('warn','gift_snapshot.rooms_failed',{error}));return snapshotSync;};
  await syncSnapshotRooms();robotRooms.on('rooms',syncSnapshotRooms);
  const snapshotFor=room=>{const record=snapshotRooms.get(room||'main');if(!record)throw new Error('没有这个直播间，可能已经删掉了');return record.snap;};
  const snapshotState=room=>({...snapshotFor(room).snapshot(),room:room||'main'});
  const features=await new FeatureSwitches(services.dataDir,{defaultOn:options.featuresOn,allows}).init();
  // 礼物墙：礼物记录卡片（控制台画好图传回来存到电脑上）+ 礼物特效。默认上锁，激活码带了才能用。
  const giftValue=event=>GiftSnapshot.prototype.valueOf.call({platform:()=>services.platform,gifts:()=>services.gifts},event);
  const giftWall=await new GiftWall(services.dataDir,{platform:()=>services.platform,gifts:()=>services.gifts,valueOf:giftValue,iconOf:gift=>`/api/gifts/${gift.id}/image?platform=${services.platform}`,...(snapshotTools?.defaultFolder?{defaultFolder:path.join(path.dirname(snapshotTools.defaultFolder),'小萝卜礼物记录')}:{})}).init();
  // 大礼物特效：主播挑中的才从 B站下载；弹幕「🥕礼物名」或控制台触发，在礼物特效画面上放
  const giftVideo=await new GiftVideo(services.dataDir,{fetchImpl:options.giftVideoFetch||globalThis.fetch}).init();
  const giftWallState=()=>({...giftWall.snapshot(),enabled:features.isOn('gift_wall'),locked:!license.allows('gift_wall'),desktop:!!snapshotTools?.openPath});
  // 控制台默认打开现在连的平台的清单
  const giftVideoState=()=>({...giftVideo.snapshot(),platform:services.platform==='douyin'?'douyin':'bilibili',bulk:giftVideo.bulkView()});
  const giftWallReady=()=>{if(!license.allows('gift_wall'))throw Object.assign(new Error('「礼物墙」需要授权，请到 配置 → 授权 里激活'),{code:'LICENSE'});};
  // 授权变了：玩法开关重画；机器人把没授权还开着的功能关掉，并在实时消息里说一声。
  license.on('change',async state=>{
    broadcast('license',state);broadcast('danmaku',danmakuState());features.relicense();relay.relicense();broadcast('relay',relay.snapshot());
    try{
      const off=[...await robot.enforceLicense(),...await robotRooms.enforceLicense()];
      if(off.length)services.addEvent('system','',`授权${state.ended?.length?'到期':'变了'}，已关掉：${off.join('、')}`);
    }catch(error){diagnostics?.log('warn','license.enforce_failed',{error});}
  });
  // 主直播间连上就记住，下次打开自动连回去；只有手动点「断开」才不再自动连。
  const liveMemory=await new LiveMemory(services,{diagnostics,...options.liveMemory}).init();
  const lotteryFor=mode=>{const key=mode??'wheel';if(!LOTTERY_MODES.includes(key))throw new Error('抽奖玩法无效');return lottery[key];};
  const mediaListeners=new Set();
  let actions = Promise.resolve(), giftBatch, pendingGifts=0, liveStamp='';
  // Every state-changing operation runs in order; a failed step never blocks the next one.
  const enqueue = work => { const run = actions.then(work); actions = run.catch(() => {}); return run; };
  const generatePanelOnce=createPanelGenerator({diagnostics});
  // 上传素材只增不减会占满系统盘；启动时和改完设置后，清理已不在任何规则里的素材。
  let pruneTimer,pruning=Promise.resolve();
  const prune=()=>{pruning=pruning.then(async()=>{for(const game of Object.values(games)){
    const result=await pruneAssets(game.dir,assetNames(game.overtime.state,game.feeding.state,game.mower.state.config,game.danmaku.state,robot.config,...[...robotRooms.extra.values()].map(entry=>entry.robot.config))).catch(error=>{diagnostics?.log('warn','assets.prune_failed',{error});return {removed:0};});
    if(result.removed)diagnostics?.log('info','assets.pruned',{dir:path.basename(game.dir),...result});
  }});return pruning;};
  const schedulePrune=()=>{clearTimeout(pruneTimer);pruneTimer=setTimeout(prune,30000);pruneTimer.unref();};
  prune();
  const avatars = createAvatarCache(services);
  // 本机字体库：控制台选字体用，画面在别的电脑上打开时也从这里取字体文件
  const fontLibrary = options.fontLibrary || new FontLibrary();
  const clients = new Set();
  const write = (res, frame) => {
    if (res.destroyed) { clients.delete(res); return; }
    // A stalled browser reconnects to the current scene instead of buffering an entire stream.
    if (res.writableLength > 1024 * 1024) { clients.delete(res); res.destroy(); return; }
    res.write(frame);
  };
  const frameOf = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  const send = (res, type, data) => write(res, frameOf(type, data));
  // The three OBS shop layers get a snapshot up to ten times a second; template, config, template list and
  // presets make up most of it and rarely change. A scene socket gets them only when they differ from what
  // that socket last received (a new socket always starts with the full snapshot); the page keeps its copy.
  const NOODLE_STATIC = ['template','config','templates','presets'];
  const noodleFrames = state => {
    let full, slim;
    return {
      stamp: JSON.stringify(NOODLE_STATIC.map(key => state[key])),
      full: () => full ??= frameOf('noodle', state),
      slim: () => slim ??= frameOf('noodle', {...state, ...Object.fromEntries(NOODLE_STATIC.map(key => [key, undefined]))})
    };
  };
  const sendNoodle = (client, frames) => {
    if (client.channel === 'scene' && client.noodleStatic === frames.stamp) return write(client, frames.slim());
    if (client.channel === 'scene') client.noodleStatic = frames.stamp;
    write(client, frames.full());
  };
  const deliverNoodle = state => {
    const frames = noodleFrames(state);
    for (const client of clients) if (accepts(client, 'noodle', state)) sendNoodle(client, frames);
  };
  const deliver = (type, data) => {
    if (!clients.size) return;
    if (type === 'noodle') return deliverNoodle(data);
    const frame=frameOf(type, data);
    for (const client of clients) if (accepts(client, type, data)) write(client,frame);
  };
  // Overtime frames carry every viewer (about 1 MB for 5,000 viewers). Overlays never read the viewer list or
  // history, and the console's statistics refresh at most once a second, so a gift burst no longer pushes and
  // re-parses that list ten times a second in every window.
  const OVERTIME_PEOPLE_MS = 1000;
  let peopleSent = null, peopleSentAt = 0, peopleTimer = null;
  // 浮窗只要最近几条送礼，用来播「礼物飞向时钟」的特效；完整流水和观众榜只给控制台。
  // 昵称：拿得到完整昵称就显示；平台只给打码昵称（带 *）时显示「第一个字***」；完全没有昵称显示「神秘观众」。
  const giftUser = user => { const name = String(user || '').trim(); if (!name || name === '未知观众') return '神秘观众'; return name.includes('*') ? [...name][0] + '***' : name; };
  const overlayOvertime = state => ({...state, people:undefined, history:undefined, floats:(state.floats || []).map(({key,...item}) => ({...item,user:item.source === 'gift' ? giftUser(item.user) : ''})), recent:(state.history || []).slice(0,12).filter(record => record.id && (record.added !== '0' || record.reduced !== '0')).map(({id,time,user,gift_id,gift_name,count,operation,added,reduced}) => ({id,time,user:giftUser(user),gift_id,gift_name,count,operation,added,reduced}))});
  const deliverOvertime = state => {
    if (!clients.size) return;
    let overlay, consoleFrame, consoleHasPeople = false;
    for (const client of clients) {
      if (!accepts(client, 'overtime', state)) continue;
      if (client.channel) { write(client, overlay ??= frameOf('overtime', overlayOvertime(state))); continue; }
      if (!consoleFrame) {
        const now = Date.now(), changed = state.people !== peopleSent;
        consoleHasPeople = changed && (state.people.length <= 200 || now - peopleSentAt >= OVERTIME_PEOPLE_MS);
        if (consoleHasPeople) { peopleSent = state.people; peopleSentAt = now; }
        else if (changed && !peopleTimer) peopleTimer = setTimeout(() => { peopleTimer = null; broadcast('overtime'); }, OVERTIME_PEOPLE_MS - (now - peopleSentAt));
        // A frame without `people` keeps the list the console already has.
        consoleFrame = frameOf('overtime', consoleHasPeople ? state : {...state, people:undefined});
      }
      write(client, consoleFrame);
    }
  };
  const pendingStates = new Map(), pendingMessages = [];
  let broadcastTimer;
  const broadcast = (type, data) => {
    if (!clients.size) return;
    if (REALTIME.has(type)) return deliver(type, data);
    if (type === 'message') {
      pendingMessages.push(data);
      if (pendingMessages.length > 200) pendingMessages.shift();
    } else pendingStates.set(type==='lottery'?'lottery:'+data.game:type==='robot'?'robot:'+(data.room||'main'):type, data);
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      for (const [key, latest] of pendingStates){const kind=key.split(':')[0];if(kind==='overtime'){deliverOvertime(overtime.snapshot());continue;}deliver(kind, kind === 'noodle' ? noodle.snapshot() : kind === 'feeding' ? feeding.snapshot() : latest);}
      pendingStates.clear();
      if (pendingMessages.length) {
        const frame = pendingMessages.map(event => frameOf('message', event)).join('');
        for (const client of clients) if (!client.channel || (client.channel === 'danmaku' && features.isOn('danmaku') && !client.floatLocked?.())) write(client, frame);
        pendingMessages.length = 0;
      }
    }, 100);
  };
  let danmakuTitle='';
  services.on('state', state => {
    broadcast('state',state);robotRooms.changed();
    // 21点的庄家就是主播：连上直播间后庄家位置换成主播的昵称和头像
    blackjack.setDealer(liveAnchor()).catch(error=>services.addEvent('system','',`21点：${error.message}`));
    drawGuess.setHostProfile(liveAnchor()).catch(error=>services.addEvent('system','',`你画我猜：${error.message}`));
    fuweng.setHostProfile(liveAnchor());
    // 飘屏弹幕的样子每个直播间各存一套：按主播账号认（抖音的房间号每次开播都会变）。
    if(state.live?.status==='connected'){
      const anchor=liveAnchor();
      danmaku.useRoom(anchor?.secUid||anchor?.uid||state.live.roomId,anchor?.name);
    }
    // 直播间标题变了（连上 / 换房间 / 断开），弹幕姬的默认群名跟着变。
    if((state.live?.title||'')!==danmakuTitle){danmakuTitle=state.live?.title||'';broadcast('danmaku',danmakuState());}
    if(diagnostics){
      const live={platform:services.platform,status:state.live.status,liveStatus:state.live.liveStatus,error:state.live.error};
      const stamp=JSON.stringify(live);
      if(stamp!==liveStamp){liveStamp=stamp;diagnostics.log(live.error?'warn':'info','live.state',live);}
    }
  });
  robot.on('state',state=>{broadcast('robot',{...state,room:'main'});robotRooms.changed();});
  robotRooms.on('robot',(id,state)=>broadcast('robot',{...state,room:id}));
  // 主直播间的专属进场视频：在自己的画面（/entrance/）里排队播，不和加班机素材混；音量按机器人里每个视频单独设。
  const drawHub=new DrawGuessHub({game:()=>drawGuess,diagnostics});
  const fuwengHub=new FuwengHub({game:()=>fuweng,allowed:()=>license.allows('fuweng')});
  // 一键外网扫码：控制台主动连小萝卜的中转服务器。只给观众页面的文件和两个游戏的扫码连接，别的接口不给。
  const relay=await new RelayClient(services.dataDir,{...((options.relayUrl??process.env.XLB_RELAY_URL)!==undefined?{url:options.relayUrl??process.env.XLB_RELAY_URL}:{}),
    log:(level,event,data)=>diagnostics?.log(level,event,data),...(options.relayRetryMs?{retryMs:options.relayRetryMs}:{}),
    license:()=>{
      const info=license.license();
      if(info.status!=='ok')return {ok:false,reason:info.error||'外网扫码要先激活：到 配置 → 授权 里填激活码'};
      if(!license.allows('public_scan'))return {ok:false,reason:'你的激活码里没有「一键外网扫码」，请到 配置 → 授权 里激活'};
      return {ok:true,code:license.codeFor('public_scan')};
    },
    needed:()=>features.isOn('draw_guess')||license.allows('fuweng')&&fuweng.engine.config.join_mode==='scan',
    openFile:async pathname=>{
      if(!DRAW_PLAYER_FILES.includes(pathname)&&!fuwengPlayerFile(pathname))return null;
      const file={type:'',body:null},sink={writeHead:(status,headers)=>{file.type=headers['Content-Type'];},end:body=>{file.body=body;}};
      return await servePublic(sink,path.join(__dirname,'public'),pathname,images,path.join(services.dataDir,'render-cache'))&&file.body?file:null;
    },
    openSocket:url=>url.pathname==='/draw/socket'?drawHub.remote(url):url.pathname==='/fuweng/socket'?fuwengHub.remote(url):null
  }).init();
  relay.on('change',state=>{broadcast('relay',state);broadcast('draw-qr',{at:Date.now()});broadcast('fuweng-qr',{at:Date.now()});});
  fuweng.on('key',()=>broadcast('fuweng-qr',{at:Date.now()}));
  const entrance=new EntrancePlayer({mediaDir:()=>path.join(games[services.platform].dir,'overtime-media'),volumeOf:uid=>robot.entranceVolume(uid),mediaList:()=>robot.config.entrance.list.map(item=>item.media)});
  entrance.on('cue',cue=>broadcast('entrance',cue));
  // 名单里的视频清单：画面拿到后在后台提前下载、存在播放那台电脑上（外网带宽小也只下一次）。
  const pushEntranceAssets=()=>entrance.assets().then(list=>broadcast('entrance-assets',list)).catch(error=>diagnostics?.log('warn','entrance.assets_failed',{error}));
  robot.on('entrance',cue=>entrance.play(cue.media,cue.uid).catch(error=>{cue.fail(error);diagnostics?.log('warn','robot.entrance_failed',{error});}));
  robot.on('entrance_volume',()=>{entrance.refreshVolume();pushEntranceAssets();});
  robotRooms.on('rooms',list=>broadcast('robot-rooms',list));
  // 弹幕姬的三个画面（控制台预览、「打开画面」的窗口、OBS 里的地址）共用服务器这一份消息：
  // 真实弹幕 + 「发几条试试」的演示消息，「清空」对所有画面一起生效，后打开的画面也补上同样的消息。
  let danmakuDemo=[], danmakuClearedAt=0, danmakuWasOn=features.isOn('danmaku');
  const danmakuFeed=()=>[...services.events, ...danmakuDemo].filter(event=>event.time>danmakuClearedAt).sort((a,b)=>b.time-a.time).slice(0,100);
  features.on('change',list=>{
    broadcast('features',list);broadcast('danmaku',danmakuState());broadcast('gift-wall',giftWallState());
    // 总开关重新打开：所有画面一起补上最近的消息（和 danmaku 状态同一批送出，画面先知道已打开再收历史）。
    const on=features.isOn('danmaku');if(on&&!danmakuWasOn)broadcast('danmaku-history',danmakuFeed());danmakuWasOn=on;
  });
  services.on('event', event => robot.receive(event));
  services.on('event', event => {if(event.type==='gift'&&features.isOn('gift_wall'))giftWall.receive(event);});
  // 大礼物特效：弹幕「🥕礼物名」，或者真的送了已下载的礼物（B站、抖音都算）
  services.on('event', event => {if((event.type==='chat'||event.type==='gift')&&features.isOn('gift_wall'))giftVideo.receive(event,{anchor:event.type==='chat'&&isAnchor(event)});});
  giftVideo.on('play',cue=>broadcast('gift-video-play',cue));
  // 特效画面拿到清单后在后台提前下载、存在播放那台电脑上（和进场视频一样，外网带宽小也只下一次）
  giftVideo.on('assets',list=>broadcast('gift-video-assets',list));
  giftWall.on('gift',rec=>broadcast('gift-wall-gift',rec));
  giftWall.on('state',()=>broadcast('gift-wall',giftWallState()));
  giftWall.on('clear',()=>broadcast('gift-wall-clear',{}));
  pushSnapshot=room=>{if(snapshotRooms.has(room))broadcast('gift-snapshot',snapshotState(room));};
  services.on('event', event => {
    if(event.type==='system')diagnostics?.log('warn','system.message',{message:event.text,platform:services.platform});
    if (event.uid && event.face) noodle.rememberFace(event);
    // 挂机踢人：弹幕、礼物、点赞都算这位观众还在玩
    idleKick.touch(event);
    // 点赞只给萝卜割草用（召唤最低级的小草），不进礼物批次。
    if (event.type === 'like' && features.isOn('mower')) mower.receiveLike(event).catch(error=>services.addEvent('system','',`萝卜割草：${error.message}`));
    // 弹幕姬：观众发口令换定制气泡；每条弹幕标上这位观众现在用的气泡。
    if (event.type === 'chat' && features.isOn('danmaku')) {
      const command = danmaku.command(event);
      if (command) event.bubbleCommand = command;
      const bubble = danmaku.bubbleFor(event);
      if (bubble) event.bubble = bubble;
    }
    const chat=event.type==='chat';
    if (event.type !== 'gift' && !event.face && !chat) { broadcast('message', event); return; }
    if (event.type === 'gift') pendingGifts++;
    // Gifts, chat and avatar updates share one ordered batch. Queuing avatars and chat as separate steps
    // split a busy room's gifts into one batch (and one full save) per gift. Manual actions still close the batch.
    if (!giftBatch || giftBatch.tail !== actions || giftBatch.events.length >= 128) {
      const batch = {events:[],gifts:0,noodle,overtime,feeding,numberBomb,drawGuess,roulette,dice,fuweng,blackjack,mower,battle,song,lotteries:Object.values(lottery),grid:lottery.grid};
      const receive = actions.then(async () => {
        const started=performance.now();
        diagnostics?.context({operation:'gift.batch',batchSize:batch.gifts,pendingGifts});
        try {
        if (giftBatch === batch) giftBatch = null;
        const faceTargets=[...batch.lotteries,batch.numberBomb,batch.drawGuess,batch.roulette,batch.dice,batch.fuweng,batch.blackjack,batch.song];
        // Number bomb and the name-list lotteries never take gifts, so they replay avatars and chat in arrival order.
        for(const {event,face} of batch.events){
          if(event.face)for(const target of faceTargets)await target.rememberFace(event).catch(error=>services.addEvent('system','',`游戏头像：${error.message}`));
          if(event.type!=='chat')continue;
          if(features.isOn('number_bomb'))await Promise.resolve().then(()=>batch.numberBomb.receiveChat({...event,face,anchor:isAnchor(event)})).catch(error=>services.addEvent('system','',`数字炸弹：${error.message}`));
          if(features.isOn('draw_guess'))await Promise.resolve().then(()=>batch.drawGuess.receiveChat({...event,face,anchor:isAnchor(event)})).catch(error=>services.addEvent('system','',`你画我猜：${error.message}`));
          if(features.isOn('roulette'))await Promise.resolve().then(()=>batch.roulette.receiveChat({...event,face,anchor:isAnchor(event)})).catch(error=>services.addEvent('system','',`西部轮盘：${error.message}`));
          if(features.isOn('dice'))await Promise.resolve().then(()=>batch.dice.receiveChat({...event,face,anchor:isAnchor(event)})).catch(error=>services.addEvent('system','',`摇骰子：${error.message}`));
          if(features.isOn('fuweng'))await Promise.resolve().then(()=>batch.fuweng.receiveChat({...event,face})).catch(error=>services.addEvent('system','',`像素大富翁：${error.message}`));
          if(features.isOn('blackjack'))await Promise.resolve().then(()=>batch.blackjack.receiveChat({...event,face,anchor:isAnchor(event)})).catch(error=>services.addEvent('system','',`21点：${error.message}`));
          if(features.isOn('lottery'))await Promise.resolve().then(async()=>{for(const target of batch.lotteries)if(target.mode!=='grid')await target.receiveChat({...event,face});}).catch(error=>services.addEvent('system','',`抽奖：${error.message}`));
          if(features.isOn('mower'))await Promise.resolve().then(()=>batch.mower.receiveChat({...event,face})).catch(error=>services.addEvent('system','',`萝卜割草：${error.message}`));
          if(features.isOn('song_request'))await Promise.resolve().then(()=>batch.song.receiveChat({...event,face,manager:isAnchor(event)||!!event.admin})).catch(error=>services.addEvent('system','',`点歌台：${error.message}`));
          if(features.isOn('battle'))await Promise.resolve().then(()=>batch.battle.receiveChat(event)).catch(error=>services.addEvent('system','',`泽小酱闯关：${error.message}`));
        }
        const events = batch.events.filter(item=>item.event.type==='gift').map(({event:gift}) => ({...gift,face:batch.noodle.faces.get(gift.uid) || gift.face}));
        const overtimeError = error => services.addEvent('system', '', `加班机：${error.message}`);
        if(events.length&&features.isOn('overtime'))await batch.overtime.receiveBatch(events,overtimeError).catch(overtimeError);
        if(events.length&&features.isOn('lottery'))await batch.grid.receiveBatch(events).catch(error=>services.addEvent('system','',`骰子大冒险：${error.message}`));
        if(events.length&&features.isOn('mower'))await batch.mower.receiveBatch(events).catch(error=>services.addEvent('system','',`萝卜割草：${error.message}`));
        if(events.length&&features.isOn('battle'))await batch.battle.receiveBatch(events).catch(error=>services.addEvent('system','',`泽小酱闯关：${error.message}`));
        // Feeding counts both gifts and chat, so only a chat that changes feeding splits its gift run.
        const feedingError=error=>services.addEvent('system','',`吃吃吃：${error.message}`);
        let run=[],index=0;
        if(features.isOn('feeding'))for(const {event} of batch.events){
          if(event.type==='gift'){run.push(events[index++]);continue;}
          if(event.type!=='chat'||!batch.feeding.chatRules(event).length)continue;
          if(run.length){await batch.feeding.receiveBatch(run).catch(feedingError);run=[];}
          await Promise.resolve().then(()=>batch.feeding.receiveChat(event)).catch(feedingError);
        }
        if(run.length&&features.isOn('feeding'))await batch.feeding.receiveBatch(run).catch(feedingError);
        // Re-read avatars here: newer ones may arrive while the earlier stages save.
        if(features.isOn('noodle'))for (const gift of events) await batch.noodle.receive({...gift,face:batch.noodle.faces.get(gift.uid) || gift.face},false).catch(error => services.addEvent('system','',error.message));
        await new Promise(resolve => setImmediate(resolve));
        } finally {
          pendingGifts-=batch.gifts;
          const elapsedMs=Math.round(performance.now()-started);
          if(elapsedMs>=1000)diagnostics?.log('warn','gift.slow_batch',{elapsedMs,count:batch.gifts,pendingGifts});
          diagnostics?.context({operation:null,pendingGifts});
        }
      });
      actions = receive.catch(error => services.emit('event', { type: 'system', text: error.message, time: Date.now() }));
      batch.tail = actions; giftBatch = batch;
    }
    giftBatch.events.push({event,face:chat?safeFace(event.face)||noodle.faces.get(event.uid)||noodle.faces.get(String(event.uid))||'':''});
    if (event.type === 'gift') giftBatch.gifts++;
    broadcast('message', event);
  });
  // 推送更新只在桌面版里有（options.updater），用 node server.cjs 跑时显示「当前运行方式不支持自动更新」。
  const updater=options.updater||null;
  const updateState=()=>updater?updater.snapshot():{supported:false,current:services.state.version||""};
  updater?.on("state",state=>broadcast("update",state));
  for(const [platform,game]of Object.entries(games)){
    const current=listener=>(...args)=>{if(services.platform===platform)listener(...args);};
    game.noodle.on('change',current(()=>broadcast('noodle')));
    game.noodle.on('motion',current(motion=>broadcast('noodle-motion',motion)));
    game.feeding.on('state',current(state=>broadcast('feeding',state)));
    game.numberBomb.on('state',current(state=>broadcast('number-bomb',state)));
    game.idleKick.on('state',current(state=>broadcast('idle-kick',state)));
    game.drawGuess.on('state',current(state=>broadcast('draw-guess',state)));
    game.drawGuess.on('ink',current(op=>broadcast('draw-ink',op)));
    game.roulette.on('state',current(state=>broadcast('roulette',state)));
    game.roulette.on('error-message',current(message=>services.addEvent('system','',`西部轮盘：${message}`)));
    game.dice.on('state',current(state=>broadcast('dice',state)));
    game.song.on('state',current(state=>broadcast('song-request',state)));
    game.dice.on('error-message',current(message=>services.addEvent('system','',`摇骰子：${message}`)));
    game.fuweng.on('state',current(state=>{broadcast('fuweng',state);relay.sync();}));
    game.fuweng.on('cue',current(cue=>broadcast('fuweng-cue',cue)));
    game.fuweng.on('error-message',current(message=>services.addEvent('system','',`像素大富翁：${message}`)));
    game.blackjack.on('state',current(state=>broadcast('blackjack',state)));
    game.mower.on('state',current(state=>broadcast('mower',state)));
    game.battle.on('state',current(state=>broadcast('battle',state)));
    game.danmaku.on('state',current(()=>broadcast('danmaku',danmakuState())));
    game.danmaku.on('error-message',current(message=>services.addEvent('system','',`弹幕姬：${message}`)));
    for(const target of Object.values(game.lottery))target.on('state',current(state=>broadcast('lottery',state)));
    game.lottery.grid.on('error-message',current(message=>services.addEvent('system','',`骰子大冒险：${message}`)));
    game.feeding.on('motion',current(motion=>broadcast('feeding-motion',motion)));
    game.feeding.on('physics',current(frame=>broadcast('feeding-physics',frame)));
    game.overtime.on('state',current(state=>broadcast('overtime',state)));
    game.overtime.on('media',current(cue=>{broadcast('overtime-media',cue);for(const listener of mediaListeners)listener(cue);}));
  }
  fuweng.resume();
  let origin, obs, hime, closed=false, autoSyncTimer, giftSyncTicker;
  // 点歌台的 CD 唱片机：读电脑在放的歌（Windows 播放器信息，options.nowPlaying）和电脑声音大小（桌面版的 options.audioMeter）。
  // 只有点歌台总开关和当前平台的「CD 唱片机」都开着时才去读，关了就停。
  const nowPlaying=options.nowPlaying===false?null:options.nowPlaying||new NowPlaying();
  const audioMeter=options.audioMeter||null;
  let listening=false,audioInfo=null;
  // 录音那边的设备列表和状态（桌面版才有）：给当前平台的点歌台，控制台的「声音来源」下拉用
  audioMeter?.watch?.(info=>{audioInfo=info;song.setAudio({...info,available:true}).catch(()=>{});});
  const syncListening=()=>{
    const config=song.snapshot().config,want=!closed&&features.isOn('song_request')&&!!config.cd;
    // 声音来源：'' = 电脑扬声器（系统回放），否则录这个录音设备（机架的虚拟声卡）
    if(want)audioMeter?.setDevice?.(config.audio_device);
    if(want===listening)return;
    listening=want;
    if(want){nowPlaying?.start();if(nowPlaying)song.setPlayer(nowPlaying.state).catch(()=>{});try{audioMeter?.start(frame=>broadcast('song-audio',frame));}catch(error){diagnostics?.log('warn','song.audio_failed',{error});}}
    else{nowPlaying?.stop();audioMeter?.stop();broadcast('song-audio',null);}
  };
  nowPlaying?.on('state',state=>{song.setPlayer(state).catch(()=>{});});
  for(const game of Object.values(games))game.song.on('state',()=>syncListening());
  features.on('change',()=>{syncListening();relay.sync();});
  syncListening();
  const giftSyncedAt={}; // 每个平台上次刷新礼物库成功的时间（自动 + 手动）
  const subscribe=(client,url)=>{
    client.channel=Object.keys(CHANNELS).find(key=>url.searchParams.has(key));client.consoleOnly=url.searchParams.has('console');clients.add(client);
    if(client.channel==='bomb')return send(client,'number-bomb',numberBomb.snapshot());
    if(client.channel==='draw'){send(client,'draw-guess',drawGuess.snapshot());return send(client,'draw-ink',drawGuess.inkSnapshot());}
    if(client.channel==='roulette')return send(client,'roulette',roulette.snapshot());
    if(client.channel==='dice')return send(client,'dice',dice.snapshot());
    if(client.channel==='fuweng')return send(client,'fuweng',fuweng.snapshot());
    if(client.channel==='song')return send(client,'song-request',song.snapshot());
    if(client.channel==='blackjack')return send(client,'blackjack',blackjack.snapshot());
    if(client.channel==='mower'){
      client.mowerPlay=url.searchParams.has('play');client.mowerPreview=url.searchParams.has('preview');
      send(client,'mower',mower.snapshot());
      if(mowerLastFrame&&mowerLastPlatform===services.platform)write(client,mowerLastFrame);
      // 新开的操作窗口直接当主画面；其他画面在已有主画面时只跟着显示。
      if(!mowerLeader||client.mowerPlay)pickMowerLeader();else send(client,'mower-role',{leader:false});
      return;
    }
    // 弹幕姬：刚打开时补上最近 30 条，免得画面空着。
    if(client.channel==='battle'){
      client.battlePreview=url.searchParams.has('preview');
      send(client,'battle',battle.snapshot());
      if(battleLastFrame&&battleLastPlatform===services.platform)write(client,battleLastFrame);
      // 已有主画面就只跟着显示；但主画面是控制台预览、新来的是独立窗口或 OBS 时，换新来的当主画面。
      if(!battleLeader||battleLeader.battlePreview&&!client.battlePreview)pickBattleLeader();else send(client,'battle-role',{leader:false});
      return;
    }
    if(client.channel==='danmaku'){
      if(url.searchParams.get('danmaku')==='float')client.floatLocked=()=>!license.allows('danmaku_float');
      send(client,'danmaku',danmakuState());if(client.floatLocked?.())return;
      return send(client,'danmaku-history',danmakuFeed());
    }
    if(client.channel==='giftwall'){send(client,'gift-wall',giftWallState());giftVideo.assets().then(list=>{if(!client.destroyed)send(client,'gift-video-assets',list);}).catch(()=>{});return;}
    if(client.channel==='feeding')return send(client,'feeding',feeding.snapshot());
    if(client.channel==='lottery'){
      const key=url.searchParams.get('game')||'wheel';
      if(!LOTTERY_MODES.includes(key)){client.destroy();clients.delete(client);return;}
      client.lotteryGame=key;return send(client,'lottery',lottery[key].snapshot());
    }
    if(client.channel==='entrance'){send(client,'entrance',entrance.snapshot());entrance.assets().then(list=>{if(!client.destroyed)send(client,'entrance-assets',list);}).catch(()=>{});return;}
    if(client.channel==='overtime')return send(client,'overtime',overlayOvertime(overtime.snapshot()));
    const scene=client.channel==='scene';
    if(!scene)send(client,'state',services.state);
    sendNoodle(client,noodleFrames(noodle.snapshot()));
    if(!scene){for(const room of snapshotRooms.keys())send(client,'gift-snapshot',snapshotState(room));send(client,'features',features.snapshot());send(client,'license',license.snapshot());send(client,'overtime',overtime.snapshot());send(client,'feeding',feeding.snapshot());send(client,'number-bomb',numberBomb.snapshot());send(client,'idle-kick',idleKick.snapshot());send(client,'draw-guess',drawGuess.snapshot());send(client,'roulette',roulette.snapshot());send(client,'dice',dice.snapshot());send(client,'fuweng',fuweng.snapshot());send(client,'song-request',song.snapshot());send(client,'blackjack',blackjack.snapshot());send(client,'mower',mower.snapshot());send(client,'battle',battle.snapshot());send(client,'danmaku',danmakuState());send(client,'gift-wall',giftWallState());for(const target of Object.values(lottery))send(client,'lottery',target.snapshot());send(client,'robot',{...robot.snapshot(),room:'main'});for(const entry of robotRooms.extra.values())send(client,'robot',{...entry.robot.snapshot(),room:entry.id});send(client,'robot-rooms',robotRooms.list());send(client,'update',updateState());}
    if(!client.consoleOnly)send(client,'noodle-motion',noodle.motionSnapshot());
  };
  const download=(res,filename,data)=>{res.setHeader('Content-Disposition',`attachment; filename=${filename}`);return data;};

  // POST handlers receive the parsed JSON body; `scoped` rejects work queued before a platform switch.
  const postRoutes = {
    '/api/public-view': async input => {await publicView.update({enabled:input.enabled,port:input.port,external:input.external,resetToken:input.resetToken===true});await applyPublic();broadcast('draw-qr',{at:Date.now()});broadcast('fuweng-qr',{at:Date.now()});return publicState();},
    '/api/diagnostics/client': input => {
      if(!diagnostics)return {ok:true};
      if(!Array.isArray(input.entries)||input.entries.length>10||input.entries.some(entry=>!entry||!CLIENT_EVENTS.includes(entry.event)||!CLIENT_PAGES.includes(entry.page)||typeof entry.message!=='string'||entry.message.length>2000||entry.stack!==undefined&&(typeof entry.stack!=='string'||entry.stack.length>6000)))throw new Error('诊断记录格式无效');
      for(const entry of input.entries)diagnostics.log(['page_stall','operation_error'].includes(entry.event)?'warn':'error','client.'+entry.event,{page:entry.page,message:entry.message,stack:entry.stack,delayMs:Number.isFinite(entry.delayMs)?entry.delayMs:undefined,action:typeof entry.action==='string'?entry.action.slice(0,100):undefined});
      return {ok:true};
    },
    // 开机自启动 / 挂在后台：只有桌面版（desktop.cjs 传进来 startup）才能设置
    '/api/startup': async input => {
      if(!options.startup)throw new Error('只有桌面版的小萝卜游戏控制台能设置开机启动');
      for(const key of ['autostart','background'])if(input[key]!==undefined&&typeof input[key]!=='boolean')throw new Error('开机启动设置无效');
      const next=await options.startup.set({autostart:input.autostart,background:input.background});
      diagnostics?.log('info','desktop.startup',{autostart:next.autostart,background:next.background});
      return next;
    },
    '/api/diagnostics/open': async () => {
      if(!diagnostics||!options.openLogs)throw new Error('当前运行方式请按日志目录手动打开');
      await options.openLogs(diagnostics.logDir);return {ok:true};
    },
    '/api/platform': async input => {
      if(!['bilibili','douyin'].includes(input.platform))throw new Error('请选择B站或抖音');
      await enqueue(async()=>{
        if(input.platform===services.platform)return;
        services.disconnectLive(false);
        if(overtime.state.mode==='running')await overtime.action({action:'pause'});
        overtime.stopMedia();entrance.stop();
        if(noodle.mode==='running'){noodle.mode='paused';noodle.publish();}
        if(feeding.state.mode==='running')await feeding.action({action:'pause'});
        for(const target of Object.values(lottery))await target.deactivate();
        await numberBomb.deactivate();
        await drawGuess.deactivate();
        await roulette.deactivate();
        await dice.deactivate();
        await fuweng.deactivate();
        await blackjack.deactivate();
        await mower.deactivate();
        await battle.deactivate();
        await services.selectPlatform(input.platform);
        ({noodle,overtime,feeding,lottery,numberBomb,drawGuess,roulette,dice,fuweng,blackjack,mower,battle,danmaku,idleKick,song}=games[input.platform]);
        pendingStates.clear();pendingMessages.length=0;avatars.clear();peopleSent=null;
        broadcast('state',services.state);broadcast('noodle',noodle.snapshot());broadcast('overtime',overtime.snapshot());broadcast('overtime-media',null);pushEntranceAssets();
        broadcast('feeding',feeding.snapshot());
        broadcast('number-bomb',numberBomb.snapshot());
        broadcast('draw-guess',drawGuess.snapshot());drawHub.attach();
        broadcast('roulette',roulette.snapshot());
        broadcast('dice',dice.snapshot());
        fuweng.resume();broadcast('fuweng',fuweng.snapshot());fuwengHub.attach();relay.sync();
        await song.setPlayer(nowPlaying?.state||{});if(audioInfo)await song.setAudio({...audioInfo,available:true});syncListening();
        broadcast('song-request',song.snapshot());
        broadcast('blackjack',blackjack.snapshot());
        broadcast('mower',mower.snapshot());
        broadcast('battle',battle.snapshot());
        broadcast('danmaku',danmakuState());
        broadcast('idle-kick',idleKick.snapshot());
        for(const target of Object.values(lottery))broadcast('lottery',target.snapshot());
        robot.reset();
      });
      liveMemory.resume();
      return {ok:true};
    },
    '/api/login/douyin': async () => { await services.loginDouyin(); return {ok:true}; },
    '/api/login/qr': async () => ({ image: await QRCode.toDataURL(await services.loginQr(), { width: 256, margin: 2, color: { dark: '#243d54', light: '#ffffff' } }) }),
    '/api/login/poll': () => services.loginPoll(),
    '/api/feeding/motion': input => ({ok:true,accepted:feeding.motion(input)}),
    '/api/feeding/action': async (input,scoped) => {const state=await enqueue(scoped(()=>feeding.action(input)));schedulePrune();return {ok:true,state};},
    '/api/lottery/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>lotteryFor(input.game).action(input)))}),
    '/api/robot/action': async input => {const room=input.room||'main',result=await robotRooms.robotFor(room).action(input);return result.config?{ok:true,state:{...result,room}}:{ok:true,...result};},
    '/api/robot/rooms': async input => ({ok:true,...await robotRooms.action(input)}),
    '/api/robot/blindbox/import': async input => {const robot=robotRooms.robotFor(input.room||'main');if(typeof input.csv!=='string')throw new Error('请选择 CSV 文件');const result=await robot.importBlindCsv(input.csv);return {ok:true,...result,state:{...robot.snapshot(),room:input.room||'main'}};},
    '/api/idle-kick/action': async input => {if(input?.action!=='configure')throw new Error('未知操作');return {ok:true,state:await idleKick.configure(input)};},
    '/api/features': async input => ({ok:true,features:await features.set(input?.id,input?.enabled)}),
    '/api/relay': async input => relay.setEnabled(input?.enabled===true),
    '/api/license/activate': async input => ({ok:true,license:await license.activate(input?.code)}),
    '/api/license/redeem': async input => ({ok:true,license:await license.redeem(input?.code)}),
    '/api/license/remove': async () => ({ok:true,license:await license.remove()}),
    '/api/license/refresh': async () => ({ok:true,license:await license.refreshPolicy()}),
    '/api/update/action': async input => {
      if(!updater)throw new Error('当前运行方式不支持自动更新，请下载安装包');
      if(input.action==='check')return {ok:true,state:await updater.check()};
      if(input.action==='install')return {ok:true,state:await updater.install()};
      throw new Error('未知更新操作');
    },
    '/api/number-bomb/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>numberBomb.action(input?.action==='host_join'?{...input,anchor:liveAnchor()}:input)))}),
    '/api/draw-guess/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>drawGuess.action(input)))}),
    // 你画我猜自定义词库（B站、抖音共用一份）：增删改种类和词
    '/api/draw-guess/library': async input => ({ok:true,...await drawGuess.library.action(input)}),
    '/api/roulette/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>roulette.action(input?.action==='host_join'?{...input,anchor:liveAnchor()}:input)))}),
    '/api/song/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>song.action(input)))}),
    '/api/dice/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>dice.action(input?.action==='host_join'?{...input,anchor:liveAnchor()}:input)))}),
    '/api/fuweng/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>fuweng.action(input)))}),
    '/api/blackjack/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>blackjack.action(input)))}),
    '/api/danmaku/demo': input => {
      const DEMO_TYPES=['chat','gift','member','social','like'];
      const events=(Array.isArray(input?.events)?input.events:[]).slice(0,5).filter(event=>event&&typeof event==='object'&&DEMO_TYPES.includes(event.type));
      for(const event of events){
        const item={...event,id:`demo-${randomUUID()}`,time:Date.now(),demo:true,platform:services.platform};
        danmakuDemo.push(item);if(danmakuDemo.length>60)danmakuDemo.shift();
        deliver('danmaku-demo',item);
      }
      return {ok:true,count:events.length};
    },
    '/api/danmaku/clear': () => {danmakuDemo=[];danmakuClearedAt=Date.now();deliver('danmaku-history',[]);return {ok:true};},
    '/api/danmaku/action': async (input,scoped) => {if(input?.action==='float'&&!license.allows('danmaku_float'))throw Object.assign(new Error('「飘屏弹幕」需要授权，请到 配置 → 授权 里激活'),{code:'LICENSE'});const state=await enqueue(scoped(()=>danmaku.action(input)));schedulePrune();return {ok:true,state:{...state,enabled:features.isOn('danmaku'),float_locked:!license.allows('danmaku_float')}};},
    '/api/mower/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>mower.action(input)))}),
    '/api/battle/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>battle.action(input)))}),
    '/api/panels/generate': async (input,scoped) => ({ok:true,panel:await generatePanelOnce(input.game,{noodle,overtime,feeding,mower,battle},work=>enqueue(scoped(work)))}),
    '/api/overtime/action': async (input,scoped) => {const state=await enqueue(scoped(()=>overtime.action(input)));schedulePrune();return {ok:true,state};},
    '/api/noodle/motion': input => ({ok:true,accepted:noodle.motion(input)}),
    '/api/noodle/action': async (input,scoped) => ({ok:true,state:await enqueue(scoped(()=>noodle.action(input)))}),
    '/api/templates/import': async (input,scoped) => ({ok:true,...await enqueue(scoped(()=>noodle.installTemplate(input)))}),
    '/api/templates/delete': async (input,scoped) => ({ok:true,state:await enqueue(scoped(async()=>{
      const result=await noodle.deleteTemplate(input.id);
      for(const game of Object.values(games))if(game.noodle!==noodle){
        const other=game.noodle,remaining=other.presets.filter(p=>p.config.template_id!==input.id);
        if(remaining.length!==other.presets.length)await other.savePresets(remaining,remaining.some(p=>p.id===other.activePreset)?other.activePreset:remaining[0]?.id??null);
      }
      return result;
    }))}),
    '/api/hime/import': async input => ({ok:true,...await hime.run(input)}),
    '/api/obs/import': async input => ({ok:true,...await obs.run(input)}),
    '/api/gift-snapshot/config': async input => {await snapshotFor(input.room).configure(input.config);return {ok:true,state:snapshotState(input.room)};},
    '/api/gift-snapshot/test': async input => ({ok:true,record:await snapshotFor(input.room).test(),state:snapshotState(input.room)}),
    // 只能打开截图文件夹或记录里的截图，不接受任意路径。
    '/api/gift-snapshot/open': async input => {
      if(!snapshotTools?.openPath)throw new Error('打开文件夹需要用桌面版');
      const snap=snapshotFor(input.room),record=Number.isInteger(input.index)?snap.records[input.index]:null;
      if(Number.isInteger(input.index)&&!record?.file)throw new Error('这条记录没有截图文件');
      if(!record)await require('node:fs/promises').mkdir(snap.folder(),{recursive:true});
      await snapshotTools.openPath(record?record.file:snap.folder());return {ok:true};
    },
    '/api/gift-snapshot/folder': async input => {
      if(!snapshotTools?.chooseFolder)throw new Error('选择文件夹需要用桌面版');
      const snap=snapshotFor(input.room),folder=await snapshotTools.chooseFolder(snap.folder());if(!folder)return {ok:true,state:snapshotState(input.room)};
      await snap.configure({folder});return {ok:true,state:snapshotState(input.room)};
    },
    '/api/gift-wall/config': async input => {giftWallReady();await giftWall.configure(input?.settings);return {ok:true,state:giftWallState()};},
    // 试一下：kind = gift 假观众送礼（走完整流程）/ rise / pile / fireworks 单独放一种特效
    '/api/gift-wall/test': async input => {
      giftWallReady();
      if(!features.isOn('gift_wall'))throw new Error('请先打开礼物墙最上面的总开关');
      if(input?.kind==='gift')return {ok:true,record:giftWall.demo(input.gift||{})};
      if(!['rise','pile','fireworks'].includes(input?.kind))throw new Error('礼物墙试一下的类型无效');
      deliver('gift-wall-try',{kind:input.kind,gift:{...giftWall.demoGift(input.gift||{}),count:1}});return {ok:true};
    },
    '/api/gift-video/add': async input => {giftWallReady();await giftVideo.add(input?.gift,input?.platform||'bilibili');return {ok:true,state:giftVideoState()};},
    '/api/gift-video/remove': async input => {await giftVideo.remove(input?.gift,input?.platform||'bilibili');return {ok:true,state:giftVideoState()};},
    '/api/gift-video/config': async input => {giftWallReady();await giftVideo.configure({who:input?.who,cooldown:input?.cooldown,onGift:input?.onGift});return {ok:true,state:giftVideoState()};},
    // 一键下载 500 元以上：先问有几个、多大，再开始；下载在后台排队，控制台每秒问一次进度
    '/api/gift-video/bulk/plan': async input => {giftWallReady();return {ok:true,plan:await giftVideo.bulkPlan(input?.platform)};},
    '/api/gift-video/bulk/start': async input => {giftWallReady();return {ok:true,bulk:giftVideo.bulkStart(input?.platform)};},
    '/api/gift-video/bulk/cancel': () => ({ok:true,bulk:giftVideo.bulkCancel()}),
    '/api/gift-video/play': async input => {
      giftWallReady();
      if(!features.isOn('gift_wall'))throw new Error('请先打开礼物墙最上面的总开关');
      return {ok:true,gift:giftVideo.play(input?.text,input?.platform||services.platform).gift};
    },
    '/api/gift-video/stop': () => {broadcast('gift-video-stop',{});return {ok:true};},
    '/api/gift-wall/image': async input => ({...await giftWall.saveImage({id:String(input?.id||''),count:input?.count,png:input?.png})}),
    // 一键清屏：只清两个画面上的礼物，已存的图片和历史（长截图用）都还在
    '/api/gift-wall/clear': async () => {giftWall.clear();return {ok:true,state:giftWallState()};},
    '/api/gift-wall/long-image': async input => {giftWallReady();return giftWall.saveLongImage({from:input?.from,to:input?.to,part:input?.part,total:input?.total,png:input?.png});},
    // 只能打开礼物记录图片的文件夹或记录里的图片，不接受任意路径。
    '/api/gift-wall/open': async input => {
      if(!snapshotTools?.openPath)throw new Error('打开文件夹需要用桌面版');
      if(input?.long){const dir=giftWall.longFolder();await require('node:fs/promises').mkdir(dir,{recursive:true});await snapshotTools.openPath(input.file&&path.dirname(input.file)===dir?input.file:dir);return {ok:true};}
      const record=input?.id?giftWall.records.find(r=>r.id===input.id):null;
      if(input?.id&&!record?.file)throw new Error('这条记录还没有存图');
      if(!record)await require('node:fs/promises').mkdir(giftWall.folder(),{recursive:true});
      await snapshotTools.openPath(record?record.file:giftWall.folder());return {ok:true};
    },
    '/api/gift-wall/folder': async () => {
      if(!snapshotTools?.chooseFolder)throw new Error('选择文件夹需要用桌面版');
      const folder=await snapshotTools.chooseFolder(giftWall.folder());if(!folder)return {ok:true,state:giftWallState()};
      await giftWall.configure({folder});return {ok:true,state:giftWallState()};
    },
    '/api/obs/virtual-camera': async input => ({ok:true,...await obs.run(input,true)}),
    '/api/live/connect': async input => { liveMemory.stop(); await services.connectLive(input.room); await liveMemory.remember(true); return {ok:true}; },
    '/api/live/disconnect': async () => { services.disconnectLive(); await liveMemory.remember(false); return {ok:true}; },
    '/api/gifts/sync': async input => { const platform=services.platform,result=await services.syncGifts(input.room || ''); giftSyncedAt[platform]=Date.now(); return result; },
    '/api/config/import': async input => { await services.importConfig(input); return {ok:true}; },
    '/api/events/clear': () => { services.events = []; return {ok:true}; }
  };
  // GET handlers return a JSON body, or write the response themselves and return undefined.
  const getRoutes = {
    '/api/features': () => features.snapshot(),
    '/api/license': () => license.snapshot(),
    '/api/shop': () => ({items:SHOP,home:SHOP_HOME}),
    '/api/relay': () => relay.snapshot(),
    '/api/public-view': () => publicState(),
    '/api/update/state': () => updateState(),
    '/api/diagnostics/info': () => diagnostics?{...diagnostics.info(),canOpen:!!options.openLogs}:{enabled:false},
    '/api/startup': () => options.startup?options.startup.get():{desktop:false,autostart_available:false,autostart:false,background:false},
    '/api/diagnostics/export': async res => {
      if(!diagnostics){res.statusCode=503;return {error:'诊断日志未启用'};}
      await diagnostics.flush();
      res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Content-Disposition':'attachment; filename=xiaoluobo-diagnostics.log','Cache-Control':'no-store'});
      await pipeline(Readable.from(diagnostics.export()),res);
    },
    '/api/state': () => ({ state: services.state, events: services.events }),
    '/api/noodle/state': () => noodle.snapshot(),
    '/api/overtime/state': () => overtime.snapshot(),
    '/api/feeding/state': () => feeding.snapshot(),
    '/api/number-bomb/state': () => numberBomb.snapshot(),
    '/api/idle-kick/state': () => idleKick.snapshot(),
    '/api/draw-guess/state': () => drawGuess.snapshot(),
    '/api/draw-guess/library': () => ({...drawGuess.library.snapshot(),builtin:DRAW_TOPICS.map(t=>({id:t.id,name:t.name,words:t.entries}))}),
    '/api/draw-guess/secret': () => ({...drawGuess.secret(),...drawLinks()}),
    '/api/draw-guess/qr': async () => {const link=drawLinks().links[0];return {link:link||'',image:link?await QRCode.toDataURL(link,{width:360,margin:1,color:{dark:'#1f2a44',light:'#ffffff'}}):''};},
    '/api/roulette/state': () => roulette.snapshot(),
    '/api/dice/state': () => dice.snapshot(),
    '/api/fuweng/state': () => fuweng.snapshot(),
    '/api/fuweng/links': () => fuwengLinks(),
    '/api/fuweng/qr': async () => {const link=fuwengLinks().links[0];return {link:link||'',image:link?await QRCode.toDataURL(link,{width:360,margin:1,color:{dark:'#2a1f4a',light:'#ffffff'}}):''};},
    '/api/song/state': () => song.snapshot(),
    '/api/blackjack/state': () => blackjack.snapshot(),
    '/api/mower/state': () => mower.snapshot(),
    '/api/battle/state': () => battle.snapshot(),
    '/api/danmaku/state': () => danmakuState(),
    '/api/gift-wall/state': () => giftWallState(),
    '/api/gift-video/state': () => giftVideoState(),
    '/api/gift-video/bulk': () => giftVideo.bulkView(),
    '/api/gift-video/catalog': async (_res,url) => {giftWallReady();return {list:await giftVideo.catalogView(url.searchParams.get('refresh')==='1',url.searchParams.get('platform')||'bilibili')};},
    '/api/gift-wall/history': (_res,url) => {giftWallReady();return giftWall.history({from:url.searchParams.get('from'),to:url.searchParams.get('to'),demo:url.searchParams.get('demo')==='1'});},
    '/api/robot/state': (_res,url) => {const room=url.searchParams.get('room')||'main';return {...robotRooms.robotFor(room).snapshot(),room};},
    '/api/robot/blindbox/export': (res,url) => {
      const robot=robotRooms.robotFor(url.searchParams.get('room')||'main'),d=new Date(),day=`${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
      res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename=xiaoluobo-blindbox-${robot.platform}-${day}.csv`,'Cache-Control':'no-store'});
      res.end(robot.exportBlindCsv());
    },
    '/api/lottery/state': (_res,url) => lotteryFor(url.searchParams.get('game')||'wheel').snapshot(),
    '/api/lottery/export': (res,url) => {const target=lotteryFor(url.searchParams.get('game')||'wheel');return download(res,`xiaoluobo-${target.mode}-results.json`,target.state.history);},
    '/api/feeding/export': res => download(res,'xiaoluobo-feeding.json',feeding.state.config),
    '/api/overtime/export': res => download(res,'xiaoluobo-overtime.json',overtime.snapshot()),
    '/api/avatar': async (res,url) => {
      const face = safeFace(url.searchParams.get('url'));
      if (!face) { res.statusCode=400; return { error: '头像地址无效' }; }
      // 头像拿不到（断网、图片失效）是常事：页面会换成默认头像，这里不当成程序错误记日志。
      let image;
      try { image = await avatars.get(face); }
      catch (error) { res.statusCode = error.status || 400; res.setHeader('Cache-Control','no-store'); return { error: error.message }; }
      const {body,type} = image;
      res.writeHead(200,{'Content-Type':type,'Cache-Control':'public, max-age=600'});
      res.end(body);
    },
    '/api/fonts': async (_res,url) => ({ fonts: await fontLibrary.publicList({ refresh: url.searchParams.get('refresh') === '1' }) }),
    '/api/templates': () => templates.list(),
    '/api/obs/status': () => obs.status(),
    '/api/gift-snapshot/state': (_res,url) => snapshotState(url.searchParams.get('room')||'main'),
    '/api/hime/status': () => hime.status(),
    '/api/gifts': () => services.gifts,
    '/api/config/export': res => download(res,'xiaoluobo-config.json',{ app: 'xiaoluobo-console', version: 1, ...services.state.config }),
    '/api/gifts/export': res => download(res,`${services.platform}-gifts.json`,services.gifts.map(g => ({ ...g, imageFile: `images/${services.imageName(g)}` }))),
    '/api/events': (res,url,req) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      subscribe(res,url);
      req.on('close', () => clients.delete(res));
    }
  };
  // Pattern routes for files addressed by id; captures are passed after `res`.
  const getPatterns = [
    // 点歌台 CD 唱片上的歌曲封面（Windows 播放器给的那张图，按内容哈希命名）
    [/^\/api\/song\/cover\/([a-f0-9]{32})$/, (res,req,hash) => {
      const cover=nowPlaying?.cover(hash);
      if(!cover){res.statusCode=404;return {error:'没有这张封面'};}
      res.writeHead(200,{'Content-Type':cover.type,'Content-Length':cover.bytes.length,'Cache-Control':'public, max-age=86400, immutable','X-Content-Type-Options':'nosniff'});res.end(cover.bytes);
    }],
    // 字体文件：只给扫描到的字体（按编号找），浏览器缓存一天
    [/^\/api\/fonts\/file\/([a-f0-9]{16})$/, async (res,req,id) => {
      const font = await fontLibrary.file(id);
      if (!font) { res.statusCode = 404; return { error: '没有这个字体' }; }
      const body = await require('node:fs/promises').readFile(font.path);
      res.writeHead(200,{'Content-Type':font.type,'Content-Length':body.length,'Cache-Control':'public, max-age=86400'}); res.end(body);
    }],
    [/^\/api\/gift-video\/file\/([a-f0-9]{40})\.mp4$/, async (res,req,id) => {
      // 刚删掉的：回 404，播放画面那边就不再等它
      try { await serveFile(req,res,giftVideo.videoFile(id),'video/mp4','public, max-age=86400'); } catch(error) { if(error.code!=='ENOENT')throw error; res.statusCode=404; return {error:'这个特效已经删掉了'}; }
    }],
    [/^\/api\/overtime\/media\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|mp4|webm))$/, (res,req,name) => serveMedia(req,res,games[services.platform].dir,name)],
    [/^\/api\/feeding\/assets\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|bmp|wav|mp3|ogg|m4a))$/, (res,req,name) => serveAsset(res,games[services.platform].dir,name)],
    [/^\/api\/feeding\/thumb\/([a-f0-9]{64}\.png)$/, async(res,req,name)=>{
      const dir=path.join(games[services.platform].dir,'feeding-assets'),body=await images.get(path.join(dir,name),128,path.join(dir,'.render'));
      res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public, max-age=86400'});res.end(body);
    }],
    [/^\/api\/templates\/(t-[a-f0-9]{32})\/(assets|render|thumb)\/([a-z_]+)\.png$/, async (res,req,id,kind,name) => {
      const body=kind==='assets'?await templates.asset(id,name):await images.get(templates.assetFile(id,name),kind==='thumb'?128:imageEdge(name),path.join(templates.dir,id,'.render'));
      res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public, max-age=86400'});res.end(body);
    }],
    [/^\/api\/templates\/(saozi|t-[a-f0-9]{32})\/export$/, async (res,req,id) => download(res,`xiaoluobo-${id}.luobo`,await templates.export(id))],
    [/^\/api\/gifts\/(\d+)\/image$/, async (res,req,id,url) => {
      const body = await services.giftImage(id,url.searchParams.get('platform')||services.platform);
      const type=imageType(body)||'image/png';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...(url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename=${services.platform}-gift-${id}.${type.split('/')[1]}` } : {}) });
      res.end(body);
    }]
  ];

  // viewer=true 是公网只读端口来的请求：只认访问码、只给 GET，不走本机的 Host/Origin 校验。
  const handle = async (req, res, viewer) => {
    const requestStarted=performance.now();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https://*.hdslb.com https://hdslb.com https://*.biliimg.com https://biliimg.com https://*.douyinpic.com https://*.byteimg.com; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    const json = (data, status = res.statusCode) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    // Host and Origin must both be this console, which blocks DNS rebinding and cross-site requests.
    if (viewer) {
      const asked = new URL(req.url, 'http://viewer');
      // 你画我猜的观众页面：不用公网只读的访问码（页面本身不含数据，进游戏靠链接里的游戏访问码）。
      if (req.method === 'GET' && (DRAW_PLAYER_FILES.includes(asked.pathname) || fuwengPlayerFile(asked.pathname))) { try { if (await servePublic(res, path.join(__dirname, 'public'), asked.pathname, images, path.join(services.dataDir,'render-cache'))) return; } catch {} return json({ error: '页面不存在' }, 404); }
      const auth = publicView.authorize(req, asked);
      if (!auth) return json({ error: '需要访问码：请用控制台「配置 → 公网只读访问」里复制的完整地址打开' }, 401);
      // 第一次带 ?key= 打开：存进 Cookie 后跳回不带访问码的地址，页面里的脚本、图片和推送都靠 Cookie 通过。
      if (auth === 'query') { asked.searchParams.delete('key'); res.writeHead(302, { 'Set-Cookie': publicView.cookie(), Location: asked.pathname + asked.search, 'Cache-Control': 'no-store' }); return res.end(); }
      if (req.method !== 'GET') return json({ error: '公网只读访问，不能修改' }, 403);
      if (publicView.blocked(asked.pathname)) return json({ error: '公网只读访问不提供此内容' }, 403);
    } else if (`http://${req.headers.host}` !== origin || (req.headers.origin && req.headers.origin !== origin)) return json({ error: '仅允许本机控制台访问' }, 403);
    try {
      const url = new URL(req.url, origin);
      res.once('finish',()=>{const elapsedMs=Math.round(performance.now()-requestStarted);if(elapsedMs>=1500)diagnostics?.log('warn','http.slow',{method:req.method,path:url.pathname,status:res.statusCode,elapsedMs,pendingGifts});});
      if (req.method === 'POST') {
        if(url.pathname!=='/api/platform'&&req.headers['x-luobo-platform']&&req.headers['x-luobo-platform']!==services.platform)return json({error:'平台已切换，请刷新页面后重试'},409);
        const contentType=req.headers['content-type']?.split(';')[0];
        if(url.pathname==='/api/feeding/assets'){
          if(contentType!=='application/octet-stream')return json({error:'素材上传格式无效'},415);
          return json(await uploadAsset(req,games[services.platform].dir));
        }
        if (url.pathname === '/api/overtime/media') {
          if (contentType !== 'application/octet-stream') return json({error:'素材上传格式无效'},415);
          return json(await uploadMedia(req,games[services.platform].dir,url.searchParams.get('name') || ''));
        }
        if (contentType !== 'application/json') return json({ error: '请求格式无效' }, 415);
        const handler=Object.hasOwn(postRoutes,url.pathname)?postRoutes[url.pathname]:null;
        if (!handler) return json({ error: '接口不存在' }, 404);
        const chunks=[],limit=BODY_LIMITS[url.pathname]||100000;let bytes=0;
        for await (const chunk of req) { bytes+=chunk.length;if(bytes>limit)return json({error:'文件过大'},413);chunks.push(chunk); }
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if(url.pathname!=='/api/diagnostics/client')diagnostics?.context({lastRequest:{path:url.pathname,action:typeof input.action==='string'?input.action.slice(0,80):undefined,time:new Date().toISOString()}});
        const requestPlatform=services.platform;
        const scoped=work=>async()=>{if(requestPlatform!==services.platform)throw new Error('平台已切换，请刷新页面后重试');return work();};
        return json(await handler(input,scoped));
      }
      if (req.method !== 'GET') return json({ error: '请求方式无效' }, 405);
      if (Object.hasOwn(getRoutes, url.pathname)) {
        const body = await getRoutes[url.pathname](res,url,req);
        if (body !== undefined) json(body);
        return;
      }
      for (const [pattern, handler] of getPatterns) {
        const match = url.pathname.match(pattern);
        if (!match) continue;
        const body = await handler(res,req,...match.slice(1),url);
        if (body !== undefined) json(body);
        return;
      }
      // 骰子大冒险的画面是单独的网页，地址和另外三个抽奖玩法保持一样的写法（/lottery/?game=grid）
      const page=url.pathname==='/lottery/'&&url.searchParams.get('game')==='grid'?'/lottery/grid/':url.pathname;
      if (!await servePublic(res, path.join(__dirname, 'public'), page,images,path.join(services.dataDir,'render-cache'))) return json({ error: '页面不存在' }, 404);
    } catch (error) {
      // 带 4xx 状态的是预期内的拒绝（比如“上一个还在生成，请稍等”）：只记一条提醒，不当成程序出错、不带堆栈。
      if (error.status >= 400 && error.status < 500) diagnostics?.log('warn','http.rejected',{method:req.method,path:req.url?.split('?')[0],status:error.status,message:error.message});
      else diagnostics?.log('error','http.error',{method:req.method,path:req.url?.split('?')[0],error});if (!res.headersSent) json({ error: error.message }, error.status || 400); else res.end(); }
  };
  const server = http.createServer((req, res) => handle(req, res, false));
  // 萝卜割草：同一时刻只让一个画面（主画面）算战斗，它的每帧经这里转给其他割草画面，所以操作窗口、
  // OBS 里复制的地址和控制台预览永远是同一局。主画面优先选操作窗口（最后打开的那个），没有就选最早的
  // 非预览画面（一般是 OBS），再没有才用控制台预览。主画面断开或 1.5 秒没发帧，马上换一个接手。
  // 记住最新一帧：新打开的画面（尤其是要接手的操作窗口）先拿到它，才能从这一局接着算。
  let mowerLeader=null,mowerLeaderAt=0,mowerFrameAt=0,mowerLastFrame=null,mowerLastPlatform='';
  const mowerClients=()=>[...clients].filter(client=>client.channel==='mower'&&!client.destroyed);
  const setMowerLeader=next=>{
    const changed=next!==mowerLeader;
    mowerLeader=next;mowerLeaderAt=Date.now();
    if(changed)for(const client of mowerClients())send(client,'mower-role',{leader:client===next});
  };
  const pickMowerLeader=()=>{
    const now=Date.now(),all=mowerClients().filter(client=>!client.readonly),fresh=all.filter(client=>!(client.mowerStaleAt&&now-client.mowerStaleAt<5000)),pool=fresh.length?fresh:all;
    setMowerLeader(pool.filter(client=>client.mowerPlay).at(-1)||pool.find(client=>!client.mowerPreview)||pool[0]||null);
  };
  const leaveMower=client=>{if(client===mowerLeader){mowerLeader=null;pickMowerLeader();}};
  const mowerWatchdog=setInterval(()=>{
    if(!mowerLeader)return;
    if(mowerLeader.destroyed||!clients.has(mowerLeader)){leaveMower(mowerLeader);return;}
    if(Date.now()-Math.max(mowerLeaderAt,mowerFrameAt)<1500)return;
    // 主画面卡住了（比如所在窗口被最小化、网页暂停），换别的画面接手。
    const stalled=mowerLeader;stalled.mowerStaleAt=Date.now();mowerLeader=null;pickMowerLeader();
    if(mowerLeader!==stalled)send(stalled,'mower-role',{leader:false});
  },500);
  mowerWatchdog.unref?.();
  const relayMower=(client,raw)=>{
    if(client.channel!=='mower'||client!==mowerLeader)return;
    let message;try{message=JSON.parse(raw);}catch{return;}
    if(message?.type!=='mower-frame'||message.platform!==services.platform||!message.frame||typeof message.frame!=='object')return;
    mowerFrameAt=Date.now();client.mowerStaleAt=0;
    const frame=mowerLastFrame=frameOf('mower-frame',message.frame);mowerLastPlatform=message.platform;
    for(const other of clients)if(other!==client&&other.channel==='mower')write(other,frame);
  };
  // 泽小酱闯关：和萝卜割草一样只让一个主画面算战斗，它的每帧转给其他闯关画面，
  // 所以独立窗口、OBS 里复制的地址和控制台预览永远是同一局。主画面优先选最早打开的非预览画面。
  let battleLeader=null,battleLeaderAt=0,battleFrameAt=0,battleLastFrame=null,battleLastPlatform='';
  const battleClients=()=>[...clients].filter(client=>client.channel==='battle'&&!client.destroyed);
  const setBattleLeader=next=>{
    const changed=next!==battleLeader;
    battleLeader=next;battleLeaderAt=Date.now();
    if(changed)for(const client of battleClients())send(client,'battle-role',{leader:client===next});
  };
  const pickBattleLeader=()=>{
    const now=Date.now(),all=battleClients().filter(client=>!client.readonly),fresh=all.filter(client=>!(client.battleStaleAt&&now-client.battleStaleAt<5000)),pool=fresh.length?fresh:all;
    setBattleLeader(pool.find(client=>!client.battlePreview)||pool[0]||null);
  };
  const leaveBattle=client=>{if(client===battleLeader){battleLeader=null;pickBattleLeader();}};
  const battleWatchdog=setInterval(()=>{
    if(!battleLeader)return;
    if(battleLeader.destroyed||!clients.has(battleLeader)){leaveBattle(battleLeader);return;}
    if(Date.now()-Math.max(battleLeaderAt,battleFrameAt)<1500)return;
    const stalled=battleLeader;stalled.battleStaleAt=Date.now();battleLeader=null;pickBattleLeader();
    if(battleLeader!==stalled)send(stalled,'battle-role',{leader:false});
  },500);
  battleWatchdog.unref?.();
  const relayBattle=(client,raw)=>{
    if(client.channel!=='battle'||client!==battleLeader)return;
    let message;try{message=JSON.parse(raw);}catch{return;}
    if(message?.type!=='battle-frame'||message.platform!==services.platform||!message.frame||typeof message.frame!=='object')return;
    battleFrameAt=Date.now();client.battleStaleAt=0;
    const frame=battleLastFrame=frameOf('battle-frame',message.frame);battleLastPlatform=message.platform;
    for(const other of clients)if(other!==client&&other.channel==='battle')write(other,frame);
  };
  const sockets=new WebSocketServer({noServer:true,maxPayload:512*1024});
  const upgrade=readonly=>(req,socket,head)=>{
    // 你画我猜的观众链接：两个端口都接，靠游戏访问码进；本机端口还要核对 Host，挡住 DNS 重绑定。
    if(req.url?.split('?')[0]==='/draw/socket'){
      if(!readonly&&`http://${req.headers.host}`!==origin){socket.destroy();return;}
      drawHub.handleUpgrade(req,socket,head,new URL(req.url,'http://player'));return;
    }
    if(req.url?.split('?')[0]==='/fuweng/socket'){
      if(!readonly&&`http://${req.headers.host}`!==origin){socket.destroy();return;}
      fuwengHub.handleUpgrade(req,socket,head,new URL(req.url,'http://player'),{readonly});return;
    }
    if(req.url?.split('?')[0]!=='/api/events/socket'){socket.destroy();return;}
    if(readonly){
      // 公网只读：要有访问码（Cookie），来源页面必须是同一个地址，防止别的网站借用浏览器里的 Cookie。
      let sameSite=!req.headers.origin;try{sameSite||=new URL(req.headers.origin).host===req.headers.host;}catch{}
      if(!sameSite||!publicView.authorize(req,new URL(req.url,'http://viewer'))){socket.destroy();return;}
    }else if(`http://${req.headers.host}`!==origin||req.headers.origin!==origin){socket.destroy();return;}
    sockets.handleUpgrade(req,socket,head,ws=>{
      const client={readonly,get destroyed(){return ws.readyState!==1;},get writableLength(){return ws.bufferedAmount;},write(frame){if(ws.readyState===1)ws.send(frame);},destroy(){ws.terminate();},end(){ws.terminate();}};
      ws.on('message',raw=>{if(readonly)return;const text=String(raw);relayMower(client,text);relayBattle(client,text);});
      ws.on('close',()=>{clients.delete(client);leaveMower(client);leaveBattle(client);});ws.on('error',()=>{clients.delete(client);leaveMower(client);leaveBattle(client);ws.terminate();});subscribe(client,new URL(req.url,origin));
    });
  };
  server.on('upgrade',upgrade(false));
  // 公网只读端口按设置开关；端口被占用等错误记下来显示在控制台里，不影响本机控制台。
  let publicServer=null,publicError='';
  const stopPublic=async()=>{const current=publicServer;publicServer=null;if(!current)return;
    // 升级成 WebSocket 的连接不归 closeAllConnections 管，得自己断开，否则 close 会一直等。
    for(const client of clients)if(client.readonly){clients.delete(client);client.destroy();}
    const stopped=new Promise(resolve=>current.close(resolve));current.closeAllConnections();await stopped;};
  const applyPublic=async()=>{
    await stopPublic();publicError='';
    if(!publicView.settings.enabled||closed)return;
    const next=http.createServer((req,res)=>handle(req,res,true));next.on('upgrade',upgrade(true));
    try{await new Promise((resolve,reject)=>{next.once('error',reject);next.listen(publicView.settings.port,'0.0.0.0',()=>{next.removeListener('error',reject);resolve();});});publicServer=next;diagnostics?.log('info','public_view.listening',{port:publicView.settings.port});}
    catch(error){publicError=error.code==='EADDRINUSE'?`端口 ${publicView.settings.port} 已被占用，请换一个端口`:error.message;diagnostics?.log('warn','public_view.bind_failed',{port:publicView.settings.port,error});}
  };
  const publicState=()=>publicView.snapshot(!!publicServer,publicError);
  // 观众链接：开了一键外网扫码就用中转的地址；不然公网端口开着时给外网/局域网地址（外面的观众只能走这个端口），本机地址只给主播自己试。
  const scanLinks=suffix=>{const remote=relay.link(suffix);return {links:[...(remote?[remote]:[]),...(publicServer?publicView.origins().map(base=>base+suffix):[])],relay:!!remote,external:!!publicView.settings.external,external_address:publicView.settings.external,port:publicView.settings.port,public_enabled:publicView.settings.enabled,public_running:!!publicServer,local:origin+suffix};};
  const fuwengLinks=()=>{const suffix=`/fuweng/play/?k=${encodeURIComponent(fuweng.key)}`;return {...scanLinks(suffix),host:`${origin}/fuweng/play/#host=${encodeURIComponent(fuweng.hostToken)}`};};
  const drawLinks=()=>{const key=drawGuess.state.key,suffix=`/draw/?k=${encodeURIComponent(key)}`;return scanLinks(suffix);};
  try{
    await new Promise((resolve,reject)=>{const failed=error=>reject(error);server.once('error',failed);server.listen(options.port??0,'127.0.0.1',()=>{server.removeListener('error',failed);resolve();});});
  }catch(error){
    clearInterval(mowerWatchdog);clearInterval(battleWatchdog);diagnostics?.log('error','server.bind_failed',{host:'127.0.0.1',port:options.port??0,error});services.close();
    if(error.code==='EADDRINUSE')error.message=`本地端口 ${options.port} 已被其他程序占用，请退出重复启动的控制台或调整占用该端口的软件。`;
    throw error;
  }
  origin = `http://127.0.0.1:${server.address().port}`;
  obs = new ObsIntegration(origin, options.obsOptions);
  hime = new HimeIntegration(origin, options.himeOptions);
  diagnostics?.log('info','server.listening',{origin});
  if(options.licenseOnline)license.start();
  liveMemory.resume();
  await applyPublic();relay.start();
  // 礼物库自动刷新：打开时刷一次（B站按上次连的直播间查；列表 1～2 MB 网慢会超时，失败隔一会儿再试 2 次）；一直开着不关，就每 6 小时在后台再刷一次
  // （正在直播先不刷，下播后补上；电脑睡过头错过了也会补）；连上直播间时也刷一次（1 小时内刷过就跳过）。
  if(options.autoSyncGifts){
    const retryMs=options.autoSyncRetryMs??60000,everyMs=options.autoSyncEveryMs??6*3600e3,connectGapMs=options.autoSyncConnectGapMs??3600e3;
    const onLive=()=>['connected','connecting','reconnecting'].includes(services.state.live.status);
    const stale=gap=>Date.now()-(giftSyncedAt[services.platform]||0)>=gap;
    let syncing=false,liveStatus=services.state.live.status;
    const attempt=(why,left)=>{
      if(closed||syncing)return;
      syncing=true;
      const platform=services.platform;
      let room='';
      try{if(platform==='bilibili'){const r=String(services.state.live.roomId||services.state.config.room||'');if(r){roomId(r);room=r;}}}catch{}
      services.syncGifts(room).then(result=>{
        syncing=false;giftSyncedAt[platform]=Date.now();
        const added=result?.added||[];
        diagnostics?.log('info','gifts.auto_sync',{platform,why,count:result?.count,added:added.length});
        if(added.length)services.addEvent('gift-library','',`礼物库自动更新：新增 ${added.length} 种礼物（${added.slice(0,8).join('、')}${added.length>8?'等':''}）`);
      }).catch(error=>{
        syncing=false;
        diagnostics?.log('warn','gifts.auto_sync_failed',{platform,why,left,error});
        if(left>0&&!closed){autoSyncTimer=setTimeout(()=>attempt(why,left-1),retryMs);autoSyncTimer.unref?.();}
        else if(why==='open'){services.state.gifts.error='打开时自动刷新礼物库没成功（网络慢），可以点刷新再试';services.publish();}
      });
    };
    attempt('open',2);
    giftSyncTicker=setInterval(()=>{if(!onLive()&&stale(everyMs))attempt('timer',0);},options.autoSyncCheckMs??10*60e3);
    giftSyncTicker.unref?.();
    services.on('state',state=>{
      const now=state.live?.status;
      if(now==='connected'&&liveStatus!=='connected'&&stale(connectGapMs))attempt('connect',0);
      liveStatus=now;
    });
  }
  diagnostics?.sample(()=>({platform:services.platform,liveStatus:services.state.live.status,douyin:services.platform==='douyin'?services.douyinStats:undefined,pendingGifts,clients:clients.size,customers:noodle.queue.length,objects:noodle.objects.length,people:overtime.state.people.length,mediaBatches:overtime.mediaQueue.length}));
  const keepAlive = setInterval(() => { for (const client of clients) write(client,': heartbeat\n\n'); }, 15000);
  let lotteryPending=false;
  const lotteryTimer=setInterval(()=>{
    if(lotteryPending||!lottery.grid.due()&&!Object.values(lottery).some(target=>['running','tearing'].includes(target.state.round?.status)))return;
    lotteryPending=true;
    const targets=Object.values(lottery);
    enqueue(async()=>{for(const target of targets)await target.tick();}).catch(error=>services.addEvent('system','',`抽奖：${error.message}`)).finally(()=>{lotteryPending=false;});
  },250);
  let drawPending=false;
  const drawTimer=setInterval(()=>{
    if(drawPending)return;drawPending=true;
    drawGuess.tick().catch(error=>services.addEvent('system','',`你画我猜：${error.message}`)).finally(()=>{drawPending=false;});
  },250);
  let physicsPending=false;
  // Physics only waits on feeding's own queue, so slow gift batches no longer freeze falling food.
  const physicsTimer=setInterval(()=>{
    if(physicsPending||!feeding.awake&&!feeding.consumerTrail.length)return;
    physicsPending=true;
    feeding.tick().catch(error=>services.addEvent('system','',`吃吃吃：${error.message}`)).finally(()=>{physicsPending=false;});
  },1000/30);
  const cleanupTimer = setInterval(() => { avatars.prune(); noodle.cleanup(); }, 30000);
  // 挂机踢人：每 15 秒看一次报名的观众多久没互动；只在连着直播间、游戏没暂停时计时。
  let idlePending=false;
  const idleTimer=setInterval(()=>{
    if(idlePending)return;idlePending=true;
    const live=services.state.live?.status==='connected';
    const targets={number_bomb:numberBomb,draw_guess:drawGuess,roulette,dice,blackjack};
    const games={};
    for(const [id,game] of Object.entries(targets)){
      const s=game.state,players=[...(s.players||[]),...(id==='number_bomb'?s.waiting||[]:[])].filter(p=>!idleExempt(p,s.host_id));
      games[id]={players,running:live&&features.isOn(id)&&s.phase!=='paused'};
    }
    // 你画我猜：手机画板开着的玩家算在线
    for(const p of drawGuess.state.players||[])if((drawGuess.presence.get(p.seat)||0)>0)idleKick.keepAlive('draw_guess',p.id);
    idleKick.tick({games,presence:()=>services.onlineViewers(),kick:(id,player)=>enqueue(()=>targets[id].action({action:'kick',id:player,idle:true}))})
      .then(list=>{for(const item of list)diagnostics?.log('info','idle_kick.kicked',{game:item.game,reason:item.reason});})
      .catch(error=>diagnostics?.log('warn','idle_kick.failed',{error}))
      .finally(()=>{idlePending=false;});
  },options.idleKickMs??15000);
  let releasePending = false;
  const sealTimer = setInterval(() => {
    if (releasePending || !Object.values(noodle.shopStatuses).some(s => s.sealed && s.sealed_until <= Date.now())) return;
    releasePending = true;
    enqueue(() => noodle.releaseExpired()).catch(error => services.emit('event', { type: 'system', text: error.message, time: Date.now() })).finally(() => { releasePending = false; });
  }, 1000);
  const overtimeTimer = setInterval(() => {
    overtime.stopInactiveMedia();
    const state = overtime.snapshot();
    broadcast('overtime-clock', { remaining:state.remaining, mode:state.mode, now:state.now });
  }, 1000);
  let checkpointPending = false;
  const checkpointTimer = setInterval(() => {
    if (checkpointPending || overtime.state.mode !== 'running') return;
    checkpointPending = true;
    enqueue(() => overtime.checkpoint()).catch(error => services.addEvent('system', '', `加班机保存失败：${error.message}`)).finally(() => { checkpointPending = false; });
  }, 15000);
  const close = async () => {
    closed=true;clearTimeout(autoSyncTimer);clearInterval(giftSyncTicker);syncListening();
    for (const timer of [idleTimer, mowerWatchdog, battleWatchdog, lotteryTimer, drawTimer, physicsTimer, keepAlive, sealTimer, cleanupTimer, overtimeTimer, checkpointTimer]) clearInterval(timer);
    relay.close();await stopPublic();drawHub.close();fuwengHub.close();await license.close().catch(()=>{});
    clearTimeout(pruneTimer); entrance.stop(); giftVideo.bulkCancel(); await giftVideo.bulkTask?.catch(()=>{}); liveMemory.close(); services.close(); await snapshotSync; for(const record of snapshotRooms.values())await record.close(); await robot.close(); await robotRooms.close(); await actions; await pruning;
    for(const game of Object.values(games)){game.overtime.close();await game.overtime.checkpoint();await game.feeding.close();await game.numberBomb.close();await game.drawGuess.close();await game.roulette.close();await game.dice.close();await game.fuweng.close();await game.song.close();await game.blackjack.close();await game.mower.close();await game.battle.close();for(const target of Object.values(game.lottery))await target.close();}
    await services.flush();
    mediaListeners.clear();clearTimeout(broadcastTimer);clearTimeout(peopleTimer); pendingStates.clear(); pendingMessages.length = 0; avatars.clear();
    for (const client of clients) client.end();
    const stopped = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await stopped;
    await images.close();
  };
  return { url: origin, services, get noodle(){return noodle;},get overtime(){return overtime;},get feeding(){return feeding;},get lottery(){return lottery;},get numberBomb(){return numberBomb;},get idleKick(){return idleKick;},get drawGuess(){return drawGuess;},drawHub,get roulette(){return roulette;},get dice(){return dice;},get fuweng(){return fuweng;},get song(){return song;},get blackjack(){return blackjack;},get mower(){return mower;},get battle(){return battle;},robot,robotRooms,license,entrance,externalPages:new Set([...Object.values(AI_PROVIDERS).map(p=>p.keyUrl),...SHOP.map(item=>item.url),SHOP_HOME].filter(url=>url.startsWith('https://'))),onOvertimeMedia(listener){mediaListeners.add(listener);}, close };
}

if (require.main === module) {
  const diagnostics=require('./lib/diagnostics.cjs').createDiagnostics(path.join(__dirname,'.local-data'));
  startServer({port:3180,diagnostics,autoSyncGifts:true,licenseOnline:true}).then(runtime=>{
    console.log(`小萝卜游戏控制台 ${runtime.url}`);
    let stopping=false;
    const stop=async()=>{if(stopping)return;stopping=true;await runtime.close();await diagnostics.close();process.exit(0);};
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
  }).catch(async error=>{diagnostics.log('error','startup.failed',{error});console.error(error.message);await diagnostics.close();process.exitCode=1;});
}
module.exports = { startServer };
