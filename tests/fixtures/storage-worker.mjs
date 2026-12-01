import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {AtomicStore} from '../../src/platform/files/atomic-store.ts';
import {trySqliteWriter} from '../../src/platform/files/root-lock.ts';
import {commitJson} from '../../src/platform/files/json-transaction.ts';
import {UsageStore} from '../../src/modules/usage/ledger/store.ts';
import {FileTransaction} from '../../src/modules/library/transactions/file-transaction.ts';
process.on('message',()=>{});
const [root,mode,point]=process.argv.slice(2);
const tx=new FileTransaction(root),lock=new AtomicStore(root,()=>({}),()=>{});
const hit=async name=>{
  if(point===name){process.send({paused:name});await new Promise(()=>{});}
};
const write=tx.write.bind(tx);
tx.write=async(path,value)=>{
  await write(path,value);
  if(path.endsWith('0.part'))await hit('staging');
  if(path===tx.journal)await hit('prepared');
};
const entry=tx.applyEntry.bind(tx);
tx.applyEntry=async(item,data)=>{
  await hit('installing');
  await entry(item,data);
  await hit('partial');
};
const move=tx.applyMove.bind(tx);
tx.applyMove=async item=>{await move(item);await hit('moved');};
const retire=tx.retire.bind(tx);
tx.retire=async id=>{await hit('clean');return retire(id);};
const left='activity.json',right='runtime/bindings.json';
if(mode==='active-run'){
  const {Store}=await import('../../src/composition/store.ts');
  const {createSessionPolicy}=await import('../../src/modules/access/dsh/session-policy.ts');
  const listeners={},store=new Store(root),policy=createSessionPolicy({store});
  policy.register({on:(event,fn)=>listeners[event]=fn},{disconnect:async()=>{}});
  listeners['agent/status']({agent:{id:'child-run'},status:'running'});
  await listeners['agent/pre-step']({agent:{id:'child-run'}},async()=>{});
  await policy.dispatch('chapter.list',{novelId:point},{kind:'agent',sessionId:'child-run'});
  process.send({admitted:true});await once(process,'message');
  const actor={kind:'agent',sessionId:'child-run'};
  const created=await policy.dispatch('novel.create',{title:'本轮新书',requestId:'create-in-run'},actor);
  await policy.dispatch('novel.focus',{novelId:created.id},actor);
  process.send({created:created.id});await new Promise(()=>{});
}else if(mode==='sqlite-hold'){
  const release=await trySqliteWriter(root);await hit('sqlite');await release();
}else if(mode==='frozen'){
  await lock.withLock(()=>new Promise(()=>process.send({paused:'frozen'},()=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0))));
}else if(mode==='json'){
  await lock.withLock(()=>commitJson(root,{'store.json':'{"version":1}'},()=>hit('image')));
}else if(mode==='usage'){
  const store=new UsageStore(root),page=store.page.bind(store);
  store.page=day=>{const value=page(day);value.save=()=>hit('page');return value;};
  await store.run(async(meta,load)=>{meta.days=['2026-11-30'];meta.cursors.synthetic={seq:3};(await load(meta.days[0])).records.first={id:'first'};},true);
}else if(mode==='hold'){
  await lock.withLock(async()=>{process.send({paused:'owner'});await new Promise(resolve=>process.once('message',resolve));});
}else if(mode==='recover'){
  await tx.recover();
}else if(mode==='rename'){
  const library={storageVersion:5,directories:{book:'new'}};
  await tx.commit(new Map([['library.json',JSON.stringify(library)],[left,'1'],[right,'1']]),[{novelId:'book',from:'novels/old',to:'novels/new'}]);
}else if(mode==='write'){
  process.send({ready:true});
  for(let i=0;i<Number(point||1);i++){
    await once(process,'message');
    await lock.withLock(async()=>{
    const n=Number(await readFile(join(root,left),'utf8'))+1;
    await tx.commit(new Map([[left,String(n)],[right,String(n)]]));
    });
    process.send({round:i});
  }
}else if(mode==='interrupt'){
  await tx.commit(new Map([[left,'1'],[right,'1']]));
}else throw Error('unknown fixture operation');
process.send({done:true});
process.disconnect();
