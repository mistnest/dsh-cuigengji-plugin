import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {UsageService} from '../src/modules/usage/reports/service.ts';
import {mkdtemp,rm,readFile,writeFile,unlink} from 'node:fs/promises';
import {tmpdir,hostname} from 'node:os';
import {join} from 'node:path';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {registerConversationActivity} from '../src/modules/access/dsh/conversation-activity.ts';
import {LIBRARY_DISCUSSION,localDay} from '../src/modules/workspace/activity/activity.ts';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';
import {Store} from '../src/composition/store.ts';
import {Context} from '@deepseek-ai/cordis';
import {createLiveSession, MemorySessionDataService} from '@deepseek-ai/dsh-agent-loop-testkit';
import Sessions from '@deepseek-ai/dsh-session-store';
import {createUserMessage} from '@deepseek-ai/dsh-llm';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'cuigengji-chat-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const libraries=new LibraryService(join(root,'data'));await libraries.current.maintenance.ensureReady();
  let listener;const warnings=[];registerConversationActivity({on:(name,fn)=>{if(name==='session/event')listener=fn;},logger:{warn:message=>warnings.push(message)}},libraries);
  const session={id:'author-chat',header:{cwd:libraries.current.store.root},inheritedEventCount:0};
  const event=(id,other={})=>({type:'user/message',seq:1,time:Date.now(),surfaceOp:'append',data:{id,source:{kind:'user'},content:[{type:'text',text:'一起 讨论\n大白饭。'},{type:'image',data:'不统计图片'}]},...other});
  return {root,libraries,store:libraries.current.store,session,event,emit:(session,event)=>listener(session,event),warnings,actor:{kind:'human',sessionId:session.id}};
}
test('only submitted human text counts; replay, subagents, injected messages and model answers do not',async t=>{
  const f=await fixture(t),{session,event,emit,store,actor,warnings}=f;
  const first=event('m1');await emit(session,first);await emit(session,first);
  for(const message of [event('edit',{surfaceOp:'replace'}),event('ai',{type:'agent/message'}),event('system',{data:{id:'sys',source:{kind:'subagent'},content:[{type:'text',text:'不统计'}]}})])await emit(session,message);
  await emit({...session,header:{...session.header,origin:'subagent'}},event('child'));
  await emit({...session,inheritedEventCount:2},event('inherited'));
  const result=await store.dispatch('activity.stats',{from:localDay(),to:localDay()},actor);
  assert.equal(result.stats.conversationInput,8);assert.equal(result.stats.byActor.human.conversationInput,8);assert.equal(result.stats.byActor.agent.conversationInput,0);
  assert.equal(result.stats.proseAdded,0);assert.equal(result.novels[0].novelId,LIBRARY_DISCUSSION);assert.equal(result.novels[0].removed,false);assert.deepEqual(warnings,[]);
  const state=await store.load();assert.ok(!JSON.stringify(state).includes('一起 讨论'));
});
test('chat follows focus at submission, ignores unrelated code conversations, and survives full backup and restart across years',async t=>{
  const {root,store,session,event,emit,actor,warnings}=await fixture(t);
  const novel=await store.dispatch('novel.create',{title:'讨论归属'},actor);
  await store.dispatch('novel.focus',{novelId:novel.id},{...actor,kind:'agent'});
  const time=new Date(2025,11,31,12).getTime(),first=event('2025',{time});
  await emit({...session,header:{cwd:root}},first);
  await store.dispatch('guidance.set',{enabled:false},actor);
  await emit({...session,header:{cwd:root}},event('coding'));
  await emit(session,event('workspace'));
  const records=await store.dispatch('activity.stats',{from:'2025-01-01',to:localDay()},actor);
  assert.equal(records.stats.conversationInput,16);assert.equal(records.novels[0].novelId,novel.id);
  assert.equal(records.daily.length,2);
  const archive=await new WorkData(store).export(),restored=new Store(join(root,'restored'));await new WorkData(restored).import(archive);
  assert.deepEqual(await restored.dispatch('activity.stats',{from:'2025-01-01',to:localDay()},actor),records);
  assert.equal((await new Store(store.root).dispatch('activity.stats',{from:'2025-01-01',to:localDay()},actor)).stats.conversationInput,16);
  assert.deepEqual(warnings,[]);
});

