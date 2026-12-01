import {once} from 'node:events';
import {exportResponse} from '../src/composition/export-response.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {worker} from './fixtures/storage-child.mjs';
import {Store} from '../src/composition/store.ts';
import {checkOccupancy,HostRuns,stageRun} from '../src/modules/library/transactions/run-occupancy.ts';
import {createSessionPolicy} from '../src/modules/access/dsh/session-policy.ts';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';
import {TransferService} from '../src/modules/library/archives/transfer-service.ts';
import {ACTION_CAPABILITIES} from '../src/modules/access/catalog/capabilities.ts';
import {readGuidance} from '../src/modules/access/guidance/read.ts';
import {createHumanDispatcher} from '../src/modules/access/rpc/human-actions.ts';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {createExternalAccess} from '../src/composition/external-reader.ts';

const human={kind:'human',sessionId:'reader'};
const signal=new AbortController().signal;
async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'cg-query-concurrency-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new Store(root),book=await store.dispatch('novel.create',{title:'样书'},human);
  const run=(action,args={})=>store.dispatch(action,{novelId:book.id,...args},human);
  return {root,store,book,run};
}
async function fingerprint(root){
  const sum=createHash('sha256');
  for(const name of (await readdir(root,{recursive:true,withFileTypes:true})).sort((a,b)=>join(a.parentPath,a.name).localeCompare(join(b.parentPath,b.name)))){
    sum.update(join(name.parentPath,name.name));if(name.isFile())sum.update(await readFile(join(name.parentPath,name.name)));
  }
  return sum.digest('hex');
}

test('a resident run in another process guards its unbound session and every explicit book until kernel death',async t=>{
  const {root,store,book,run}=await setup(t);
  const child=worker(t,root,'active-run',book.id);assert.equal((await child.result).admitted,true);
  const args={confirm:true,expectedRevision:book.revision};
  await assert.rejects(store.dispatch('binding.set',{novelId:book.id},{...human,sessionId:'child-run'}),{code:'NOVEL_BUSY'});
  for(const action of ['novel.archive','novel.purge'])await assert.rejects(run(action,args),{code:'NOVEL_BUSY'});
  await assert.rejects(new WorkData(store).import(await new WorkData(store).export()),{code:'LIBRARY_BUSY'});
  const libraries=new LibraryService(root,{persist:async()=>assert.fail('switched an occupied library')});
  const destination=root+'-switched';
  await assert.rejects(libraries.change({mode:'create',path:destination,confirm:true}),{code:'LIBRARY_BUSY'});
  await assert.rejects(readdir(destination),{code:'ENOENT'});
  const message=once(child.child,'message');child.child.send('switch-focus');
  const [{created}]=await message;
  for(const target of [book.id,created])await assert.rejects(store.dispatch('novel.archive',{novelId:target,...args},human),{code:'NOVEL_BUSY'});
  const directory=join(root,'runtime'),file=(await readdir(directory)).find(n=>n.startsWith('active-runs-'));
  // An unsynced record can be unreadable after power loss. Only kernel death permits reclamation.
  await writeFile(join(directory,file),'{');
  await assert.rejects(run('novel.archive',args),{code:'CORRUPT_STORE'});
  assert.equal(await readFile(join(directory,file),'utf8'),'{');
  await child.kill();await run('novel.archive',args);
  assert.deepEqual((await store.dispatch('novel.list')).map(b=>b.id),[created]);
  assert.deepEqual((await readdir(join(root,'runtime'))).filter(name=>name.startsWith('active-runs')),[]);
});

test('occupancy from a previous library epoch cannot block a new library at the same location',async t=>{
  const {root,store}=await setup(t);
  const host=new HostRuns(),run=host.start(root,'old-session');
  t.after(async()=>{host.end(run);await host.close();});
  await store.withLock(()=>stageRun(run));
  const check=()=>store.withLock(()=>checkOccupancy(root,'library.change'));
  await assert.rejects(check(),{code:'LIBRARY_BUSY'});

  // Keep both the active intent and its on-disk record while starting a fresh
  // library epoch on the very same inode, independent of the OS allocator.
  await store.withLock(async()=>{
    await rm(join(root,'runtime','head.json'));
    await store.transaction.commit(new Map([['runtime/bindings.json','{}']]));
  });
  await check();
  await assert.rejects(store.withLock(()=>stageRun(run)),{code:'LIBRARY_CHANGED'});
});

