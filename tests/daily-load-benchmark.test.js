import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,open,readFile,rename,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once,EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {AsyncLocalStorage} from 'node:async_hooks';
import {fork} from 'node:child_process';
import {channel} from 'node:diagnostics_channel';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {Store} from '../src/composition/store.ts';
import {createSessionPolicy} from '../src/modules/access/dsh/session-policy.ts';
import {registerPrompt} from '../src/modules/access/guidance/prompt.ts';
import {registerUsage} from '../src/modules/access/dsh/usage.ts';
import {registerConversationActivity} from '../src/modules/access/dsh/conversation-activity.ts';
import {UsageService} from '../src/modules/usage/reports/service.ts';
import {DesktopPet} from '../src/modules/author-ui/desktop/desktop.ts';
import {createExternalAccess} from '../src/composition/external-reader.ts';
import {createHumanDispatcher} from '../src/modules/access/rpc/human-actions.ts';
import {importPreset} from '../src/modules/workspace/presets/index.ts';

function hooks(profile){
  const handlers=new Map(),effects=[],warnings=[];
  const ctx={on(name,fn){handlers.set(name,[...(handlers.get(name)||[]),fn]);},
    effect(fn){effects.push(fn());},logger:{warn:s=>warnings.push(s)},
    get:key=>key==='sessionPersistence'?{root:profile,list:async()=>[],open:async()=>({read:async()=>({events:[]}),close:async()=>{}})}:undefined};
  return {ctx,warnings,emit:(name,...args)=>Promise.all((handlers.get(name)||[]).map(fn=>fn(...args))),
    close:async()=>{for(const fn of effects.reverse())await fn();}};
}
function childHistory(t,root,profile){
  const proc=fork(new URL('./fixtures/daily-history.mjs',import.meta.url),[root,profile],{stdio:['ignore','ignore','pipe','ipc'],windowsHide:true,execArgv:[]});
  let errors='';proc.stderr.on('data',data=>errors+=data);
  const exit=once(proc,'exit'),done=exit.then(([code])=>assert.equal(code,0,errors));
  done.catch(()=>{});
  t.after(async()=>{if(proc.exitCode===null && proc.signalCode===null){proc.kill();await exit;}});
  return {proc,ready:Promise.race([once(proc,'message'),done.then(()=>{throw Error('early exit');})]),done};
}
function nativeFixture(){
  const proc=new EventEmitter();proc.stdin=new PassThrough();proc.stdout=new PassThrough();proc.stderr=new PassThrough();
  proc.stdin.resume();proc.stdin.on('finish',()=>{proc.exitCode=0;proc.emit('exit',0);});
  queueMicrotask(()=>proc.stdout.write('{"type":"ready","protocol":1}\n'));return proc;
}
function percentiles(samples){
  const values=[...samples].sort((a,b)=>a-b);
  return Object.fromEntries([50,95,99].map(p=>['p'+p,Number(values[Math.ceil(p*values.length/100)-1].toFixed(2))]));
}
test('daily load: ten agent steps, two autosaves, five polling streams and 3500 historical sessions in a shared ledger',{timeout:300000},async t=>{
  const base=await mkdtemp(join(tmpdir(),'cg-daily-')),root=join(base,'books'),usageRoot=join(base,'usage');
  const cleanups=[];
  t.after(async()=>{try{for(const fn of cleanups.reverse())await fn();}finally{await rm(base,{recursive:true,force:true,maxRetries:5});}});
  const libraries=new LibraryService(root),{store,maintenance}=libraries.current;
  await maintenance.ensureReady();
  const usage=new UsageService(usageRoot,{}, {fetch:async()=>{throw Error('offline fixture');}});
  const {ctx,emit,warnings,close}=hooks(join(base,'live'));
  const external=createExternalAccess(libraries,{root:join(base,'external'),connectorPath:'fixture'});
  const pet=new DesktopPet(root,store.dispatch.bind(store),{usage,supported:true,launch:nativeFixture,view:work=>store.withPublishedView(work)});
  const policy=createSessionPolicy({store,ready:()=>maintenance.ensureReady(),chatReady:()=>maintenance.readyForChat()});
  policy.register(ctx,{disconnect:async()=>{}});
  registerPrompt(ctx,{store,readPromptState:policy.readPromptState});registerUsage(ctx,usage);registerConversationActivity(ctx,libraries);
  cleanups.push(async()=>{await pet.close();await close();await external.close();});
  const human={kind:'human',sessionId:'author'},agent={kind:'agent',sessionId:'author'};
  const book=await store.dispatch('novel.create',{title:'压测作品'},human);
  const command=(action,args={})=>store.dispatch(action,{novelId:book.id,...args},human);
  await command('binding.set');await command('variables.configure',{baseRevision:0,enabled:true});
  await command('variables.patch',{requestId:'weather',baseRevision:1,anchor:{kind:'initial'},operations:[{op:'set',path:'/天气',value:'暴雪'}]});
  await command('preset.set',{expectedRevision:0,preset:{...importPreset({content:'天气 {{var::天气}}'}),enabled:true}});
  const chapters=await Promise.all(['ai','left','right'].map(title=>command('chapter.create',{title,content:title})));
  let card=await command('graph.create',{type:'character_card',name:'人物',content:'第一版'});
  const windows=[new Store(root),new Store(root)],session={id:'author',inheritedEventCount:0,header:{cwd:root}};
  const rpc=createHumanDispatcher({}, {dataRoot:root,dispatch:store.dispatch.bind(store),workbenchView:store.workbenchView.bind(store),maintenance,libraries,usage,external,desktopPet:pet});
  const call=async(action,args={})=>{const reply=await rpc({action,args,sessionId:'author'},new AbortController().signal);assert.equal(reply.ok,true,JSON.stringify(reply.error));return reply.value;};
  const workers=[0,1].map(n=>childHistory({after:fn=>cleanups.push(fn)},usageRoot,join(base,'profile-'+n)));
  await Promise.all(workers.map(w=>w.ready));await usage.initialize();
  const scope=new AsyncLocalStorage(),elapsed=[],publish=[],checkpoint=[];
  let commits=0,syncs=0,ledgerWrites=0,seq=0;
  const clock=channel('cuigengji.occupancy.publish'),listener=v=>publish.push(v.milliseconds);clock.subscribe(listener);t.after(()=>clock.unsubscribe(listener));
  const f=await open(join(base,'sync-probe'),'w'),proto=Object.getPrototypeOf(f);await f.close();
  for(const op of ['sync','datasync']){const original=proto[op];t.mock.method(proto,op,function(...args){if(scope.getStore())syncs++;return original.apply(this,args);});}
  // Instrument only operations descended from the measured hooks; concurrent autosaves legitimately sync.
  const transaction=store.transaction.commit.bind(store.transaction);
  store.transaction.commit=(...args)=>{if(scope.getStore())commits++;return transaction(...args);};
  const write=usage.store.run.bind(usage.store);usage.store.run=(fn,writing)=>{if(writing && scope.getStore()==='checkpoint')ledgerWrites++;return write(fn,writing);};
  const gen=async()=>JSON.parse(await readFile(join(root,'runtime/head.json'),'utf8')).generation;
  const event=(type,data,extra={})=>emit('session/event',session,{type,data,seq:seq++,time:Date.now(),...extra});
  const step=async(id,enabled=true)=>{
    const assembly={sections:[],contexts:[]},start=performance.now();
    const [result]=await scope.run('chat',()=>emit('system-prompt/assemble',assembly,{agent:{id}},async()=>assembly));
    await scope.run('chat',()=>emit('agent/pre-step',{agent:{id}},async()=>{}));
    if(enabled)assert.ok(result.sections.some(s=>s.name==='cuigengji:writing'));
    else assert.ok(!result.sections.some(s=>s.name==='cuigengji:writing'&&!s.retire));
    if(enabled && id==='author')assert.match(result.sections.find(s=>s.name==='cuigengji:preset')?.text||'',/天气 暴雪/);
    return performance.now()-start;
  };
  const end=id=>scope.run('chat',()=>emit('agent/status',{agent:{id},status:'idle'}));
  const generation=await gen();const first=await step('author');await end('author');
  assert.equal(await gen(),generation+1);assert.equal(commits,1);
  commits=0;syncs=0;
  let snapshots=0;
  const pinned=await gen();const repeated=await step('author');await end('author');await step('plain');await end('plain');
  assert.equal(await gen(),pinned);assert.equal(commits,0);assert.equal(syncs,0);
  await call('pet.desktop',{desktop:true,command:'initialize',visible:true});
  for(const w of workers)w.proc.send('go');
  await event('user/message',{id:'daily-message',source:{kind:'user'},content:[{type:'text',text:'测试输入'}]},{surfaceOp:'append'});
  for(let i=0;i<10;i++){
    const readers=Promise.all([call('workbench.view',{view:'chapters',novelId:book.id}),call('workbench.view',{view:'settings',novelId:book.id}),
      call('workbench.view',{view:'planning',novelId:book.id}),call('external.status'),call('pet.desktop',{desktop:true,command:'heartbeat'}),call('usage.presentation')]);
    let checking=true;
    const probe=(async()=>{do{
      const chapter=await windows[0].dispatchQuery('chapter.get',{novelId:book.id,chapterId:chapters[1].id},human);
      assert.equal(chapter.title,chapter.content);snapshots++;
    }while(checking);})();
    const saves=Promise.all(windows.map(async(win,j)=>{const old=chapters[j+1],title='window-'+j+'-'+i;
      chapters[j+1]=await win.dispatch('chapter.update',{novelId:book.id,chapterId:old.id,expectedRevision:old.revision,title,content:title},human);})).finally(()=>{checking=false;});
    const views=Promise.all([readers,saves,probe]);views.catch(()=>{});
    const ms=await step('author');if(i)elapsed.push(ms);
    await event('step/start',{turn:1,step:i+1});await event('request/header',{});
    const writer=await usage.store.metadata.acquire();
    try{const start=performance.now();await scope.run('checkpoint',()=>emit('session/flush',session));checkpoint.push(performance.now()-start);}finally{await writer();}
    const old=chapters[0],title='ai-'+i;chapters[0]=await policy.dispatch('chapter.update',{novelId:book.id,chapterId:old.id,expectedRevision:old.revision,title,content:title},agent);
    card=await policy.dispatch('graph.update',{novelId:book.id,nodeId:card.id,expectedRevision:card.revision,content:'版本'+i},agent);
    await event('assistant/message',{turn:1,step:i+1,usage:{inputTokens:2,outputTokens:1,totalTokens:3}});
    const [[[listed]]]=await views;assert.equal(listed.length,3);
    for(const item of listed){const chapter=await command('chapter.get',{chapterId:item.id});assert.equal(chapter.title,chapter.content);}
  }
  await end('author');assert.equal(commits,0);assert.equal(syncs,0);assert.equal(ledgerWrites,0);
  await Promise.all(workers.map(w=>w.done));await usage.drain();
  const report=await usage.report();assert.equal(report.total.calls,3510);assert.equal(report.total.tokens,10530);
  assert.equal((await command('activity.today')).stats.conversationInput,4);
  const offline=join(base,'unmounted');await rename(root,offline);
  try{await step('plain',false);await assert.rejects(maintenance.ensureReady(),e=>e.details.reason==='DATA_ROOT_MISSING');await assert.rejects(access(root),{code:'ENOENT'});}
  finally{await rename(offline,root);}
  assert.equal((await maintenance.ensureReady()).status,'ready');await end('plain');assert.equal((await command('novel.get')).id,book.id);
  assert.ok(snapshots>=10);assert.deepEqual(warnings,[]);
  t.diagnostic(JSON.stringify({history:3500,processes:3,snapshots,firstCaptureMs:+first.toFixed(2),firstPinnedMs:+repeated.toFixed(2),steadyMs:percentiles(elapsed),occupancyPublishMs:percentiles(publish),headerFlushMs:percentiles(checkpoint),commits,syncs,ledgerWrites}));
});