test('a fresh unbound conversation follows default-on guidance; explicitly switching off still excludes outside-workspace messages',async t=>{
  const {root,store,session,event,emit,actor}=await fixture(t);
  const outside={...session,header:{cwd:root}};
  assert.deepEqual(await store.dispatch('guidance.get',{},actor),{enabled:true});
  await emit(outside,event('default-on'));
  await store.dispatch('guidance.set',{enabled:false},actor);
  await emit(outside,event('explicit-off'));
  const stats=await store.dispatch('activity.stats',{from:localDay(),to:localDay()},actor);
  assert.equal(stats.stats.conversationInput,8);
  assert.equal(stats.novels[0].novelId,LIBRARY_DISCUSSION);
  assert.deepEqual(await new Store(store.root).dispatch('guidance.get',{},actor),{enabled:false});
});

test('real DSH session publication and flush persist submitted human counts without a model call',async t=>{
  const {libraries,store,actor}=await fixture(t),ctx=new Context();
  t.after(()=>ctx.fiber.dispose());
  await ctx.plugin(MemorySessionDataService);
  await ctx.plugin(Sessions);
  registerConversationActivity(ctx,libraries);
  const session=await createLiveSession(ctx,{id:'real-author',meta:{cwd:store.root}});
  session.append('user/message',createUserMessage({source:{kind:'user'},content:[{type:'text',text:'大白饭\n新的灵感'}]}),{surfaceOp:'append'});
  await ctx.sessions.flush(session);
  const stats=await store.dispatch('activity.stats',{from:localDay(),to:localDay()},actor);
  assert.equal(stats.stats.conversationInput,7);
  assert.equal((await new Store(store.root).dispatch('activity.stats',{from:localDay(),to:localDay()},actor)).stats.conversationInput,7);
});

test('two producers can publish through a partially installed archive without double counting', {timeout:10000},async t=>{
  const {store,session,event,emit,actor,libraries}=await fixture(t);
  let second;
  registerConversationActivity({on:(name,fn)=>{if(name==='session/event')second=fn;}},libraries);
  const first=event('once');
  await emit(session,first);
  const installing=Promise.withResolvers(),resume=Promise.withResolvers();
  const install=store.transaction.applyEntry.bind(store.transaction);
  store.transaction.applyEntry=async(entry,content)=>{
    await install(entry,content);
    if(/^activity\/[0-9]{4}\.json$/.test(entry.path)){installing.resolve();await resume.promise;}
  };
  const compacting=store.compactChatInputs();
  try {
    await installing.promise;
    await Promise.all([second(session,first),second(session,event('two'))]);
    assert.equal((await new Store(store.root).dispatch('activity.today',{},actor)).stats.conversationInput,16);
  } finally {resume.resolve();await compacting;}
  assert.ok((await store.activityInbox.list()).length);
  const archive=await new WorkData(store).export();
  assert.doesNotMatch(JSON.stringify(archive),/一起 讨论/);
  await store.compactChatInputs();
  assert.deepEqual(await store.activityInbox.list(),[]);
  assert.equal((await new Store(store.root).dispatch('activity.today',{},actor)).stats.conversationInput,16);
});

