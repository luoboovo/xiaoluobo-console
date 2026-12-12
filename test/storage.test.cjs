const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {atomicJson,readJson}=require('../lib/storage.cjs');

async function folder(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'xiaoluobo-storage-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
function failing(t,times,code='EPERM'){
  const real=fs.rename;let calls=0;
  t.mock.method(fs,'rename',async(...args)=>{if(++calls<=times)throw Object.assign(new Error(code),{code});return real(...args);});
  return ()=>calls;
}

test('文件被短暂占用：等一下再存，存得进去',async t=>{
  const file=path.join(await folder(t),'a.json'),calls=failing(t,2);
  await atomicJson(file,{x:1});
  assert.equal(calls(),3);assert.deepEqual(await readJson(file),{x:1});
});

test('一直占着就报错，不留半截文件；别的错误不重试',async t=>{
  const dir=await folder(t),file=path.join(dir,'a.json');
  await atomicJson(file,{x:1});
  const calls=failing(t,Infinity);
  await assert.rejects(atomicJson(file,{x:2}),{code:'EPERM'});assert.ok(calls()>3);
  assert.deepEqual(await fs.readdir(dir),['a.json']);assert.deepEqual(await readJson(file),{x:1});
  t.mock.restoreAll();const other=failing(t,Infinity,'ENOSPC');
  await assert.rejects(atomicJson(file,{x:3}),{code:'ENOSPC'});assert.equal(other(),1);
});