test('every registered read and all archive views complete behind a held project writer without changing any bytes',async t=>{
  const {root,store,book,run}=await setup(t);
  const ch=await run('chapter.create',{title:'章',content:'晴天'});
  const mem=await run('graph.create',{name:'甲',type:'character_card',content:'晴天'});
  const other=await run('graph.create',{name:'乙',type:'character_card',content:'晴天'});
  const edge=await run('edge.create',{from:mem.id,to:other.id,name:'相识'});
  const tx=await run('planning.apply',{requestId:'plan',operations:[{op:'node.create',ref:'p',value:{title:'晴天'}}]});
  const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cTKsAAAAASUVORK5CYII=';
  const gallery=await run('image.import',{kind:'memory',nodeId:mem.id,expectedRevision:0,files:[{name:'像.png',data:pixel,thumbnail:{mimeType:'image/png',data:pixel}}]});
  await run('variables.configure',{baseRevision:0,enabled:true});
  await run('binding.set');
  const libs=new LibraryService(root);await libs.current.maintenance.ensureReady();
  const external=createExternalAccess(libs,{root:join(root,'external-fixture'),connectorPath:'synthetic'});
  t.after(()=>external.close());
  const profile=await external.create({name:'probe',modules:['settings']});
  const archive=new WorkData(store),backup=await archive.export(),transfer=new TransferService(store);
  const dispatch=createHumanDispatcher({}, {dataRoot:root,dispatch:store.dispatch.bind(store),workData:archive,transfer,external,maintenance:libs.current.maintenance,workbenchView:store.workbenchView.bind(store)});
  const before=await fingerprint(root),lock=await store.acquire(),configLock=await external.config.acquire();
  try{
    store.acquire=()=>assert.fail('read acquired project lock');external.config.acquire=()=>assert.fail('read acquired config lock');
    const failures=[];
    for(const {id} of ACTION_CAPABILITIES.filter(a=>a.effect==='read')){
      const args={novelId:book.id,chapterId:ch.id,nodeId:id.startsWith('planning.')?tx.mapping.p:mem.id,edgeId:edge.id,query:'晴天'};
      const extra={
        'graph.layout.get':{mode:'all',members:[{id:mem.id,expectedRevision:mem.revision}]},'planning.layout.get':{mode:'all',expectedSequence:tx.sequence,nodeIds:[tx.mapping.p]},'context.readMany':{items:[{kind:'chapter',id:ch.id}]},'image.list':{kind:'memory'},'image.read':{kind:'memory',imageId:gallery.coverId},
        'variables.preview':{baseRevision:1,anchor:{kind:'initial'},operations:[{op:'set',path:'/x',value:1}]},
        'variables.importPreview':{input:{entries:[{name:'[InitVar]',content:'x: 1'}]}},'variables.render':{text:'晴天'},
        'variables.parse':{text:"_.set('x', 1);"},'preset.preview':{fileName:'风格.md',input:'晴天'},'tavern.preview':{json:{name:'甲',description:'样例'}},
        'cleanup.preview':{scope:'novel-trash'},'workbench.view':{view:'chapters'},'external.records':{id:profile.id},
      };
      if(id==='guidance.read'){await readGuidance({store,actor:human,novelId:book.id});continue;}
      const result=await dispatch({action:id,args:{...args,...extra[id]},sessionId:human.sessionId},signal);
      if(!result.ok)failures.push([id,result.error]);
    }
    assert.deepEqual(failures,[]);
    await archive.status();await archive.preview(backup);await archive.export();
    const options={selection:{kind:'works',novelIds:[book.id]}};
    await transfer.catalog();await transfer.exportPreview(options);await transfer.export(options);
    await transfer.preview({file:{name:'一章.txt',text:'晴天'},options:{mode:'copy',targetId:book.id}});
    for(const action of ['workspace.export','novel.export','transfer.export']){
      const bytes=await exportResponse(root,action,{novelId:book.id,...options},human,'export-probe',signal);
      const wire=JSON.parse(new TextDecoder().decode(bytes));
      assert.equal(wire.rpcId,'export-probe');assert.equal(wire.result.ok,true);
    }
    assert.equal(await fingerprint(root),before);
  }finally{await configLock();await lock();}
});

