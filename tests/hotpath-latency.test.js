import {Context} from '@deepseek-ai/cordis';
import {createLiveSession, MemorySessionDataService} from '@deepseek-ai/dsh-agent-loop-testkit';
import Sessions from '@deepseek-ai/dsh-session-store';
import Llm from '@deepseek-ai/dsh-llm';
import {LlmAdapter, createAssistantMessage, createUserMessage} from '@deepseek-ai/dsh-llm';
import * as Checkpoint from '@deepseek-ai/dsh-session-checkpoint-policy';
import {channel} from 'node:diagnostics_channel';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {registerConversationActivity} from '../src/modules/access/dsh/conversation-activity.ts';
import {markObserverStage} from '../src/modules/access/dsh/observer-checkpoint.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, readdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {UsageService} from '../src/modules/usage/reports/service.ts';
import {registerUsage} from '../src/modules/access/dsh/usage.ts';
import {usageDay} from '../src/modules/usage/pricing/settings.ts';
import {Store} from '../src/composition/store.ts';
import {createSessionPolicy} from '../src/modules/access/dsh/session-policy.ts';
import {registerPrompt} from '../src/modules/access/guidance/prompt.ts';
import {importPreset} from '../src/modules/workspace/presets/index.ts';
import {once} from 'node:events';
import {worker} from './fixtures/storage-child.mjs';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';

