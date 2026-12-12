const {EventEmitter}=require('node:events');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {readJson,atomicJson}=require('./storage.cjs');
const {LEVELS,LEVEL_NAMES}=require('./draw-guess-words.cjs');

// 你画我猜的自定义词库：主播自己建「种类」（比如 动物、食物、成语），每个种类下面写词，每个词标难度。
// 存在用户数据目录的 draw-guess-words.json（B站和抖音共用一份；装新版本不会动这个目录，升级不丢）。
// 词库里的词不放进公开状态（观众链接能看到公开状态，放了等于提前看答案），只给控制台。
const MAX_CATEGORIES=60,MAX_WORDS=500,MAX_TOTAL=5000,MAX_NAME=10,MAX_WORD=12;
const ID=/^u_[a-z0-9]{4,16}$/;
// 猜词比对用的写法：去掉空格、标点、表情，英文不分大小写（「苹果」「苹 果！」算同一个词）
const keyOf=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
// 批量粘贴时难度可以这么写：「苹果 简单」「苹果,难」「苹果|3」「苹果（困难）」
const LEVEL_WORDS={easy:['简单','易','容易','easy','1'],normal:['普通','中','一般','中等','normal','2'],hard:['困难','难','hard','3']};
const LEVEL_OF=new Map(Object.entries(LEVEL_WORDS).flatMap(([level,names])=>names.map(name=>[name,level])));

function checkWord(input){
  if(typeof input!=='string')throw new Error('词无效');
  const word=input.trim();
  if(!word)throw new Error('词不能是空的');
  if([...word].length>MAX_WORD)throw new Error(`「${[...word].slice(0,MAX_WORD).join('')}…」太长，每个词最多 ${MAX_WORD} 个字`);
  if(!keyOf(word))throw new Error(`「${word}」里没有字（只有符号的词猜不了）`);
  return word;
}
function checkLevel(level){if(!LEVELS.includes(level))throw new Error('难度只能是 简单 / 普通 / 困难');return level;}
function checkName(input){
  if(typeof input!=='string'||!input.trim())throw new Error('种类名字不能是空的');
  const name=input.trim();
  if([...name].length>MAX_NAME)throw new Error(`种类名字最多 ${MAX_NAME} 个字`);
  return name;
}
// 一行一个词，后面可以跟难度；没写难度用 fallback。返回 {items:[{word,level}], bad:[行]}
function parseLines(text,fallback='normal'){
  checkLevel(fallback);
  const items=[],bad=[];
  for(const raw of String(text??'').split(/\r?\n/)){
    let line=raw.trim();if(!line)continue;
    let level=fallback;
    const tagged=line.match(/^(.*?)[\s,，、|｜/\t:：]+([^\s,，、|｜/\t:：]+)$/)||line.match(/^(.*?)[（(\[【]([^）)\]】]+)[）)\]】]$/);
    if(tagged&&LEVEL_OF.has(tagged[2].trim().toLowerCase())){line=tagged[1].trim();level=LEVEL_OF.get(tagged[2].trim().toLowerCase());}
    try{items.push({word:checkWord(line),level});}catch(error){bad.push({line:raw.trim(),reason:error.message});}
  }
  return {items,bad};
}