test('killing the producer after checkpoint preserves usage and activity without disposal', {timeout:15000},async t=>{
  const {root,store,actor}=await fixture(t),usageRoot=join(root,'usage');
  const program=`
    import {registerUsage} from './src/modules/access/dsh/usage.ts';
    import {registerConversationActivity} from './src/modules/access/dsh/conversation-activity.ts';
    import {UsageService} from './src/modules/usage/reports/service.ts';
    import {LibraryService} from './src/composition/library-runtime.ts';
    const library=new LibraryService(process.env.TEST_LIBRARY);
    const usage=new UsageService(process.env.TEST_USAGE,{}, {fetch:async()=>{throw Error('offline');}});
    usage.ingest=()=>new Promise(()=>{});
    const listeners=new Map();
    const ctx={on(name,fn){const list=listeners.get(name)||[];list.push(fn);listeners.set(name,list);}};
    registerUsage(ctx,usage);registerConversationActivity(ctx,library);
    const session={id:'kill-test',header:{cwd:library.current.store.root},inheritedEventCount:0};
    const post=(seq,type,data,other={})=>{for(const fn of listeners.get('session/event'))fn(session,{seq,type,data,time:Date.now(),...other});};
    post(0,'user/message',{id:'unique',source:{kind:'user'},content:[{type:'text',text:'四个汉字'}]},{surfaceOp:'append'});
    post(1,'assistant/message',{turn:1,step:1,usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
    post(2,'turn/end',{turn:1,reason:'completed'});
    await Promise.all(listeners.get('session/flush').map(fn=>fn(session)));
    process.on('message',()=>{});process.send('checkpoint');
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',program],{windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],
    env:{...process.env,DSH_HOME:join(root,'dsh'),DSH_PROFILE_DIR:join(root,'profile'),TEST_LIBRARY:store.root,TEST_USAGE:usageRoot}});
  let stderr='';child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
  const exit=once(child,'exit');
  try {
    const result=await Promise.race([once(child,'message'),exit]);
    assert.equal(result[0],'checkpoint',stderr);
  } finally {child.kill('SIGKILL');await exit;}
  const restarted=new UsageService(usageRoot);
  const totals=async()=>{
    const fresh=new UsageService(usageRoot),report=await fresh.report();
    assert.equal(report.total.calls,1);assert.equal(report.total.tokens,6);
    assert.equal((await new Store(store.root).dispatch('activity.today',{},actor)).stats.conversationInput,4);
  };
  for(const name of await store.activityInbox.list()){
    assert.ok(!(await readFile(join(store.activityInbox.directory,name))).includes(Buffer.from('四个汉字')));
  }
  await totals();
  await Promise.all([restarted.recoverInbox(),store.compactChatInputs()]);
  await totals();
  assert.deepEqual(await restarted.inbox.list(),[]);assert.deepEqual(await store.activityInbox.list(),[]);
});

test('crash recovery seals only the checksum-valid prefix and a committed segment survives receipt cleanup',async t=>{
  const {store,session,event,emit,actor}=await fixture(t);
  await emit(session,event('partial-first'));
  const [sealed]=await store.activityInbox.list(),directory=store.activityInbox.directory;
  const first=await readFile(join(directory,sealed)),second=Buffer.from(first);
  second.writeUInt32BE(1,4);
  const length=first.length+second.length;
  const child=spawn(process.execPath,['-e',''],{windowsHide:true,stdio:'ignore'});
  await once(child,'exit');
  const machine=createHash('sha256').update(hostname()).digest('hex').slice(0,16);
  const partial=sealed.slice(0,50)+length+'.'+machine+'.'+child.pid+'.part';
  await writeFile(join(directory,partial),Buffer.concat([first,second.subarray(0,second.length-1)]));
  await unlink(join(directory,sealed));
  assert.equal((await store.dispatch('activity.today',{},actor)).stats.conversationInput,0);
  await store.compactChatInputs();
  assert.equal((await store.dispatch('activity.today',{},actor)).stats.conversationInput,8);
  // Model a crash after commit, before garbage collection, and subsequent receipt pruning.
  await writeFile(join(directory,sealed),first);
  const frame=JSON.parse(first.subarray(40).toString('utf8'));
  const {fileId}=await import('../src/modules/library/records/project-layout.ts');
  await unlink(join(store.root,'runtime','requests',fileId(frame.key)+'.json'));
  const reopened=new Store(store.root);
  assert.equal((await reopened.dispatch('activity.today',{},actor)).stats.conversationInput,8);
  await reopened.compactChatInputs();
  assert.equal((await reopened.dispatch('activity.today',{},actor)).stats.conversationInput,8);
  assert.deepEqual(await reopened.activityInbox.list(),[]);
});

test('a routed input survives mount loss between attribution and checkpoint',async t=>{
  const {store,session,event,actor,libraries}=await fixture(t),handlers={};
  let online=true;
  const route=store.routeChatInput.bind(store),check=store.checkLocation.bind(store);
  store.routeChatInput=async(...args)=>{const target=await route(...args);online=false;return target;};
  store.checkLocation=async()=>{if(!online)throw Object.assign(Error('offline'),{code:'DATA_ROOT_MISSING'});await check();};
  const drain=registerConversationActivity({on:(name,fn)=>{handlers[name]=fn;}},libraries,async()=>online);
  await handlers['session/event'](session,event('mount-loss'));
  await handlers['session/flush'](session);
  await assert.rejects(drain,{code:'DATA_ROOT_MISSING'});
  online=true;await drain();await drain();
  assert.equal((await store.dispatch('activity.today',{},actor)).stats.conversationInput,8);
});