test('a 50 MiB export can pause across a commit while page readers and a chapter writer complete', {timeout:90000}, async t=>{
  const {root,store,book,run}=await setup(t),data=new WorkData(store);
  const ch=await run('chapter.create',{title:'初稿',content:'旧正文'}),dir=join(root,'audit');
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'a'.repeat(64)+'.jsonl'),'x'.repeat(50*1024*1024));
  const entered=Promise.withResolvers(),resume=Promise.withResolvers(),files=data.files.bind(data);
  let first=true;data.files=async activity=>{if(first){first=false;entered.resolve();await resume.promise;}return files(activity);};
  const exported=data.export();exported.catch(()=>{});
  try{
    await entered.promise;
    await run('chapter.update',{chapterId:ch.id,expectedRevision:ch.revision,title:'定稿',content:'新正文'});
    const reader=new Store(root);
    const [chapters]=await reader.workbenchView({view:'chapters',novelId:book.id},human,signal);
    assert.equal(chapters[0].title,'定稿');
    await Promise.all(['settings','planning'].map(view=>reader.workbenchView({view,novelId:book.id},human,signal)));
  }finally{resume.resolve();}
  const backup=await exported,chapter=backup.payload.state.novels[book.id].chapters[ch.id];
  assert.deepEqual([chapter.title,chapter.content],['定稿','新正文']);assert.equal(backup.payload.files.find(f=>f.path.startsWith('audit/')).content.length,50*1024*1024);
});

test('a retried writing tool publishes its audit and receipt exactly once in one project commit',async t=>{
  const {store,root,book}=await setup(t),policy=createSessionPolicy({store});
  let locks=0;const acquire=store.acquire.bind(store);store.acquire=(...args)=>{locks++;return acquire(...args);};
  const actor={kind:'agent',sessionId:'audited'},args={novelId:book.id,title:'新章',content:'正文',requestId:'audit-once'};
  const saved=await policy.dispatch('chapter.create',args,actor);assert.equal(locks,1);
  assert.equal((await policy.dispatch('chapter.create',args,actor)).id,saved.id);
  const [name]=await readdir(join(root,'audit'));const lines=(await readFile(join(root,'audit',name),'utf8')).trim().split('\n');
  assert.equal(lines.length,1);assert.equal(JSON.parse(lines[0]).entityId,saved.id);
});

test('first admission on a headless v5 library establishes its epoch and fences older project writers',async t=>{
  const {root,store,book,run}=await setup(t);await run('binding.set');
  await rm(join(root,'runtime','head.json'));
  const listeners={},policy=createSessionPolicy({store});
  policy.register({on:(key,fn)=>listeners[key]=fn},{disconnect:async()=>{}});
  await listeners['agent/pre-step']({agent:{id:human.sessionId}},async()=>{});
  const head=JSON.parse(await readFile(join(root,'runtime','head.json'),'utf8'));
  const name=(await readdir(join(root,'runtime'))).find(name=>name.startsWith('active-runs-'));
  const [row]=JSON.parse(await readFile(join(root,'runtime',name),'utf8'));
  assert.equal(row.libraryEpoch,head.rootEpoch);assert.deepEqual(row.targetBooks,[book.id]);assert.equal(head.minWriter,4);
  await listeners['agent/status']({agent:{id:human.sessionId},status:'idle'});
});

test('a workbench refresh retries all components if a commit lands between chapter and volume reads',async t=>{
  const {root,store,book,run}=await setup(t);
  const volume=await run('volume.create',{title:'一卷'});
  await run('chapter.create',{volumeId:volume.id,title:'第一章',content:'正文'});
  const entered=Promise.withResolvers(),resume=Promise.withResolvers(),query=store.dispatchQuery.bind(store);
  let chapterReads=0;
  store.dispatchQuery=async(action,...args)=>{
    if(action==='volume.list')await resume.promise;
    const result=await query(action,...args);
    if(action==='chapter.list'){chapterReads++;entered.resolve();}
    return result;
  };
  const view=store.workbenchView({view:'chapters',novelId:book.id},human,signal);
  try{
    await entered.promise;
    await new Store(root).dispatch('volume.delete',{novelId:book.id,volumeId:volume.id,expectedRevision:volume.revision,confirm:true,chapterPolicy:'detach'},human);
  }finally{resume.resolve();}
  const [chapters,volumes]=await view;
  assert.ok(chapterReads>=2);assert.equal(chapters[0].volumeId,null);assert.equal(volumes.length,0);
});
