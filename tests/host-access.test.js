import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, mkdir, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../src/index.ts';
import {storageSnapshot} from './helpers/storage-snapshot.js';
import {createSessionPolicy} from '../src/modules/access/dsh/session-policy.ts';
import {registerPrompt} from '../src/modules/access/guidance/prompt.ts';
import {createWorkbenchRPC} from '../src/modules/author-ui/workbench/shared/rpc.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../src/composition/store.ts';
import {ordinaryBindings} from '../src/modules/workspace/novels/session/state.ts';

// ai workspace contract
{
  async function fixture(t) {
    const root=await mkdtemp(join(tmpdir(),'cg-ai-workspace-')),tools=new Map(),effects=[],handlers=new Map();
    const ctx={tools:{register:tool=>tools.set(tool.name,tool)},skills:{register(){}},connection:{fetch:{register(){}}},
      on:(name,fn)=>handlers.set(name,fn),effect:fn=>effects.push(fn()),provide:(name,value)=>{ctx[name]=value;}};
    t.after(async()=>{for(const dispose of effects)await dispose();await rm(root,{recursive:true,force:true});});
    await apply(ctx,{dataRoot:root,usageRoot:join(root,'test-usage'),externalRoot:join(root,'test-external')});
    let callId=0;
    const invoke=async(name,input,sessionId='writer')=>JSON.parse(await tools.get(name).execute(input,{agent:{id:sessionId},callId:`contract-${++callId}`,signal:new AbortController().signal}));
    const run=(name,action,args={},sessionId)=>invoke(name,{action,args},sessionId);
    const human=(action,args={})=>ctx.cuigengji.dispatch(action,args,{kind:'human',sessionId:'writer'});
    const a=await human('novel.create',{title:'当前作品'}),b=await human('novel.create',{title:'本次目标作品'});
    return {ctx,tools,handlers,run,invoke,human,a,b};
  }

  test('DSH and direct MCP both expose and apply setting patch edits, no-ops and explicit deletes in the target work',async t=>{
    const {ctx,run,a,b}=await fixture(t);
    await run('cuigengji_project','novel.focus',{novelId:a.id});
    const memory=(action,args={})=>run('cuigengji_memory',action,{novelId:b.id,...args});
    const card=await memory('graph.create',{type:'character_card',name:'林舟',summary:'十八岁的店主。',content:'她十八岁。她会炼丹。她经营书铺。',position:{x:20,y:60}});
    const {client}=await ctx.cuigengji.memory.connection('writer'),advertised=await client.listTools();
    const schema=advertised.tools.find(tool=>tool.name==='memory_graph_update').inputSchema;
    assert.deepEqual(schema.properties.patch.required,['oldText','newText']);assert.equal(schema.properties.patch.additionalProperties,false);
    const changed=await memory('graph.update',{nodeId:card.id,expectedRevision:1,patch:{oldText:'她十八岁。',newText:'她十九岁。'},summary:'十九岁的店主。'});
    assert.equal(changed.changed,true);assert.deepEqual(changed.changedFields,['summary','content']);
    const deletedPassage=await ctx.cuigengji.memory.call('writer','graph.update',{novelId:b.id,nodeId:card.id,expectedRevision:2,patch:{oldText:'她会炼丹。',newText:''},requestId:'mcp-remove-passage'});
    assert.equal(deletedPassage.content,'她十九岁。她经营书铺。');assert.equal(deletedPassage.deleted,false);
    const unchanged=await memory('graph.update',{nodeId:card.id,expectedRevision:3,content:deletedPassage.content});
    assert.equal(unchanged.changed,false);assert.equal(unchanged.revision,3);
    await assert.rejects(memory('graph.update',{nodeId:card.id,expectedRevision:3,summary:'不能部分保存',summery:'无效参数'}),{code:'INVALID_INPUT'});
    await assert.rejects(memory('graph.update',{nodeId:card.id,expectedRevision:3,patch:{oldText:'不存在',newText:'新'}}),{code:'PATCH_CONFLICT'});
    const removed=await memory('graph.delete',{nodeId:card.id,expectedRevision:3,confirm:true});assert.equal(removed.deleted,true);
    assert.deepEqual(await memory('graph.list',{query:'林舟'}),[]);
    assert.equal((await memory('graph.get',{nodeId:card.id})).deleted,true);
    assert.deepEqual(await run('cuigengji_memory','graph.list',{novelId:a.id}),[]);
    assert.equal((await run('cuigengji_context','binding.get')).novelId,a.id,'editing the target book does not switch the conversation focus');
  });
}

