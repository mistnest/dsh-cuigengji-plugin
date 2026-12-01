import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtemp,mkdir,rm,stat,readdir,writeFile,readFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {worker} from './fixtures/storage-child.mjs';
import {trySqliteWriter} from '../src/platform/files/root-lock.ts';
import {AtomicStore} from '../src/platform/files/atomic-store.ts';

test('contending readers and writers reacquire the process lock without overlapping ownership',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-lock-contention-'));t.after(()=>rm(root,{recursive:true,force:true}));
  let inside=0,completed=0;
  await Promise.all(Array.from({length:12},async()=>{
    const store=new AtomicStore(root,()=>({}),()=>{}, {lockTimeoutMs:10000});
    for(let i=0;i<24;i++){
      const release=await store.acquire();
      try{inside++;assert.equal(inside,1);await new Promise(r=>setTimeout(r,1));completed++;}
      finally{inside--;await release();}
    }
  }));
  assert.equal(completed,288);assert.equal(inside,0);
  await assert.rejects(stat(join(root,'.lock')),{code:'ENOENT'});
});

test('an ownerless lock left by an interrupted shutdown is reclaimed',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-lock-orphan-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'.lock'));
  const store=new AtomicStore(root,()=>({}),()=>{},{lockTimeoutMs:500});
  const release=await store.acquire();
  await assert.rejects(stat(join(root,'.lock')),{code:'ENOENT'});
  await release();
  await assert.rejects(stat(join(root,'.lock')),{code:'ENOENT'});
});

test('an unknown file inside a lock is never deleted as an orphan',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-lock-unknown-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'.lock'));await mkdir(join(root,'.lock','unexpected'));
  const store=new AtomicStore(root,()=>({}),()=>{},{lockTimeoutMs:180});
  await assert.rejects(store.acquire(),{code:'STORE_BUSY'});
  await stat(join(root,'.lock','unexpected'));
});

test('legacy reclaim residues and retired candidates are cleaned only when positively identified',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-retired-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const holder=worker(t,root,'hold');await holder.result;await holder.kill();
  const garbage=()=>join(root,'.dead-lock-'+randomUUID());
  const lock=join(root,'.lock'),dead=garbage(),empty=garbage(),live=garbage(),unknown=garbage();
  for(const dir of [lock,dead,empty,live,unknown])await mkdir(dir);
  for(const dir of [lock,dead]){
    await mkdir(join(dir,'reclaim'));await writeFile(join(dir,'owner'),String(holder.child.pid));
  }
  await writeFile(join(live,'owner'),String(process.pid));await writeFile(join(unknown,'unexpected'),'keep');
  const store=new AtomicStore(root,()=>({}),()=>{});await store.withLock(async()=>{});
  for(const path of [lock,dead,empty])await assert.rejects(stat(path),{code:'ENOENT'});
  assert.equal(await readFile(join(unknown,'unexpected'),'utf8'),'keep');await stat(join(live,'owner'));
});
test('retired locks are swept in each recreated root even with reused inode and no birth time',async t=>{
  const base=await fs.realpath(await mkdtemp(join(tmpdir(),'cg-inode-reuse-')));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const realStat=fs.stat;
  let root;
  const mocked=t.mock.method(fs,'stat',async(path,options)=>{
    const info=await realStat(path,options);
    if(path===root && options?.bigint)Object.assign(info,{dev:1n,ino:7n,birthtimeNs:0n});
    return info;
  });
  syncBuiltinESMExports();
  t.after(()=>{mocked.mock.restore();syncBuiltinESMExports();});
  for(const name of ['first','second','second','second']){
    root=join(base,name);
    await mkdir(root);
    const store=new AtomicStore(root,()=>({}),()=>{});
    const dead=join(root,'.dead-lock-'+randomUUID());
    await mkdir(dead);
    await store.withLock(()=>assert.rejects(stat(dead),{code:'ENOENT'}));
    // The first stamped acquisition must also sweep, including at a reused path.
    await store.save({});
    await mkdir(dead);
    await store.withLock(()=>assert.rejects(stat(dead),{code:'ENOENT'}));
    await rm(root,{recursive:true});
  }
});

test('independent processes exclude a suspended live owner and acquire after SIGKILL',{timeout:12000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-process-lock-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const holder=worker(t,root,'frozen');assert.equal((await holder.result).paused,'frozen');
  const store=new AtomicStore(root,()=>({}),()=>{},{lockTimeoutMs:120});
  if(process.platform!=='win32')process.kill(holder.child.pid,'SIGSTOP');
  await assert.rejects(store.acquire(),e=>e.code==='STORE_BUSY'&&e.details.waitMs>=100);
  await holder.kill();await store.withLock(async()=>{});
  assert.deepEqual((await readdir(root)).filter(n=>n==='.lock'||n.startsWith('.dead-lock-')||n.endsWith('.sock')),[]);
});
test('aliases share ownership, cancellation removes a queued waiter and nested locking rejects',async t=>{
  const base=await mkdtemp(join(tmpdir(),'cg-alias-'));t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,'root'),alias=join(base,'alias');await mkdir(root);
  await symlink(root,alias,process.platform==='win32'?'junction':'dir');
  const a=new AtomicStore(root,()=>({}),()=>{}),b=new AtomicStore(alias,()=>({}),()=>{});
  await a.withLock(async()=>{await assert.rejects(b.withLock(()=>{}),{code:'LOCK_REENTRANT'});});
  const held=await a.acquire(),controller=new AbortController();
  const cancelled=b.acquire(controller.signal);controller.abort();await assert.rejects(cancelled,{name:'AbortError'});
  const next=b.acquire();await held();await (await next)();
  const missing=new AtomicStore(join(base,'missing'),()=>({}),()=>{},{allowCreate:false});
  await assert.rejects(missing.acquire(),{code:'DATA_ROOT_MISSING'});
});

test('SQLite backend uses a zero-wait reserved lock released on process death',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-sqlite-lock-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const h=worker(t,root,'sqlite-hold','sqlite');await h.result;
  await assert.rejects(trySqliteWriter(root),e=>e.errcode===5);
  await h.kill();await (await trySqliteWriter(root))();
  assert.deepEqual(await readdir(join(root,'runtime')),['control.sqlite']);
});

test('local admission is FIFO and abort removes only its queued ticket',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-fifo-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new AtomicStore(root,()=>({}),()=>{}),release=await store.acquire(),order=[],tasks=[],controllers=[];
  for(let i=0;i<3;i++){
    const controller=new AbortController(),queued=Promise.withResolvers();controllers.push(controller);
    const subscribe=controller.signal.addEventListener.bind(controller.signal);
    controller.signal.addEventListener=(...args)=>{subscribe(...args);queued.resolve();};
    const waiting=store.withLock(()=>{order.push(i);},controller.signal);tasks.push(waiting);await queued.promise;
  }
  controllers[1].abort();await assert.rejects(tasks[1],{name:'AbortError'});
  await release();await Promise.all([tasks[0],tasks[2]]);assert.deepEqual(order,[0,2]);
});
test('a live legacy directory owner retains ownership until release',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-old-live-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const old=join(root,'.lock');await mkdir(old);await writeFile(join(old,'owner'),String(process.pid));
  const store=new AtomicStore(root,()=>({}),()=>{},{lockTimeoutMs:100});
  await assert.rejects(store.acquire(),{code:'STORE_BUSY'});
  assert.equal(await readFile(join(old,'owner'),'utf8'),String(process.pid));
  await rm(old,{recursive:true});await store.withLock(async()=>{});
});
