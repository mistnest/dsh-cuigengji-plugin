import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,cp,readFile,writeFile,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {AtomicStore} from '../src/platform/files/atomic-store.ts';
import {UsageStore} from '../src/modules/usage/ledger/store.ts';
import {committedProjection,snapshot} from '../src/platform/files/storage-head.ts';
import {FileTransaction} from '../src/modules/library/transactions/file-transaction.ts';
import {worker} from './fixtures/storage-child.mjs';
const left='activity.json',right='runtime/bindings.json';
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'cg-head-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const tx=new FileTransaction(root);
  await tx.commit(new Map([[left,'0'],[right,'0']]));
  return {root,tx,head:async()=>JSON.parse(await readFile(join(root,'runtime','head.json'),'utf8'))};
}
const pair=tx=>tx.readSnapshot(async get=>[await get(left),await get(right)]);
test('six writer processes and concurrent snapshot readers see complete monotonically published pairs',{timeout:90000},async t=>{
  const {root,tx,head}=await fixture(t);
  let done=false,reads=0;
  const writers=Array.from({length:6},()=>worker(t,root,'write',8));
  const complete=(async()=>{
    for(const message of await Promise.all(writers.map(w=>w.result)))assert.ok(message.ready);
    for(let round=0;round<8;round++){
      // Release all six contenders together. A fast child cannot complete
      // its next round before the other five have committed this round.
      const arrivals=writers.map(w=>Promise.race([
        once(w.child,'message').then(([message])=>message),
        w.exit.then(()=>{throw Error('writer exited during round '+round);}),
      ]));
      for(const w of writers)w.child.send(round);
      for(const message of await Promise.all(arrivals))assert.equal(message.round,round);
    }
    for(const [code] of await Promise.all(writers.map(w=>w.exit)))assert.equal(code,0);
  })().finally(()=>{done=true;});
  await Promise.all([complete,...Array.from({length:3},async()=>{
    let previous=0;
    do{
      const [a,b]=await pair(tx);assert.equal(a,b);assert.ok(Number(a)>=previous);
      previous=Number(a);reads++;
    }while(!done);
  })]);
  assert.deepEqual(await pair(tx),['48','48']);assert.equal((await head()).generation,49);
  t.diagnostic('6 writer processes, 48 commits, '+reads+' consistent reads');
});
for(const point of ['staging','prepared','installing','partial','moved','clean']){
  test('kernel process death at '+point+' preserves the correct generation',{timeout:20000},async t=>{
    const {root,tx,head}=await fixture(t);
    if(point==='moved'){
      await mkdir(join(root,'novels','old'),{recursive:true});
      await writeFile(join(root,'novels','old','project.json'),JSON.stringify({novel:{id:'book'}}));
    }
    const child=worker(t,root,point==='moved'?'rename':'interrupt',point);
    assert.equal((await child.result).paused,point);
    const installed=!['prepared','staging'].includes(point);
    assert.deepEqual(await pair(tx),Array(2).fill(installed?'1':'0'));
    await child.kill();
    if(point==='partial'){
      const again=worker(t,root,'recover','partial');
      assert.equal((await again.result).paused,'partial');await again.kill();
    }
    await tx.recover();await tx.cleanOrphans();await tx.recover();
    assert.equal((await head()).state,'clean');
    assert.equal((await head()).generation,point==='staging'?1:2);
    assert.deepEqual(await pair(tx),Array(2).fill(point==='staging'?'0':'1'));
    await assert.rejects(stat(tx.journal),{code:'ENOENT'});
    assert.deepEqual(await readdir(join(root,'runtime','transactions')),[]);
    if(point==='moved')await stat(join(root,'novels','new','project.json'));
  });
}
test('stale journals, future writers and unowned preparations are protected',async t=>{
  const {root,tx,head}=await fixture(t);
  const child=worker(t,root,'interrupt','prepared');await child.result;await child.kill();
  const stale=await readFile(tx.journal);
  await tx.recover();
  await tx.commit(new Map([[left,'2'],[right,'2']]));
  await writeFile(tx.journal,stale);await assert.rejects(tx.recover(),{code:'CORRUPT_STORE'});
  assert.equal(await readFile(join(root,left),'utf8'),'2');
  await rm(tx.journal);
  const other=join(root,'runtime','transactions',randomUUID());await mkdir(other);
  await writeFile(join(other,'0.part'),'other');await tx.cleanOrphans();
  assert.equal(await readFile(join(other,'0.part'),'utf8'),'other');
  const future={...await head(),minWriter:50,writerProtocol:50};
  await writeFile(join(root,'runtime','head.json'),JSON.stringify(future));
  await assert.rejects(tx.commit(new Map([[left,'3']])),{code:'WRITER_UPGRADE_REQUIRED'});
  assert.equal(await readFile(join(root,left),'utf8'),'2');
});