// host tools
{
  test('registered DSH tools execute through session policy and real MCP', async t => {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-host-'));
    const registered = new Map();
    const effects = [];
    const ctx = {
      tools: { register: tool => registered.set(tool.name, tool), guard() {} },
      skills: { register() {} }, connection: { fetch: { register() {} } },
      on() {}, effect: fn => effects.push(fn()), provide: (key, value) => { ctx[key] = value; },
    };
    t.after(async () => { for (const dispose of effects) await dispose(); await rm(root, { recursive: true, force: true }); });
    await apply(ctx, { dataRoot: root,usageRoot:join(root,'test-usage'),externalRoot:join(root,'test-external') });
    const human = { kind: 'human', sessionId: 'writer' };
    const dispatch = (action, args = {}) => ctx.cuigengji.dispatch(action, args, human);
    let id = 0;
    const execute = async (name, action, args = {}) => JSON.parse(await registered.get(name).execute(
      { action, args }, { agent: { id: 'writer' }, callId: `test-${++id}`, signal: new AbortController().signal }));
    assert.equal(await execute('cuigengji_context', 'binding.get'), null);
    const novel = await dispatch('novel.create', { title: '工具边界测试' });
    const connection=await execute('cuigengji_connections','external.create',{name:'校对助手',novelIds:[novel.id],permissions:{settings:'read'}});
    assert.equal(connection.permissions.settings,'read');assert.equal(connection.clientConfig,undefined);
    const panel=await ctx.cuigengji.external.update({id:connection.id,expectedRevision:connection.revision,permissions:{settings:'write'}});
    await assert.rejects(execute('cuigengji_connections','external.update',{id:connection.id,expectedRevision:connection.revision,permissions:{settings:'none'}}),{code:'CONFLICT'});
    const latest=(await execute('cuigengji_connections','external.status')).profiles.find(p=>p.id===connection.id);
    assert.equal(latest.permissions.settings,'write');assert.equal(latest.revision,panel.revision);
    await execute('cuigengji_connections','external.update',{id:latest.id,expectedRevision:latest.revision,permissions:{guidance:'read'}});
    assert.equal((await ctx.cuigengji.external.status()).profiles[0].permissions.guidance,'read');
    await dispatch('binding.set', { novelId: novel.id });
    assert.equal((await execute('cuigengji_project', 'novel.get')).id, novel.id);
    await assert.rejects(execute('cuigengji_project','novel.get',{novelId:'other'}),{code:'NOT_FOUND'});
    const other=await execute('cuigengji_project','novel.create',{title:'工具指定的其他作品'});
    assert.equal((await execute('cuigengji_project','novel.handoff',{novelId:other.id})).novel.id,other.id);
    assert.equal((await execute('cuigengji_context','binding.get')).novelId,novel.id);
    const tx=await execute('cuigengji_plan','planning.apply',{requestId:'host-planning',operations:[{op:'node.create',value:{title:'雨夜来客'}}]});
    assert.equal(tx.changed.length,1);
    const chapter = await execute('cuigengji_project', 'chapter.create', { title: '第一章', content: '雨停了。' });
    const savedPreset = await dispatch('preset.set', { expectedRevision: 0, preset: {
      name: '文风', enabled: true, blocks: [{ identifier: 'style', name: '表达', enabled: true, role: 'system', content: '短句与留白' }],
    } });
    assert.equal((await execute('cuigengji_context', 'preset.read')).content, '短句与留白');
    const beforeRead = await storageSnapshot(root);
    const handoff = await execute('cuigengji_project', 'novel.handoff');
    assert.equal(handoff.novel.id, novel.id);
    assert.equal(handoff.chapters[0].id, chapter.id);
    assert.doesNotMatch(JSON.stringify(handoff), /雨停了|短句与留白/);
    assert.equal((await execute('cuigengji_context', 'preset.read')).content, '短句与留白');
    assert.deepEqual((await execute('cuigengji_context', 'context.get')).items, []);
    assert.equal(await storageSnapshot(root), beforeRead, 'read tools must not create request-cache entries or rewrite the store');
    await dispatch('preset.set', { expectedRevision: savedPreset.revision, preset: { ...savedPreset, enabled: false } });
    assert.equal((await execute('cuigengji_context', 'preset.read')).content, '短句与留白');
    const node = await execute('cuigengji_memory', 'graph.create', { type: 'character_card', name: '来客', sources: [{ chapterId: chapter.id, revision: chapter.revision }] });
    assert.equal((await execute('cuigengji_memory', 'graph.get', { nodeId: node.id })).name, '来客');
    const batch = await execute('cuigengji_context','context.readMany',{items:[{kind:'chapter',id:chapter.id},{kind:'setting',id:node.id}]});
    assert.deepEqual(batch.items.map(item=>[item.id,item.ok]),[[chapter.id,true],[node.id,true]]);
    const unchanged=await execute('cuigengji_memory','graph.updateMany',{updates:[{nodeId:node.id,expectedRevision:node.revision,name:'来客'}]});
    assert.equal(unchanged.items[0].changed,false);
    // Native DSH uses its value-schema DSL; the MCP path uses JSON Schema.
    // Both must accept arbitrary structured values and share the same state.
    await dispatch('variables.configure',{baseRevision:0,enabled:true});
    await execute('cuigengji_variables','variables.patch',{baseRevision:1,anchor:{kind:'initial'},operations:[{op:'set',path:'/主角',value:{等级:1,背包:['药'],在场:true}}]});
    const varState=await ctx.cuigengji.memory.call('writer','variables.read',{});
    assert.deepEqual(varState.data,{主角:{等级:1,背包:['药'],在场:true}});
    await ctx.cuigengji.memory.call('writer','variables.patch',{baseRevision:varState.revision,requestId:'mcp-variable-edit',anchor:{kind:'initial'},operations:[{op:'inc',path:'/主角/等级',value:1}]});
    assert.equal((await execute('cuigengji_variables','variables.read',{path:'/主角/等级'})).value,2);
    const setting = await execute('cuigengji_memory', 'graph.continue', { nodeId: node.id, expectedRevision: node.revision, value: { type: 'world_entry', name: '旧书铺', content: '临时工具验证设定' } });
    const moved = await execute('cuigengji_memory', 'graph.layout', { requestId: 'host-layout', positions: [{ nodeId: node.id, expectedRevision: node.revision, position: { x: -300, y: -120 } }, { nodeId: setting.node.id, expectedRevision: setting.node.revision, position: { x: 60, y: -120 } }] });
    assert.deepEqual((await execute('cuigengji_memory', 'graph.get', { nodeId: node.id })).position, { x: -300, y: -120 });
    const copies = await execute('cuigengji_memory', 'graph.duplicate', { members: moved.map(n => ({ id: n.id, expectedRevision: n.revision })) });
    assert.equal(copies.nodes.length, 2); assert.equal(copies.edges.length, 1);
    await execute('cuigengji_memory', 'graph.remove', { members: copies.nodes.map(n => ({ id: n.id, expectedRevision: n.revision })), confirm: true });
    await execute('cuigengji_memory', 'edge.disconnect', { edges: [{ id: setting.edge.id, expectedRevision: setting.edge.revision }], confirm: true });
    assert.equal((await execute('cuigengji_memory', 'edge.list')).length, 0);
    assert.equal((await execute('cuigengji_memory', 'graph.list')).length, 2);
    await execute('cuigengji_project', 'chapter.update', { chapterId: chapter.id, expectedRevision: chapter.revision, content: '' });
    assert.equal((await execute('cuigengji_project', 'chapter.get', { chapterId: chapter.id })).content, '');
    assert.equal((await execute('cuigengji_memory', 'graph.get', { nodeId: node.id })).status, 'active');
    const seed=await execute('cuigengji_plan','planning.apply',{operations:[{op:'node.create',ref:'start',value:{title:'收到密信'}}]});
    const next=await execute('cuigengji_plan','planning.continue',{nodeId:seed.mapping.start,expectedRevision:1,value:{title:'秘密赴约',summary:'循线寻找写信人'}});
    assert.equal(next.from,seed.mapping.start);
    const flow=await execute('cuigengji_plan','planning.get',{nodeId:seed.mapping.start});
    assert.equal(flow.flow.next[0].id,next.node.id);
    assert.equal(flow.flow.next[0].content,undefined);
    const nested={requestId:'host-nested-controls',operations:[{op:'node.update',value:{id:seed.mapping.start,expectedRevision:1,summary:'原节点补充'}}]};
    const normalized=await execute('cuigengji_plan','planning.apply',nested);
    assert.deepEqual(await execute('cuigengji_plan','planning.apply',nested),normalized);
    await execute('cuigengji_plan','planning.apply',{operations:[{action:'node.update',nodeId:seed.mapping.start,expectedRevision:2,value:{content:'继续讨论这个事件'}}]});
    await execute('cuigengji_plan','planning.apply',{operations:[{op:'node.update',nodeId:seed.mapping.start,expectedRevision:3,value:{position:{x:-600,y:-120}}}]});
    const updatedScene=await execute('cuigengji_plan','planning.get',{nodeId:seed.mapping.start});
    const receipt=await execute('cuigengji_context','context.commitBatch',{items:[
      {action:'chapter.create',ref:'new',args:{title:'批注测试',content:'船还没来。'}},
      {action:'annotation.create',args:{chapterId:{$ref:'new'},start:0,end:1,quote:'船',content:'核对船名'}},
    ]});
    const target={chapterId:receipt.items[0].id};
    const notes=await execute('cuigengji_project','annotation.list',target);
    assert.equal(notes.items[0].author,'agent');
    const note=await execute('cuigengji_project','annotation.get',{...target,annotationId:notes.items[0].id});
    const revised=await execute('cuigengji_context','context.commitBatch',{items:[
      {action:'chapter.update',args:{...target,expectedRevision:note.chapterRevision,patch:{oldText:'船',newText:'雾港号'}}},
      {action:'annotation.resolve',args:{...target,annotationId:note.id,expectedRevision:note.revision}},
    ]});
    assert.equal(revised.items[1].resolved,true);
    assert.equal((await execute('cuigengji_project','annotation.list',target)).total,0);
    assert.equal((await execute('cuigengji_project','chapter.get',target)).content,'雾港号还没来。');
    assert.equal(updatedScene.node.revision,4);
    assert.equal(updatedScene.node.content,'继续讨论这个事件');
    assert.deepEqual(updatedScene.node.position,{x:-600,y:-120});
    await assert.rejects(execute('cuigengji_plan','planning.apply',{operations:[{action:'node.update',nodeId:seed.mapping.start,expectedRevision:1,value:{title:'不能覆盖'}}]}),/版本已变化/);
    await assert.rejects(execute('cuigengji_plan','planning.apply',{operations:[{op:'node.update',value:{summary:'缺少目标与版本'}}]}),/operations\[0\].*缺少 id/);
    await assert.rejects(execute('cuigengji_plan','planning.apply',{operations:[{op:'node.update',id:seed.mapping.start,expectedRevision:'4',value:{title:'错误版本类型'}}]}),/operations\[0\].expectedRevision/);
  });
}

