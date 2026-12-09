const fs=require('node:fs/promises');
const path=require('node:path');

// 崩溃转储（.dmp）只存在本机，不上传。每次启动看一眼有没有新的：有就记进日志（文件名、大小、时间），
// 主播导出日志时就能看出上次是“程序崩了”还是“被结束进程 / 关机”。旧的只留最近几个，不占满硬盘。
async function listDumps(dir,depth=0){
  let entries;
  try{entries=await fs.readdir(dir,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return [];throw error;}
  const found=[];
  for(const entry of entries){
    const file=path.join(dir,entry.name);
    if(entry.isDirectory()&&depth<3)found.push(...await listDumps(file,depth+1));
    else if(entry.isFile()&&/\.dmp$/i.test(entry.name)){
      try{const stat=await fs.stat(file);found.push({file,name:path.relative(dir,file),bytes:stat.size,mtimeMs:stat.mtimeMs});}catch{}
    }
  }
  return found;
}
async function scanCrashDumps(dir,{seenFile=path.join(dir,'reported.json'),keep=5}={}){
  const dumps=(await listDumps(dir)).sort((a,b)=>b.mtimeMs-a.mtimeMs);
  let seen=[];
  try{seen=JSON.parse(await fs.readFile(seenFile,'utf8'));if(!Array.isArray(seen))seen=[];}catch{}
  const known=new Set(seen);
  const fresh=dumps.filter(dump=>!known.has(dump.name)).map(({name,bytes,mtimeMs})=>({name,bytes,time:new Date(mtimeMs).toISOString()}));
  const kept=dumps.slice(0,keep),removed=[];
  for(const dump of dumps.slice(keep)){try{await fs.unlink(dump.file);removed.push(dump.name);}catch{}}
  try{await fs.mkdir(path.dirname(seenFile),{recursive:true});await fs.writeFile(seenFile,JSON.stringify(kept.map(dump=>dump.name)));}catch{}
  return {fresh,removed,total:kept.length};
}
module.exports={scanCrashDumps,listDumps};