// hotpath latency
{
  const stamp = Date.parse('2026-11-25T12:00:00+08:00');

  const day = usageDay(stamp);

  const sample = { inputTokens: 1200, outputTokens: 200, cacheReadTokens: 800, cacheWriteTokens: 0, totalTokens: 2200 };

  const route = { provider: 'deepseek', model: 'deepseek-flash' };

  test('live session/flush checkpoints never block on hung catchup replays and skip disk writes on non-settlement events', async t => {
    const root = await mkdtemp(join(tmpdir(), 'cg-hotpath-usage-'));
    t.after(() => rm(root, { recursive: true, force: true }));

    const service = new UsageService(root);
    let metaSaves = 0;
    const origSave = service.store.metadata.save.bind(service.store.metadata);
    service.store.metadata.save = async state => {
      metaSaves++;
      return origSave(state);
    };

    const hungReplay = Promise.withResolvers();
    const handlers = {};
    let dispose;
    const ctx = {
      on: (name, fn) => { handlers[name] = fn; },
      get: name => name === 'sessionPersistence' ? {
        open: async id => {
          if (id === 'hung-history') await hungReplay.promise;
          return {
            inheritedEventCount: 0,
            read: async () => ({ events: [] }),
            close: async () => {},
          };
        },
        list: async () => [{ header: { id: 'hung-history' } }],
      } : undefined,
      effect: fn => { dispose = fn(); },
      logger: { warn: () => {} },
    };

    registerUsage(ctx, service);
    t.after(async () => {
      hungReplay.resolve();
      await dispose?.();
    });

    // Start a hung replay on another session and initialize our live session once.
    handlers['session/created']({ id: 'hung-history', inheritedEventCount: 0 });
    handlers['session/created']({ id: 'live-chat', inheritedEventCount: 0 });
    await handlers['session/flush']({ id: 'live-chat' });

    const savesBeforeTurn = metaSaves;

    // Step preparation & request header events must buffer in memory with 0 disk writes
    // and 0 blocking on hung-history during DSH's pre-step and llm/stream checkpoints.
    for (const [seq, type, data] of [
      [0, 'turn/start', { turn: 1 }],
      [1, 'step/start', { turn: 1, step: 1 }],
      [2, 'system/message', { turn: 1, step: 1 }],
      [3, 'request/header', { header: {} }],
    ]) {
      handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, { seq, time: stamp, type, data });
    }

    const flushStart = performance.now();
    await handlers['session/flush']({ id: 'live-chat' });
    assert.ok(performance.now() - flushStart < 200, 'checkpoint before llm/stream must not wait on hung session');
    assert.equal(metaSaves, savesBeforeTurn, 'non-settlement step events must not write UsageStore metadata');

    // First assistant message initializes pricingVersion once (1 save) + journaled page commit (2 saves) = 3 saves.
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 4,
      time: stamp,
      type: 'assistant/message',
      data: { turn: 1, step: 1, usage: sample, message: { source: route, content: [{ type: 'text', text: 'x'.repeat(50_000) }] } },
    });
    await handlers['session/flush']({ id: 'live-chat' });
    await service.drain('live-chat');
    const savesAfterFirstMessage = metaSaves;
    assert.equal(savesAfterFirstMessage - savesBeforeTurn, 3);

    // Tool call / result / step end / next step prep buffer in memory with 0 disk writes.
    for (const [seq, type, data] of [
      [5, 'tool/call', { turn: 1, step: 1 }],
      [6, 'tool/result', { turn: 1, step: 1 }],
      [7, 'step/end', { turn: 1, step: 1 }],
      [8, 'step/start', { turn: 1, step: 2 }],
      [9, 'request/header', { header: {} }],
    ]) {
      handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, { seq, time: stamp, type, data });
    }
    await handlers['session/flush']({ id: 'live-chat' });
    assert.equal(metaSaves, savesAfterFirstMessage);

    // Second assistant message uses cached pricingVersion: exactly 2 saves (pending journal + final metadata).
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 10,
      time: stamp,
      type: 'assistant/message',
      data: { turn: 1, step: 2, usage: sample, message: { source: route } },
    });
    await handlers['session/flush']({ id: 'live-chat' });
    const immediate=await service.report({from:day,to:day});
    assert.equal(immediate.total.calls,2);assert.equal(immediate.total.tokens,4400);
    await service.drain('live-chat');
    const savesAfterSecondMessage = metaSaves;
    assert.equal(savesAfterSecondMessage - savesAfterFirstMessage, 2, 'subsequent record page commit uses 2 saves');

    // Turn completion without page changes saves metadata once (not twice).
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 11,
      time: Date.now(),
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    });
    await handlers['session/flush']({ id: 'live-chat' });
    await service.drain('live-chat');
    assert.equal(metaSaves - savesAfterSecondMessage, 1, 'metadata-only notification commit saves metadata once');

    const report = await service.report({ from: day, to: day, details: true });
    assert.equal(report.total.calls, 2);
    assert.equal(report.total.tokens, 4400);
    assert.deepEqual(report.records.map(r => r.step).sort(), [1, 2]);

    // Synchronous assistant/message + step/start + assistant/message without intermediate flush must preserve strict seq order and never drop calls.
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 12,
      time: stamp,
      type: 'assistant/message',
      data: { turn: 2, step: 0, usage: sample, message: { source: route } },
    });
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 13,
      time: stamp,
      type: 'step/start',
      data: { turn: 2, step: 1 },
    });
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 14,
      time: stamp,
      type: 'assistant/message',
      data: { turn: 2, step: 1, usage: sample, message: { source: route } },
    });
    await handlers['session/flush']({ id: 'live-chat' });
    const reportAfterBurst = await service.report({ from: day, to: day, details: true });
    assert.equal(reportAfterBurst.total.calls, 4);
    assert.equal(reportAfterBurst.total.tokens, 8800);

    // Transient EIO during usage.ingest must retain buffered events so a subsequent batch never advances cursor past the failed settlement.
    const origIngest = service.ingest.bind(service);
    let injectEio = true;
    service.ingest = async (...args) => {
      if (injectEio) {
        injectEio = false;
        const err = new Error('EIO: simulated journal write failure');
        err.code = 'EIO';
        throw err;
      }
      return origIngest(...args);
    };
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 15,
      time: stamp,
      type: 'assistant/message',
      data: { turn: 3, step: 0, usage: sample, message: { source: route } },
    });
    await handlers['session/flush']({ id: 'live-chat' });
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 16,
      time: stamp,
      type: 'step/start',
      data: { turn: 3, step: 1 },
    });
    handlers['session/event']({ id: 'live-chat', inheritedEventCount: 0 }, {
      seq: 17,
      time: stamp,
      type: 'assistant/message',
      data: { turn: 3, step: 1, usage: sample, message: { source: route } },
    });
    await handlers['session/flush']({ id: 'live-chat' });
    const reportAfterEio = await service.report({ from: day, to: day, details: true });
    assert.equal(reportAfterEio.total.calls, 6);
    assert.equal(reportAfterEio.total.tokens, 13200);
    await service.drain('live-chat');
    assert.equal((await new UsageService(root).report({from:day,to:day})).total.calls,6);
  });

  test('combined prompt + pre-step narrow read uses one admission lock per run and sees external Store updates while preserving pinned templates', async t => {
    const root = await mkdtemp(join(tmpdir(), 'cg-hotpath-prompt-'));
    t.after(() => rm(root, { recursive: true, force: true }));

    const store = new Store(root);
    const human = { kind: 'human', sessionId: 'author-session' };
    const novel = await store.dispatch('novel.create', { title: '热路径验证作品' }, human);
    await store.dispatch('variables.configure', { novelId: novel.id, baseRevision: 0, enabled: true }, human);
    await store.dispatch('variables.patch', {
      novelId: novel.id,
      baseRevision: 1,
      anchor: { kind: 'initial' },
      operations: [{ op: 'set', path: '/天气', value: '细雨' }],
      requestId: 'init-weather',
    }, human);
    const preset = await store.dispatch('preset.set', {
      novelId: novel.id,
      expectedRevision: 0,
      preset: { ...importPreset({ content: '窗外天气：{{var::天气}}' }), enabled: true },
    }, human);

    let locks = 0;
    const origAcquire = store.acquire.bind(store);
    store.acquire = async () => {
      locks++;
      return origAcquire();
    };

    const listeners = {};
    const ctx = { on: (name, fn) => { listeners[name] = fn; } };
    const policy = createSessionPolicy({ store, audit: async () => {} });
    policy.register(ctx, { disconnect: async () => {} });
    registerPrompt(ctx, {
      store,
      resolveBinding: policy.resolveBinding,
      readPromptState: policy.readPromptState,
    });

    const runStepHooks = async sessionId => {
      const base = { sections: [{ name: 'host', text: 'DSH' }], contexts: [], tools: [], variables: {} };
      const assembled = await listeners['system-prompt/assemble'](base, { agent: { id: sessionId } }, async () => base);
      await listeners['agent/pre-step']({ agent: { id: sessionId } }, async () => ({ kind: 'enter', messages: [] }));
      return assembled;
    };

    // Unbound session: 1 lock total across assemble + pre-step!
    locks = 0;
    const unbound = await runStepHooks('fresh-chat');
    assert.equal(locks, 1, 'unbound assemble + pre-step should acquire Store lock once');
    assert.ok(unbound.sections.some(s => s.name === 'cuigengji:writing'));
    assert.ok(!unbound.sections.some(s => s.name === 'cuigengji:creative-memory'));
    locks=0;await runStepHooks('fresh-chat');assert.equal(locks,0,'unbound steady step');
    await listeners['agent/status']({ agent: { id: 'fresh-chat' }, status: 'idle' });

    // Bind author-session and run step 1: 1 lock total, captures preset snapshot & protects active novel!
    await store.dispatch('binding.set', { novelId: novel.id }, human);
    locks = 0;
    const step1 = await runStepHooks('author-session');
    assert.equal(locks, 1, 'bound assemble + pre-step should acquire Store lock once');
    assert.equal(step1.sections.find(s => s.name === 'cuigengji:creative-memory').text, '作者的写作要求：\n窗外天气：细雨');

    const bookBefore = (await store.dispatch('novel.list', {}, human))[0];
    await assert.rejects(
      policy.dispatch('novel.archive', { novelId: novel.id, expectedRevision: bookBefore.revision, confirm: true }, { kind: 'human', sessionId: 'other' }),
      { code: 'NOVEL_BUSY' },
    );

    // External Store instance mutates both preset template and story variables between step 1 and step 2.
    const externalStore = new Store(root);
    await externalStore.dispatch('preset.set', {
      novelId: novel.id,
      expectedRevision: preset.revision,
      preset: { ...preset, blocks: [{ ...preset.blocks[0], content: '新版天气：{{var::天气}}' }] },
    }, human);
    const varRevision = (await externalStore.dispatch('variables.config', { novelId: novel.id }, human)).revision;
    await externalStore.dispatch('variables.patch', {
      novelId: novel.id,
      baseRevision: varRevision,
      anchor: { kind: 'initial' },
      operations: [{ op: 'set', path: '/天气', value: '暴雪' }],
      requestId: 'next-weather',
    }, human);

    // Step 2 sees the external variable update without a lock while keeping the session's pinned template!
    locks = 0;
    const step2 = await runStepHooks('author-session');
    assert.equal(locks, 0);
    assert.equal(step2.sections.find(s => s.name === 'cuigengji:creative-memory').text, '作者的写作要求：\n新版天气：暴雪');

    await listeners['agent/status']({ agent: { id: 'author-session' }, status: 'idle' });

    const generation=async()=>JSON.parse(await readFile(join(root,'runtime/head.json'),'utf8')).generation;
    const commit=t.mock.method(store.transaction,'commit');
    for(const sessionId of ['guidance-off','memory-owner']){
      const author={kind:'human',sessionId};
      await store.dispatch('binding.set',{novelId:novel.id},author);
      if(sessionId==='guidance-off')await store.dispatch('guidance.set',{enabled:false},author);
      else{
        const base=await store.dispatch('creativeMemory.read',{novelId:novel.id,full:true},author);
        await store.dispatch('creativeMemory.update',{novelId:novel.id,expectedRevision:base.revision,expectedHash:base.contentHash,content:'作品创作记忆',requestId:'memory-gate'},author);
      }
      const before=await generation();commit.mock.resetCalls();
      const assembled=await runStepHooks(sessionId);
      assert.equal(assembled.sections.some(s=>s.name==='cuigengji:creative-memory'&&!s.retire),sessionId==='memory-owner');
      await listeners['agent/status']({agent:{id:sessionId},status:'idle'});
      assert.equal(commit.mock.callCount(),0,sessionId);assert.equal(await generation(),before,sessionId);
    }
  });

  test('real DSH checkpoints enter the adapter while replay, ledger, and project writer remain blocked', {timeout:10000}, async t=>{
    const parent=await mkdtemp(join(tmpdir(),'cg-checkpoint-three-gates-'));
    const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=join(parent,'isolated-profile');
    const ctx=new Context(),library=new LibraryService(join(parent,'library'));
    const service=new UsageService(join(parent,'usage'),{}, {fetch:async()=>{throw Error('synthetic test is offline');}});
    const historical=Promise.withResolvers(),historyStarted=Promise.withResolvers();
    const ledger=Promise.withResolvers(),ledgerStarted=Promise.withResolvers();
    let releaseProject,unblocked=false;
    const timings=[],sink=data=>timings.push(data),trace=channel('cuigengji.observer.latency');
    trace.subscribe(sink);
    t.after(async()=>{
      unblocked=true;historical.resolve();ledger.resolve();
      if(releaseProject)await releaseProject();
      try{await ctx.fiber.dispose();}finally{
        trace.unsubscribe(sink);if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;
        await rm(parent,{recursive:true,force:true});
      }
    });
    await library.current.maintenance.ensureReady();
    await service.initialize();
    await ctx.plugin(MemorySessionDataService);
    await ctx.plugin(Sessions);await ctx.plugin(Llm);
    ctx.provide('sessionPersistence',{root:join(parent,'history'),list:async()=>[],open:async id=>{
      if(id==='hung'){historyStarted.resolve();await historical.promise;}
      return {inheritedEventCount:0,read:async()=>({events:[]}),close:async()=>{}};
    }});
    Checkpoint.apply(ctx);
    registerUsage(ctx,service);registerConversationActivity(ctx,library);
    class OfflineAdapter extends LlmAdapter {
      async resolveModel(provider,id){return {provider,id,name:id};}
      async *stream(options){
        assert.equal(unblocked,false);markObserverStage('adapter-enter',options.sessionId);
        yield {type:'text-delta',text:'ok'};
      }
    }
    ctx.llm.registerAdapter(['fixture'],new OfflineAdapter());
    const original=service.store.metadata.save.bind(service.store.metadata);
    service.store.metadata.save=async state=>{
      if(state.pending){ledgerStarted.resolve();await ledger.promise;}
      return original(state);
    };
    await createLiveSession(ctx,{id:'hung',meta:{cwd:parent}});
    await historyStarted.promise;
    const session=await createLiveSession(ctx,{id:'writer',meta:{cwd:library.current.store.root}});
    const signal=new AbortController().signal;
    releaseProject=await library.current.store.acquire();
    session.append('turn/start',{turn:1});
    session.append('step/start',{turn:1,step:1});
    session.append('assistant/message',{turn:1,step:1,usage:sample,message:createAssistantMessage({source:route,content:[]})},{surfaceOp:'append'});
    await ledgerStarted.promise;
    session.append('user/message',createUserMessage({source:{kind:'user'},content:[{type:'text',text:'三个字'}]}),{surfaceOp:'append'});
    const elapsed=[],adapterElapsed=[];
    for(let step=2;step<=4;step++){
      const started=performance.now();
      await ctx.waterfall('agent/pre-step',{agent:{session}},async()=>({kind:'enter'}));
      session.append('step/start',{turn:1,step});
      const chunks=[];
      for await(const chunk of ctx.llm.stream({provider:'fixture',model:'offline',sessionId:session.id,messages:[],tools:[],signal}))chunks.push(chunk);
      assert.equal(chunks[0]?.type,'text-delta',JSON.stringify(chunks));
      const entered=timings.findLast(row=>row.stage==='adapter-enter'),first=timings.findLast(row=>row.stage==='first-chunk');
      const handoff=timings.findLast(row=>row.stage==='handoff-complete');
      assert.ok(started<=handoff.at&&handoff.at<=entered.at&&entered.at<=first.at);
      adapterElapsed.push(entered.at-started);elapsed.push(first.at-started);
    }
    const report=await service.report({details:true});
    assert.equal(report.total.calls,1);assert.equal(report.total.tokens,2200);
    const pet=await service.presentation({sessionId:session.id});
    assert.equal(pet.summary.calls,1);assert.equal(pet.summary.tokens,2200);
    session.append('turn/end',{turn:1,reason:{kind:'completed'}});
    await ctx.sessions.flush(session);
    assert.equal((await service.presentation()).notification?.kind,'complete');
    session.append('approval/asked',{id:'fixture-approval'});
    await ctx.sessions.flush(session);
    assert.equal((await service.presentation()).notification?.kind,'approval');
    const stats=await new Store(library.current.store.root).dispatch('activity.stats',{}, {kind:'human'});
    assert.equal(stats.stats.conversationInput,3);
    for(const phase of ['checkpoint-start','handoff-complete','adapter-enter','first-chunk'])assert.ok(timings.some(row=>row.stage===phase),phase);
    assert.ok(elapsed.every(ms=>ms<200),JSON.stringify(elapsed));
    t.diagnostic('checkpoint to fake adapter entry ms: '+adapterElapsed.map(ms=>ms.toFixed(2)).join(', '));
    t.diagnostic('checkpoint to fake first chunk ms: '+elapsed.map(ms=>ms.toFixed(2)).join(', '));
    assert.equal(unblocked,false);unblocked=true;historical.resolve();ledger.resolve();await releaseProject();releaseProject=undefined;
    await service.drain();await library.current.store.compactChatInputs();
    assert.equal((await new UsageService(service.store.root).report()).total.tokens,2200);
    assert.equal((await new Store(library.current.store.root).dispatch('activity.today')).stats.conversationInput,3);
  });
}

// query concurrency
{
  const human={kind:'human',sessionId:'reader'};

  const signal=new AbortController().signal;

  async function setup(t){
    const root=await mkdtemp(join(tmpdir(),'cg-query-concurrency-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),book=await store.dispatch('novel.create',{title:'样书'},human);
    const run=(action,args={})=>store.dispatch(action,{novelId:book.id,...args},human);
    return {root,store,book,run};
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
}