// session policy
{
  test('session policy scopes novel data access without restricting host tools', async () => {
    const calls = [];
    const store = { dispatch: async (action, args, actor) => {
      calls.push({ action, args, actor });
      if (action === 'binding.get') return null;
      return { ok: true };
    } };
    const policy = createSessionPolicy({ store, audit: async () => {} });
    assert.equal(await policy.dispatch('binding.get', {}, { kind: 'agent', sessionId: 's1' }), null);
    await assert.rejects(policy.dispatch('novel.get', {}, { kind: 'agent', sessionId: 's1' }), /需要目标作品/);
    assert.equal(calls[0].actor.sessionId, 's1');
  });

  test('prompt only reads the bound writing preset, without fetching story context', async () => {
    const listeners = {};
    const ctx = { on: (name, fn) => { listeners[name] = fn; } };
    const calls = [];
    const store = { dispatch: async (action,args,actor) => {calls.push(action);return action==='guidance.get'?{enabled:actor.sessionId==='bound'}:null;} };
    const audited = [];
    registerPrompt(ctx, { store, contextChars: 2000, audit: async (...args) => audited.push(args), resolveBinding: async id => id === 'bound' ? { novelId: 'n1' } : null });
    const next = async () => ({ sections: [{ name: 'base', text: 'base' }], contexts: [], tools: [], variables: {} });
    const unbound = await listeners['system-prompt/assemble']({ sections: [], contexts: [] }, { agent: { id: 'none' } }, next);
    assert.equal(unbound.sections.length, 1);
    const bound = await listeners['system-prompt/assemble']({ sections: [], contexts: [] }, { agent: { id: 'bound' } }, next);
    assert.equal(bound.sections.some(section => section.name === 'cuigengji:writing'), true);
    assert.equal(bound.contexts.length, 0);
    assert.equal(bound.sections.some(section => section.name === 'cuigengji:handoff'), false);
    assert.deepEqual(audited, []);
    assert.deepEqual(calls, ['guidance.get','guidance.get','preset.read']);
    const chat = await listeners['system-prompt/assemble']({ sections: [], contexts: [] }, { agent: { id: 'bound' } }, async () => ({
      sections: [{ name: 'persona', order: 0, text: 'chat only', complete: true }], contexts: [], tools: [], variables: {},
    }));
    assert.deepEqual(chat.sections.map(s => s.name), ['persona']);
    assert.equal(calls.length, 3, 'complete presets must skip plugin prompt reads');
  });
}

