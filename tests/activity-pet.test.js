import test from 'node:test';
import {after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, readdir, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {Store} from '../src/composition/store.ts';
import {UpgradeCoordinator} from '../src/modules/library/upgrade/upgrade.ts';
import {emptyActivity, LIBRARY_DISCUSSION, localDay} from '../src/modules/workspace/activity/activity.ts';
import {spawn} from 'node:child_process';
import {once, EventEmitter} from 'node:events';
import {UsageService} from '../src/modules/usage/reports/service.ts';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {registerConversationActivity} from '../src/modules/access/dsh/conversation-activity.ts';
import {PassThrough} from 'node:stream';
import {DesktopPet} from '../src/modules/author-ui/desktop/desktop.ts';
import {HUMAN_ACTIONS, TOOL_ACTIONS} from '../src/modules/access/catalog/actions.ts';
import {compilePresentation} from '../src/modules/usage/reports/presentation.ts';
import {emptyUsage} from '../src/modules/usage/pricing/settings.ts';

// activity history
{
  const human={kind:'human',sessionId:'history-author'};

  const hash=value=>createHash('sha256').update(value).digest('hex');

  const bucket=(prose=0,setting=0)=>({proseAdded:prose,settingAdded:setting,planningChanges:1,chaptersTouched:prose?1:0,settingsTouched:setting?1:0,byActor:{human:{proseAdded:prose,settingAdded:0,planningChanges:1,chaptersTouched:prose?1:0,settingsTouched:0},agent:{proseAdded:0,settingAdded:setting,planningChanges:0,chaptersTouched:0,settingsTouched:setting?1:0}}});

  async function fixture(t){
   const parent=await mkdtemp(join(tmpdir(),'cuigengji-history-')),root=join(parent,'data');t.after(()=>rm(parent,{recursive:true,force:true}));
   const store=new Store(root),novel=await store.dispatch('novel.create',{title:'长期记录测试'},human);
   return {root,store,novel};
  }

  function oldActivity(novelId){
   const activity=emptyActivity();
   for(let index=0;index<420;index++){
    const date=new Date(Date.UTC(2022,10,1+index)).toISOString().slice(0,10);
    activity.daily[date]={date,updatedAt:date+'T12:00:00Z',novels:{[novelId]:bucket(index+1,2)}};
   }
   return activity;
  }

  async function seedOld(root,activity){
   await rm(join(root,'activity'),{recursive:true,force:true});
   await writeFile(join(root,'activity.json'),JSON.stringify(activity));
  }

  test('an interrupted annual/session migration recovers against its exact permitted metadata result',async t=>{
   const {root,store,novel}=await fixture(t);await seedOld(root,oldActivity(novel.id));
   const bindings={[hash('old-child')]:{sessionId:'old-child',scope:'novel',novelId:novel.id,parentSessionId:'parent',taskId:'old',stage:'write',chapterId:null,updatedAt:'2023-01-01T00:00:00Z'}};
   await writeFile(join(root,'runtime/bindings.json'),JSON.stringify(bindings));
   const write=store.transaction.applyEntry.bind(store.transaction);let interrupted=false;
   store.transaction.applyEntry=async(entry,content)=>{await write(entry,content);if(!interrupted&&entry.path==='activity/2022.json'){interrupted=true;throw Error('模拟年度迁移中断');}};
   const failed=await new UpgradeCoordinator(store).start();assert.equal(failed.status,'failed');assert.equal(failed.failedStage,'auxiliary');
   const fresh=new Store(root),recovered=await new UpgradeCoordinator(fresh).start();
   assert.equal(recovered.status,'ready',JSON.stringify(recovered.error));assert.equal(recovered.backupPath,failed.backupPath);
   const result=await fresh.dispatch('activity.stats',{from:'2022-01-01',to:'2024-12-31'},human);assert.equal(result.activeDays,420);
   const binding=await fresh.dispatch('binding.get',{}, {kind:'agent',sessionId:'old-child'});assert.equal(binding.novelId,novel.id);assert.equal(binding.parentSessionId,undefined);
   assert.equal((await readdir(root)).includes('transaction.pending.json'),false);
  });
}

// activity net
{
  const human={kind:'human',sessionId:'net-author'},agent={kind:'agent',sessionId:'net-agent'};

  const day1='2024-12-31',day2='2025-01-01',day3='2025-01-02';

  function clock(t,day=day1){t.mock.timers.enable({apis:['Date'],now:new Date(day+'T12:00:00')});return day=>t.mock.timers.setTime(new Date(day+'T12:00:00').getTime());}

  async function fixture(t){const root=await mkdtemp(join(tmpdir(),'cuigengji-net-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=new Store(root),novel=await store.dispatch('novel.create',{title:'正文净增测试'},human);return {root,store,novel};}

  const today=(store,novel)=>store.dispatch('activity.today',novel?{novelId:novel.id}:{},human);

  const range=(store,from=day1,to=day3)=>store.dispatch('activity.stats',{from,to},human);

  test('chapter recycle, restore and receipt replay change only the operation day',async t=>{
   const setDay=clock(t),{store,novel}=await fixture(t);
   const c=await store.dispatch('chapter.create',{novelId:novel.id,title:'正文',content:'保留。'},human);
   setDay(day2);
   const args={novelId:novel.id,chapterId:c.id,expectedRevision:c.revision,confirm:true,requestId:'net-delete'};
   const removed=await store.dispatch('chapter.delete',args,human);await store.dispatch('chapter.delete',args,human);
   assert.equal((await today(store)).stats.proseAdded,-3);assert.equal((await today(store)).manuscript.words,0);
   await store.dispatch('chapter.restore',{novelId:novel.id,chapterId:c.id,expectedRevision:removed.revision,targetRevision:c.revision},human);
   assert.equal((await today(store)).stats.proseAdded,0);assert.equal((await today(store)).manuscript.words,3);
   const result=await range(store);assert.equal(result.daily.find(day=>day.date===day1).stats.proseAdded,3);
  });
}

// activity
{
  async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-activity-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new Store(root);
    const actor = { kind: 'human', sessionId: 'activity-author' };
    const novel = await store.dispatch('novel.create', { title: '统计测试' }, actor);
    await store.dispatch('binding.set', { novelId: novel.id }, actor);
    return { root, store, actor, novel };
  }

  test('writing activity follows the bound novel and survives restart', async t => {
    const { root, store, actor, novel } = await fixture(t);
    const chapter = await store.dispatch('chapter.create', { title: '第一章', content: '开头。' }, actor);
    // Deliberately omit novelId: normal bound-session calls do the same.
    await store.dispatch('chapter.update', { chapterId: chapter.id, expectedRevision: chapter.revision, append: '继续。', requestId: 'activity-update' }, actor);
    const node = await store.dispatch('graph.create', { type: 'character_card', name: '主角', content: '一名旅人。' }, actor);
    await store.dispatch('planning.apply', { requestId: 'activity-plan', operations: [{ op: 'node.create', ref: 'idea', value: { title: '转折', summary: '发现线索' } }] }, actor);

    const today = await store.dispatch('activity.today', { novelId: novel.id }, actor);
    assert.equal(today.stats.proseAdded, 6);
    assert.equal(today.stats.settingAdded, 5);
    assert.equal(today.stats.planningChanges, 1);
    assert.equal(today.stats.chaptersTouched, 2);
    assert.equal(today.stats.settingsTouched, 1);
    assert.equal(today.stats.byActor.human.proseAdded, 6);

    const persisted = JSON.parse(await readFile(join(root, 'activity', new Date().getFullYear()+'.json'), 'utf8'));
    assert.equal(Object.keys(persisted.daily).length, 1);
    const restarted = new Store(root);
    assert.deepEqual((await restarted.dispatch('activity.today', { novelId: novel.id }, actor)).stats, today.stats);

    // Idempotent request replay must not count the same save twice.
    await restarted.dispatch('chapter.update', { chapterId: chapter.id, expectedRevision: chapter.revision, append: '继续。', requestId: 'activity-update' }, actor);
    assert.deepEqual((await restarted.dispatch('activity.today', { novelId: novel.id }, actor)).stats, today.stats);
    assert.equal(node.name, '主角');
  });
}

// conversation activity
{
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
}

// pet desktop
{
  const tick = () => new Promise(resolve => setImmediate(resolve));

  const tempRoots = [];

  after(async () => {
    for (const root of tempRoots) await rm(root, {recursive: true, force: true, maxRetries: 3});
  });

  async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-native-test-'));
    tempRoots.push(root);
    return root;
  }

  function fakeChild(ready = true) {
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null;
    child.messages = []; let body = '';
    child.stdin.on('data', chunk => { body += chunk; let end; while ((end = body.indexOf('\n')) >= 0) { child.messages.push(JSON.parse(body.slice(0, end))); body = body.slice(end + 1); } });
    child.kill = () => { if (child.exitCode !== null) return; child.exitCode = 0; child.emit('exit', 0, null); };
    child.stdin.on('finish', child.kill);
    queueMicrotask(() => ready ? child.stdout.write('{"type":"ready","protocol":1}\n') : child.emit('error', Error('test launcher unavailable')));
    return child;
  }

  const input = { desktop: true, initial: true, role: 'bigfish', visible: true, reduced: false, sessionId: 'author-a', mood: 'idle' };

  const fakeDispatch = async (action, args, actor) => action === 'binding.get' ? { novelId: actor.sessionId } : { date: '2026-10-18', novelId: args.novelId || null, title: args.novelId || null, stats: { proseAdded: 12, settingAdded: 3, planningChanges: 1 } };

  test('desktop pet is human-only, opt-in from desktop preload, and launches once for concurrent calls', async t => {
    const root = await fixture(); let starts = 0, child;
    const pet = new DesktopPet(root, fakeDispatch, { supported: true, launch() { starts++; return child = fakeChild(); } }); t.after(() => pet.close());
    assert.deepEqual(await pet.sync({}), { supported: false, available: false }); assert.equal(starts, 0);
    const results = await Promise.all([pet.sync(input), pet.sync(input), pet.sync(input)]);
    assert.ok(results.every(result => result.available)); assert.equal(starts, 1); await tick();
    assert.equal(child.messages.at(-1).activity.title, 'author-a');
    assert.ok(HUMAN_ACTIONS.includes('pet.desktop')); assert.ok(!Object.values(TOOL_ACTIONS).flat().includes('pet.desktop'));
  });

  test('slow native progress cannot cross books, read failures do not broaden the scope', async t => {
    const root = await fixture(); let child, release, failBinding = false;
    const calls = [], gate = new Promise(resolve => release = resolve);
    const pet = new DesktopPet(root, async (action, args, actor) => {
      calls.push({ action, args, actor });
      if (action === 'binding.get' && failBinding) throw Error('binding failed');
      if (action === 'activity.today' && args.novelId === 'author-a') await gate;
      return fakeDispatch(action, args, actor);
    }, { supported: true, launch: () => child = fakeChild() }); t.after(() => pet.close());
    await pet.sync(input); await tick();
    await pet.sync({ ...input, initial: false, sessionId: 'author-b' }); release();
    for (let i = 0; i < 20 && !child.messages.some(value => value.activity?.title === 'author-b'); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(child.messages.some(value => value.activity?.title === 'author-b'));
    assert.ok(!child.messages.some(value => value.activity?.title === 'author-a'));
    failBinding = true; await pet.sync({ ...input, initial: false, sessionId: 'broken' }); await tick();
    assert.ok(child.messages.some(value => value.error));
    assert.ok(!calls.some(value => value.action === 'activity.today' && value.actor.sessionId === 'broken'));
  });

  test('launcher failure stays bounded and an explicit retry recovers', async t => {
    const root = await fixture(); let starts = 0;
    const pet = new DesktopPet(root, fakeDispatch, { supported: true, launch: () => fakeChild(++starts > 1) }); t.after(() => pet.close());
    assert.equal((await pet.sync(input)).available, false);
    assert.equal((await pet.sync(input)).available, false); assert.equal(starts, 1);
    assert.equal((await pet.sync({ ...input, restart: true })).available, true); assert.equal(starts, 2);
  });
}

// pet summary
{
  const total={tokens:286420,calls:12,input:48210,cacheRead:192810,cacheWrite:0,output:45400,unpriced:0,costs:{CNY:'0.801873000',USD:'1.235600000'},reportCosts:{CNY:'9.451073000'}};

  const account=(id,currency,balance,extra={})=>({id,name:id,currency,enabled:true,snapshot:{balance,at:1,...extra}});

  const report=(balances=[])=>({to:'2026-11-02',total,balances});

  const compile=(meta,report)=>compilePresentation(meta,report,{},1,'isolated-assets');

  test('pet summary carries raw totals and separate currency balances without rounding each account',()=>{
    const result=compile(emptyUsage(),report([account('a','CNY','0.004'),account('b','CNY','0.004'),account('usd','USD','4.23456789'),account('negative','USD','-0.001'),account('missing','CNY',undefined),{...account('disabled','CNY','999'),enabled:false}]));
    assert.equal(result.summary.tokens,286420);
    assert.equal(result.summary.input+result.summary.cacheRead+result.summary.output,286420);
    assert.deepEqual(result.summary.costs,total.costs);
    assert.deepEqual(result.summary.balanceTotals,{CNY:'0.008000000',USD:'4.233567890'});
    assert.equal(result.summary.balances.find(a=>a.id==='missing').balance,null);
    assert.equal(result.summary.balances.length,5);
    assert.equal(result.customContent,false);
    assert.equal(result.lines.at(-1).segments[0].text,'账户余额 0.00 CNY');
  });
}