class WordLibrary extends EventEmitter{
  constructor(file,{token=()=>randomBytes(6).toString('hex')}={}){super();this.file=file;this.token=token;this.queue=Promise.resolve();this.categories=[];this.ready=null;}
  init(){return this.ready||=this.load();}
  async load(){
    const saved=await readJson(this.file,null);
    const ids=new Set(),seen=new Set();
    for(const c of Array.isArray(saved?.categories)?saved.categories:[]){
      if(!c||!ID.test(c.id)||ids.has(c.id)||this.categories.length>=MAX_CATEGORIES)continue;
      let name;try{name=checkName(c.name);}catch{continue;}
      const words=[];
      for(const w of Array.isArray(c.words)?c.words:[]){
        let word;try{word=checkWord(w?.word);}catch{continue;}
        const key=keyOf(word);if(seen.has(key)||words.length>=MAX_WORDS)continue;
        seen.add(key);words.push({word,level:LEVELS.includes(w.level)?w.level:'normal'});
      }
      ids.add(c.id);this.categories.push({id:c.id,name,words});
    }
    return this;
  }
  snapshot(){return {categories:structuredClone(this.categories),limits:{categories:MAX_CATEGORIES,words:MAX_WORDS,total:MAX_TOTAL,name:MAX_NAME,word:MAX_WORD},levels:LEVELS.map(id=>({id,name:LEVEL_NAMES[id]}))};}
  // 公开状态里只放种类名字和每种难度几个词
  summary(){return this.categories.map(c=>({id:c.id,name:c.name,count:c.words.length,levels:Object.fromEntries(LEVELS.map(l=>[l,c.words.filter(w=>w.level===l).length]))}));}
  byId(id){return this.categories.find(c=>c.id===id);}
  entries(id){return this.byId(id)?.words||[];}
  total(){return this.categories.reduce((n,c)=>n+c.words.length,0);}
  owner(word){const key=keyOf(word);for(const c of this.categories){const w=c.words.find(x=>keyOf(x.word)===key);if(w)return {category:c,entry:w};}return null;}
  serial(work){const run=this.queue.then(work);this.queue=run.catch(()=>{});return run;}
  save(){return atomicJson(this.file,{version:1,categories:this.categories});}
  newId(){let id;do id='u_'+this.token().toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,12);while(this.byId(id)||!ID.test(id));return id;}
  // 加一批词：整个自定义词库里重复的（包括这批里自己重复的）自动去掉
  addItems(category,items){
    const added=[],duplicates=[];let full=0;
    for(const {word,level} of items){
      if(this.owner(word)){duplicates.push(word);continue;}
      if(category.words.length>=MAX_WORDS||this.total()>=MAX_TOTAL){full++;continue;}
      category.words.push({word,level});added.push(word);
    }
    return {added,duplicates,full};
  }
  action(input){return this.serial(async()=>{
    if(!input||typeof input!=='object')throw new Error('词库操作无效');
    const before=structuredClone(this.categories);
    const category=()=>{const c=this.byId(input.id);if(!c)throw new Error('这个种类已经不在了，刷新一下');return c;};
    let result={};
    switch(input.action){
      case 'add_category':{
        if(this.categories.length>=MAX_CATEGORIES)throw new Error(`最多 ${MAX_CATEGORIES} 个种类`);
        const name=checkName(input.name);
        if(this.categories.some(c=>c.name===name))throw new Error(`已经有「${name}」这个种类了`);
        const c={id:this.newId(),name,words:[]};this.categories.push(c);result={id:c.id};
        if(input.text){const {items,bad}=parseLines(input.text,input.level||'normal');result={...result,...this.addItems(c,items),bad};}
        break;
      }
      case 'rename_category':{
        const c=category(),name=checkName(input.name);
        if(this.categories.some(x=>x!==c&&x.name===name))throw new Error(`已经有「${name}」这个种类了`);
        c.name=name;break;
      }
      case 'delete_category':{category();this.categories=this.categories.filter(c=>c.id!==input.id);break;}
      // 批量加词：一行一个，可以带难度
      case 'add_words':{
        const c=category(),{items,bad}=parseLines(input.text,input.level||'normal');
        if(!items.length&&!bad.length)throw new Error('先写上要加的词，一行一个');
        result={...this.addItems(c,items),bad};break;
      }
      // 改一个词（改字或改难度）
      case 'update_word':{
        const c=category(),w=c.words.find(x=>x.word===input.word);if(!w)throw new Error('这个词已经不在了，刷新一下');
        if(input.new_word!==undefined){
          const word=checkWord(input.new_word),other=this.owner(word);
          if(other&&other.entry!==w)throw new Error(`「${word}」已经在「${other.category.name}」里了`);
          w.word=word;
        }
        if(input.level!==undefined)w.level=checkLevel(input.level);
        break;
      }
      case 'delete_words':{
        const c=category(),drop=new Set(Array.isArray(input.words)?input.words:[]);
        c.words=c.words.filter(w=>!drop.has(w.word));break;
      }
      default:throw new Error('未知词库操作');
    }
    try{await this.save();}catch(error){this.categories=before;throw error;}
    this.emit('change');
    return {...result,library:this.snapshot()};
  });}
  // 老版本「自定义词」（一串词，没分种类）搬进来：放到「我的词」种类里，难度算普通
  importLegacy(words){return this.serial(async()=>{
    if(!words.length)return null;
    let c=this.categories.find(x=>x.name==='我的词');
    if(!c){if(this.categories.length>=MAX_CATEGORIES)return null;c={id:this.newId(),name:'我的词',words:[]};this.categories.push(c);}
    this.addItems(c,words.map(word=>({word,level:'normal'})));
    await this.save();this.emit('change');
    return c.id;
  });}
}
// B站、抖音两套游戏共用一份词库：同一个文件只开一个
const opened=new Map();
function openLibrary(file){
  const key=path.resolve(file);
  if(!opened.has(key))opened.set(key,new WordLibrary(key));
  return opened.get(key);
}
module.exports={WordLibrary,openLibrary,parseLines,keyOf,ID_PATTERN:ID,MAX_WORD};