// startup rpc
{
  const unavailable=()=>new Error('transport failure for /api/cuigengji/dispatch: HTTP 404');

  test('initial reads recover when the native install makes the backend available later',async()=>{
    const calls=[];
    const rpc=createWorkbenchRPC(async(...args)=>{calls.push(args);if(calls.length<3)throw unavailable();return {ok:true,value:['saved-book']};},{retryDelayMs:1});
    const args={includeArchived:true};
    assert.deepEqual(await rpc('novel.list',args,'author'),['saved-book']);
    assert.equal(calls.length,3);
    assert.ok(calls.every(([action,payload,session])=>action==='novel.list'&&payload===args&&session==='author'));
  });

  test('writes, application errors, authorization and unrelated transport failures are never retried',async()=>{
    for(const [action,error] of [
      ['chapter.update',unavailable()],['binding.set',unavailable()],['novel.create',unavailable()],
      ['novel.list',new Error('transport failure for /api/other: HTTP 404')],
      ['novel.list',new Error('transport failure for /api/cuigengji/dispatch: HTTP 401')],
      ['novel.list',new Error('transport failure for /api/cuigengji/dispatch: HTTP 500')],
    ]){
      let calls=0;
      const rpc=createWorkbenchRPC(async()=>{calls++;throw error;},{retryDelayMs:1});
      await assert.rejects(rpc(action,{}),error);
      assert.equal(calls,1,action+' '+error.message);
    }
    let calls=0;
    const rpc=createWorkbenchRPC(async()=>{calls++;return {ok:false,error:{code:'UPGRADE_REQUIRED',message:'迁移校验失败，原始数据已保留'}};});
    await assert.rejects(rpc('novel.list',{}),{code:'UPGRADE_REQUIRED',message:'迁移校验失败，原始数据已保留'});
    assert.equal(calls,1);
  });
}