test('single-file and usage post-images stay readable after a killed writer until durable recovery',async t=>{
  for(const mode of ['json','usage']){
    const root=await mkdtemp(join(tmpdir(),'cg-json-crash-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const h=worker(t,root,mode,mode==='json'?'image':'page');await h.result;
    const atomic=new AtomicStore(root,()=>({}),()=>{}),usage=new UsageStore(root);
    const inspect=async()=>{
      if(mode==='json')assert.deepEqual(await atomic.readPublished(),{version:1});
      else await usage.run(async(meta,load)=>{
        assert.equal(meta.cursors.synthetic.seq,3);
        assert.equal((await load(meta.days[0])).records.first.id,'first');
      });
    };
    await inspect();await h.kill();await inspect();
    if(mode==='json')await atomic.load();else await usage.run((_m,_l,c)=>c.cancelWrite(),true);
    await inspect();
    assert.equal(JSON.parse(await readFile(join(root,'runtime','head.json'),'utf8')).state,'clean');
    await assert.rejects(stat(join(root,'runtime','json-transaction.json')),{code:'ENOENT'});
  }
});
test('sibling commits within one ownership token are serialized and publish immutable projections',async t=>{
  const {root,tx,head}=await fixture(t),lock=new AtomicStore(root,()=>({}),()=>{});
  await lock.withLock(()=>Promise.all([tx.commit(new Map([[left,'5']])),tx.commit(new Map([[right,'6']]))]));
  const current=await head();assert.equal(current.generation,3);
  const projection=await committedProjection(root,current);
  assert.equal(projection[right],'6');assert.ok(Object.isFrozen(projection));
  await tx.commit(new Map([[right,'7']]));
  assert.equal(await committedProjection(root,current),undefined);
  assert.equal(projection[right],'6');
});

test('untagged old pending snapshots cannot overwrite a newer clean generation',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-old-pending-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new AtomicStore(root,()=>({}),()=>{});
  await store.save({count:2});
  await writeFile(store.pending,'{"count":1}');
  await assert.rejects(store.load(),{code:'CORRUPT_STORE'});
  await assert.rejects(store.save({count:3}),{code:'CORRUPT_STORE'});
  assert.deepEqual(await store.readPublished(),{count:2});
  assert.equal(await readFile(store.pending,'utf8'),'{"count":1}');
});

test('a copied clean root keeps the logical store id and forks its epoch at the first write',async t=>{
  const {root,tx,head}=await fixture(t);
  const copy=await mkdtemp(join(tmpdir(),'cg-epoch-'));t.after(()=>rm(copy,{recursive:true,force:true}));
  await cp(root,copy,{recursive:true,filter:path=>!path.endsWith('control.sqlite')});
  const before=await head();
  await new FileTransaction(copy).commit(new Map([[left,'9']]));
  const fork=JSON.parse(await readFile(join(copy,'runtime','head.json'),'utf8'));
  assert.equal(fork.storeUUID,before.storeUUID);assert.notEqual(fork.rootEpoch,before.rootEpoch);
  assert.equal(fork.parentTxId,before.txId);assert.equal(fork.generation,before.generation+1);
  assert.deepEqual(await head(),before);assert.deepEqual(await pair(tx),['0','0']);
});

test('clean-only readers never see INSTALLING, and a changing head invalidates missing or unparsable reads',async t=>{
  const {root,tx}=await fixture(t);
  const child=worker(t,root,'interrupt','partial');await child.result;
  let callbacks=0;
  await assert.rejects(snapshot(root,async()=>{callbacks++;}),{code:'STORE_BUSY'});assert.equal(callbacks,0);
  await child.kill();await tx.recover();
  for(const failure of [Object.assign(Error('missing'),{code:'ENOENT'}),new SyntaxError('intermediate JSON')]){
    const entered=Promise.withResolvers(),resume=Promise.withResolvers();let calls=0;
    const value=snapshot(root,async()=>{
      if(!calls++){entered.resolve();await resume.promise;throw failure;}
      return readFile(join(root,left),'utf8');
    });
    await entered.promise;await tx.commit(new Map([[left,'42']]));resume.resolve();assert.equal(await value,'42');
  }
});
