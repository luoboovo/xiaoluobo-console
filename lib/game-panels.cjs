const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const F=require('../public/feeding/shared.js');
const {ruleText}=require('../public/overtime/shared.js');
function mergeEntries(entries){const merged=new Map();for(const entry of entries){if(!entry?.gift_name)continue;const key=entry.gift_id?'id:'+entry.gift_id:'name:'+entry.gift_name;const previous=merged.get(key);if(previous){if(!previous.text.split('；').includes(entry.text))previous.text+='；'+entry.text;}else merged.set(key,{...entry,gift_id:entry.gift_id||0});}return [...merged.values()];}
function panelFor(game,{noodle,overtime,feeding,mower,battle}){
  let name,entries;
  if(game==='overtime'){name='加班机礼物面板';entries=overtime.state.config.gift_rules.map(rule=>({...rule,text:ruleText(rule)}));}
  else if(game==='feeding'){name='吃吃吃礼物面板';const c=feeding.state.config;entries=[...c.gift_food_rules.map(r=>({...r,text:F.ruleText(r)})),...c.gift_range_rules.map(r=>({...r,text:F.ruleText({...r,operation:'range'})}))];}
  else if(game==='mower'){name='萝卜割草礼物面板';const c=mower.state.config,label={boss:()=>'召唤你的头像BOSS来决斗',monster:r=>`召唤Lv.${r.value}怪物`,swarm:r=>`刷${r.value}只小草`,heal:r=>`${c.hero_name}回血${r.value}`,hurt:r=>`${c.hero_name}扣血${r.value}`,disarm:r=>`${c.hero_name}缴械${r.value}秒`,blade:r=>`${c.hero_name}加${r.value}把刀`,weapon:()=>'空投一把好武器',nuke:()=>'清屏大招'};entries=c.gift_rules.map(r=>({...r,text:label[r.effect](r)}));}
  else if(game==='battle'){name='泽小酱闯关礼物面板';const {effectLabels,SIDE}=require('./battle.cjs'),labels=effectLabels(battle.state.config.names);entries=battle.state.config.gift_rules.map(r=>({...r,text:(SIDE[r.effect]==='R'?'帮鱼僵军 · ':'帮泽小酱 · ')+labels[r.effect].replace(/^鱼僵军：/,'')+(r.value>1?` ×${r.value}`:'')}));}
  else if(game==='noodle'){
    if(!noodle.activePreset)throw new Error('请先创建或选择店铺');
    const c=noodle.config,workflow=noodle.template().workflow;name=(noodle.presets.find(p=>p.id===noodle.activePreset)?.name||'店铺')+'礼物面板';
    entries=[{gift_id:c.gift_id,gift_name:c.gift_name,text:`${workflow==='burger'?'汉堡':workflow==='jasmine-latte'?'咖啡':workflow==='stir-fry'?'炒菜':'面条'}点单 · ${c.people_per_gift}位顾客`},...(workflow==='jasmine-latte'?[]:[{...c.water_gift,text:`圣水/饮料点单 · ${c.people_per_gift}位顾客`}]),{...c.throw_gifts.leaf,text:'投掷菜叶'},{...c.throw_gifts.egg,text:'投掷鸡蛋'},{...c.throw_gifts.cockroach,text:'投掷蟑螂'},{...c.tip_gift,text:'打赏 · 抛出1枚金币（100元）'},{...c.raid_gift,text:`查封店铺 ${c.raid_seconds}秒`},{...c.restock_gift,text:'补货 · 恢复五星并重新营业'},{...c.review_gift,text:'差评 · 降低评分'},{...c.praise_gift,text:'好评 · 提高评分'},{...c.thief_gift,text:`偷钱匣 ${c.thief_min}～${c.thief_max}元`},{...c.help_gift,text:'帮忙制作并出餐'},{...c.clearqueue_gift,text:'清空排队'}];
  }else throw new Error('请选择有效游戏');
  entries=mergeEntries(entries).map(({gift_id,gift_name,text})=>({gift_id,gift_name,text}));
  if(!entries.length)throw new Error('请先保存至少一条礼物配置');
  return {id:randomUUID(),name:name.slice(0,40),columns:1,template:'custom',entries};
}
async function generatePanel(game,games){const panel=panelFor(game,games);await games.overtime.action({action:'panels',panels:[...games.overtime.state.config.gift_panels,panel]});return panel;}
// 生成礼物面板同一时间只做一个：连点、控制台和操作窗口同时点，第二个直接提示稍等，不会叠着改面板配置。
// 每次都记开始、结束、耗时和失败原因（带堆栈），直播中出问题能从日志里看出卡在哪一步。
function createPanelGenerator({diagnostics}={}){
  let running='';
  return async function generate(game,games,run=work=>work()){
    const name=typeof game==='string'?game.slice(0,40):'';
    if(running)throw Object.assign(new Error('上一个礼物面板还在生成，请稍等'),{status:409});
    running=name||'unknown';
    const started=performance.now(),before=games.overtime?.state?.config?.gift_panels?.length??0;
    diagnostics?.log('info','panels.generate_start',{game:name,panels:before});
    try{
      const panel=await run(()=>generatePanel(game,games));
      diagnostics?.log('info','panels.generate_done',{game:name,elapsedMs:Math.round(performance.now()-started),entries:panel.entries.length,panels:games.overtime?.state?.config?.gift_panels?.length??0});
      return panel;
    }catch(error){
      diagnostics?.log('warn','panels.generate_failed',{game:name,elapsedMs:Math.round(performance.now()-started),error});
      throw error;
    }finally{running='';}
  };
}
module.exports={panelFor,generatePanel,createPanelGenerator,mergeEntries};