// startup
{
  test('RPC is available during startup; project reads wait for the verified migration', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'cuigengji-startup-'));
    const root = join(parent, 'data');
    await mkdir(root);
    const original = await readFile(new URL('./fixtures/public-0.3.13/store.json', import.meta.url), 'utf8');
    await writeFile(join(root, 'store.json'), original);
    const expected = JSON.parse(original), effects = [], routes = [];
    const ctx = {
      tools: {register() {}}, skills: {register() {}},
      connection: {fetch: {register: route => routes.push(route)}},
      on() {}, effect: fn => effects.push(fn()), provide: (key, value) => {ctx[key] = value;},
    };
    // Hold a real Store lock to reproduce a slow backup/migration without
    // slowing the filesystem or writing anything to an actual user profile.
    let release = await new Store(root).acquire();
    const boot = apply(ctx, {dataRoot: root,usageRoot:join(parent,'usage'),externalRoot:join(parent,'external')});
    try {
      assert.equal(routes.length, 1, 'the frontend can open before migration finishes; its route must already exist');
      const call = async (action, args = {}) => {
        const response = await routes[0].fetch(new Request('http://localhost/api/cuigengji/dispatch', {
          method: 'POST', headers: {'content-type': 'application/json'},
          body: JSON.stringify({type: 'client-request', method: 'cuigengji/dispatch', rpcId: action, payload: {action, args}}),
        }));
        assert.equal(response.status, 200);
        return (await response.json()).result;
      };
      assert.equal((await call('settings.get')).ok, true);
      assert.ok(['pending', 'running'].includes((await call('maintenance.status')).value.status));
      let answered = false;
      const books = call('novel.list', {includeArchived: true}).then(result => {answered = true; return result;});
      await delay(30);
      assert.equal(answered, false, 'reads must not publish an empty library before migration');
      assert.equal(await readFile(join(root, 'store.json'), 'utf8'), original);
      await release(); release = null;
      await boot;
      const result = await books;
      assert.equal(result.ok, true);
      assert.deepEqual(result.value.map(book => book.id).sort(), Object.keys(expected.novels).sort());
      assert.equal((await call('maintenance.status')).value.status, 'ready');
      assert.deepEqual(await new Store(root).readStoredWorkspace(), {...expected,bindings:ordinaryBindings(expected.bindings)});
    } finally {
      if (release) await release();
      await boot;
      for (const dispose of effects.reverse()) await dispose();
      await rm(parent, {recursive: true, force: true});
    }
  });
}
