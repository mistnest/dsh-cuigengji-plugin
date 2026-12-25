import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/composition/store.ts';
import {createSessionPolicy} from '../src/modules/access/dsh/session-policy.ts';
import {registerPrompt} from '../src/modules/access/guidance/prompt.ts';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';
import {createHandoff} from '../src/modules/workspace/queries/handoff.ts';
import {renderHandoff} from '../src/modules/workspace/queries/handoff-text.ts';
import {registerSkills, skillSpecs} from '../src/modules/access/guidance/skills.ts';
import {readFileSync} from 'node:fs';
import {apply} from '../src/index.ts';
import {TOOL_ACTIONS} from '../src/modules/access/catalog/actions.ts';
import {Context} from '@deepseek-ai/cordis';
import Projections from '@deepseek-ai/dsh-session-projection';
import {createLiveSession, MemorySessionDataService} from '@deepseek-ai/dsh-agent-loop-testkit';
import Sessions from '@deepseek-ai/dsh-session-store';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';

// guidance
{
  test('guidance is independent of focus, durable, per-session and removable from assembly',async t=>{
   const root=await mkdtemp(join(tmpdir(),'cg-guidance-'));t.after(()=>rm(root,{recursive:true,force:true}));
   const store=new Store(root),human={kind:'human',sessionId:'one'},agent={kind:'agent',sessionId:'one'};
   const policy=createSessionPolicy({store,audit:async()=>{}});
   assert.deepEqual(await store.dispatch('guidance.get',{},human),{enabled:true},'a fresh installation is on before a work is created or selected');
   let assemble;registerPrompt({on:(_,fn)=>assemble=fn},{store});
   const base={sections:[{name:'host',text:'宿主'}],contexts:[],tools:['shell']};
   const prompt=previous=>assemble({}, {agent:{id:'one'}},async()=>previous||base);
   assert.ok((await prompt()).sections.some(s=>s.name==='cuigengji:writing'),'the default really injects core guidance into a fresh conversation');
   assert.ok(!(await prompt()).sections.some(s=>s.name==='cuigengji:creative-memory'),'no work means no unrelated preset');
   const book=await store.dispatch('novel.create',{title:'测试'},human);
   assert.deepEqual(await store.dispatch('guidance.get',{},human),{enabled:true});
   await policy.dispatch('chapter.create',{novelId:book.id,title:'无绑定写作',content:'正文'},agent);
   assert.equal(await policy.resolveBinding('one'),null);
   await assert.rejects(policy.dispatch('chapter.list',{},agent),/选择当前作品/);
   await policy.dispatch('novel.focus',{novelId:book.id},agent);
   assert.deepEqual(await store.dispatch('guidance.get',{},human),{enabled:true});
   await store.dispatch('preset.set',{expectedRevision:0,preset:{name:'要求',enabled:true,blocks:[{identifier:'style',name:'文风',enabled:true,content:'短句'}]}},human);
   assert.ok((await prompt()).sections.some(s=>s.name==='cuigengji:writing'));
   await store.dispatch('guidance.set',{enabled:true},human);
   const on=await prompt();assert.ok(on.sections.some(s=>s.name==='cuigengji:creative-memory'));
   assert.deepEqual(await store.dispatch('guidance.get',{}, {...human,sessionId:'two'}),{enabled:true});
   await store.dispatch('guidance.set',{enabled:false},human);
   assert.deepEqual(await prompt(on),base);
   assert.deepEqual(await new Store(root).dispatch('guidance.get',{},human),{enabled:false});
   await assert.rejects(store.dispatch('guidance.set',{enabled:true},agent),{code:'HUMAN_REQUIRED'});
   const archive=await new WorkData(store).export();
   const restoredRoot=await mkdtemp(join(tmpdir(),'cg-guidance-restore-'));t.after(()=>rm(restoredRoot,{recursive:true,force:true}));
   const restored=new Store(restoredRoot);await new WorkData(restored).import(archive);
   assert.deepEqual(await restored.dispatch('guidance.get',{},human),{enabled:false});
   // Pre-switch installations keep their existing writing behavior.
   await store.withLock(async()=>{const state=await store.load();delete state.guidance;await store.save(state);});
   assert.deepEqual(await store.dispatch('guidance.get',{},human),{enabled:true});
  });
}

// handoff
{
  function project() {
    return {
      id: 'novel', title: '标题'.repeat(500), description: '简介'.repeat(500), revision: 1,
      chapters: Object.fromEntries(Array.from({ length: 40 }, (_, order) => [String(order), {
        id: String(order), title: '章节'.repeat(500), order, revision: 1,
        content: 'PROSE_SECRET', versions: [{ content: 'HISTORY_SECRET' }], extra: 'FUTURE_FIELD_SECRET',
      }])),
      volumes: { late: { id: 'late', title: '后卷', order: 2 }, early: { id: 'early', title: '前卷', order: 1 } },
      nodes: { live: { content: 'MEMORY_SECRET' }, deleted: { deleted: true } },
      preset: { enabled: true, raw: 'RAW_SECRET', blocks: [{ content: 'PRESET_SECRET' }] },
      plan: { id: 'legacy', content: 'PLAN_SECRET' },
    };
  }

  test('handoff is bounded, content-free and pure even for legacy projects', () => {
    const novel = project();
    const binding = { novelId: novel.id, chapterId: '0', goal: '任务'.repeat(500), stage: 'write' };
    const before = structuredClone(novel);
    const value = createHandoff(novel, binding, { chapterLimit: 500 });
    assert.equal(value.chapters.length, 31);
    assert.equal(value.currentChapterStatus, 'available');
    assert.deepEqual(value.volumes.map(v => v.id), ['early', 'late']);
    assert.deepEqual(value.available, { preset: true, planning: 1, memory: 1 });
    assert.equal(value.novel.title.length, 121);
    assert.equal(value.novel.description.length, 501);
    assert.equal(value.binding.goal.length, 501);
    assert.doesNotMatch(JSON.stringify(value), /SECRET/);
    assert.deepEqual(novel, before);
    assert.match(renderHandoff(value), /…/);
    assert.ok(renderHandoff(value).length < 9000);
    assert.deepEqual(createHandoff(novel, binding, { chapterLimit: 0 }).chapters.map(c => c.id), ['0']);
    assert.deepEqual(createHandoff(novel, null, { chapterLimit: 0 }).chapters, []);
  });

  test('each registered task skill includes the operational guide with one metadata header', () => {
    const skills = [];
    const shared = readFileSync(new URL('../skills/cuigengji-project/SKILL.md', import.meta.url), 'utf8')
      .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
    registerSkills({ skills: { register: skill => skills.push(skill) } });
    assert.equal(skills.length, skillSpecs.length);
    for (const skill of skills) {
      assert.match(skill.content, new RegExp(`^---\\r?\\nname: ${skill.name}\\r?\\n`));
      assert.equal(skill.content.match(/^name: cuigengji-/gm).length, 1);
      if (skill.name !== 'cuigengji-maintenance') {
        assert.match(skill.content, /cuigengji_project/);
        assert.match(skill.content, /preset.read/);
        assert.match(skill.content, /nextStart/);
        assert.match(skill.content, /expectedRevision/);
        const guide = skill.name === 'cuigengji-project' ? shared : shared.replace(/\]\(references\//g, '](../cuigengji-project/references/');
        assert.equal(skill.content.split(guide).length, 2, 'include the complete shared guide exactly once with usable relative links');
      } else {
        assert.match(skill.content, /cuigengji_maintenance/);
        assert.doesNotMatch(skill.content, /小说正文.*按需读取/);
      }
    }
  });
}

// skill examples
{
  const examples = {};

  for (const skill of ['plan','memory','write']) {
    const text = await readFile(new URL(`../skills/cuigengji-${skill}/${skill==='write'?'SKILL.md':'references/operations.md'}`, import.meta.url), 'utf8');
    examples[skill] = [...text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map(match => JSON.parse(match[1]));
  }

  async function fixture(t, {independentPage = false} = {}) {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-skill-example-'));
    const tools = new Map(), effects = [];
    const ctx = {tools:{register:tool=>tools.set(tool.name,tool)}, skills:{register(){}},
      connection:{fetch:{register(){}}}, on(){}, effect:fn=>effects.push(fn()),
      provide:(key,value)=>{ctx[key]=value;}};
    t.after(async()=>{for(const dispose of effects)await dispose();await rm(root,{recursive:true,force:true});});
    await apply(ctx,{dataRoot:root,usageRoot:join(root,'test-usage'),externalRoot:join(root,'test-external')});
    const actor = {kind:'human',sessionId:'skill-reader'};
    const seed = (action,args={}) => ctx.cuigengji.dispatch(action,args,actor);
    const novel=await seed('novel.create',{title:'共享写作示例'});
    await seed('binding.set',{novelId:novel.id});
    const chapter=await seed('chapter.create',{title:'发现假账',content:'她发现账本被改过。她立刻赶往码头。书铺由来客经营。'});
    const character=await seed('graph.create',{type:'character_card',name:'来客',aliases:['夜间店主'],content:'她继承了母亲留下的书铺。',knownBy:[]});
    const place=await seed('graph.create',{type:'world_entry',name:'夜间书铺',content:'旧址仍有灯火。'});
    const memoryGroup=await seed('graph.group.create',{name:'雨城'});
    const scenePage = independentPage ? (await seed('planning.page.create', {name:'假账推演', requestId:crypto.randomUUID()})).id : null;
    const tx=await seed('planning.apply',{requestId:crypto.randomUUID(),operations:[
      {op:'group.create',ref:'group',value:{name:'假账线',pageId:scenePage}},
      {op:'node.create',ref:'start',value:{pageId:scenePage,title:'发现假账',content:'留存可疑账册。',groupId:'group',position:{x:60,y:90}}},
      {op:'node.create',ref:'end',value:{pageId:scenePage,title:'追查码头',content:'确认目的地后出发。',groupId:'group'}},
      {op:'edge.create',value:{from:'start',to:'end'}},
    ]});
    const initial=await seed('planning.get',{nodeId:tx.mapping.start});
    const ids={BOOK:novel.id,SCENE_ID:tx.mapping.start,NEXT_SCENE_ID:tx.mapping.end,PLAN_GROUP_ID:tx.mapping.group,
      DIRECT_EDGE_ID:initial.edges[0].id,CHARACTER_ID:character.id,PLACE_ID:place.id,
      MEMORY_GROUP_ID:memoryGroup.id,CHAPTER_ID:chapter.id,SCENE_PAGE_ID:scenePage};
    let callId=0;
    const invoke=async(action,args={})=>{
      const entry=Object.entries(TOOL_ACTIONS).find(([,actions])=>actions.includes(action));
      assert.ok(entry,`Documented action must exist: ${action}`);
      return JSON.parse(await tools.get(entry[0]).execute({action,args},{agent:{id:actor.sessionId},callId:`example-${++callId}`,signal:new AbortController().signal}));
    };
    const expand = value => typeof value==='string'?(Object.hasOwn(ids,value)?ids[value]:value):Array.isArray(value)?value.map(expand)
      :value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,expand(item)])):value;
    const execute=example=>{const input=expand(example);return invoke(input.action,input.args);};
    return {ids,invoke,execute,seed};
  }

  test('all planning skill examples execute and retry through actual host tools',async t=>{
    for(const example of examples.plan)await t.test(example.args.requestId,async t=>{
      const {ids,invoke,execute}=await fixture(t,{independentPage:example.args.operations?.some(op=>op.ref==='collected'||op.ref==='phase')});
      const result=await execute(example);
      assert.deepEqual(await execute(example),result,'an identical retry must not duplicate the graph');
      const current=await invoke('planning.get',{nodeId:ids.SCENE_ID});
      if(result.mapping?.collected||result.mapping?.phase){
        const end=(await invoke('planning.get',{nodeId:ids.NEXT_SCENE_ID})).node;
        assert.equal(current.node.id,ids.SCENE_ID);
        assert.equal(current.node.content,'留存可疑账册。');
        assert.equal(end.content,'确认目的地后出发。');
        assert.deepEqual(current.node.position,{x:60,y:90});
        assert.equal(current.node.status,'idea');
        assert.deepEqual(current.node.chapterRefs,[]);
        assert.deepEqual(current.edges.map(edge=>edge.id),[ids.DIRECT_EDGE_ID]);
        assert.deepEqual(current.flow.next.map(node=>node.id),[ids.NEXT_SCENE_ID]);
        assert.equal((await invoke('planning.list',{pageId:ids.SCENE_PAGE_ID})).total,result.mapping.phase?3:2);
        assert.equal((await invoke('planning.list',{pageId:null})).total,0,'organization stays in the selected independent canvas');
        if(result.mapping.collected){
          assert.equal(current.node.groupId,result.mapping.collected);
          assert.equal(end.groupId,result.mapping.collected);
          assert.equal(current.node.parentId,null);
          const folder=(await invoke('planning.groups',{pageId:ids.SCENE_PAGE_ID})).find(group=>group.id===result.mapping.collected);
          assert.equal(folder.parentId,ids.PLAN_GROUP_ID);
          assert.deepEqual(folder.path,['假账线','假账追查']);
        }else{
          assert.equal(current.node.parentId,result.mapping.phase);
          assert.equal(end.parentId,result.mapping.phase);
          assert.equal(current.node.groupId,ids.PLAN_GROUP_ID);
          const stage=await invoke('planning.get',{nodeId:result.mapping.phase});
          assert.deepEqual(new Set(stage.children.map(node=>node.id)),new Set([ids.SCENE_ID,ids.NEXT_SCENE_ID]));
          assert.equal(stage.edges.length,0,'containment does not fabricate causal links');
        }
      }else if(example.args.operations?.some(op=>op.op==='node.update'&&op.id==='SCENE_ID')){
        assert.equal((await invoke('planning.list')).total,2);
        assert.equal(current.node.revision,2);
        assert.equal(current.node.summary,example.args.operations[0].value.summary);
        assert.deepEqual(current.node.position,{x:60,y:90});
        assert.equal(current.node.groupId,ids.PLAN_GROUP_ID);
        await assert.rejects(execute({...example,args:{...example.args,requestId:'stale-update'}}),/版本已变化/);
      }else if(example.action==='planning.continue'){
        const next=await invoke('planning.get',{nodeId:result.node.id});
        assert.equal(next.node.groupId,ids.PLAN_GROUP_ID);
        assert.equal(next.node.status,'idea');
        assert.equal(next.flow.previous[0].id,ids.SCENE_ID);
        assert.equal(current.flow.next.length,2);
      }else if(result.mapping.clue){
        const middle=await invoke('planning.get',{nodeId:result.mapping.clue});
        assert.deepEqual(current.flow.next.map(n=>n.id),[middle.node.id]);
        assert.deepEqual(middle.flow.next.map(n=>n.id),[ids.NEXT_SCENE_ID]);
        assert.equal(current.edges.some(e=>e.id===ids.DIRECT_EDGE_ID),false);
        await invoke('planning.revert',{transactionId:result.transactionId,requestId:'undo-insertion'});
        const restored=await invoke('planning.get',{nodeId:ids.SCENE_ID});
        assert.deepEqual(restored.flow.next.map(n=>n.id),[ids.NEXT_SCENE_ID]);
      }else{
        assert.deepEqual(current.node.position,{x:60,y:90},'new workspaces preserve the existing author layout');
        assert.equal(current.node.revision,1);
      }
    });
  });

  test('writing skill batch links the new character to the saved chapter and replays through the registered tool',async t=>{
    const {ids,invoke,execute}=await fixture(t);
    const example=examples.write[1];
    const result=await execute(example);
    assert.equal(result.novelId,ids.BOOK);
    assert.deepEqual(await execute(example),result);
    const [chapter,card]=result.items;
    const saved=await invoke('chapter.get',{chapterId:chapter.id});
    assert.equal(saved.content,example.args.items[0].args.content);
    const character=await invoke('graph.get',{nodeId:card.id});
    assert.equal(character.name,example.args.items[1].args.name);
    assert.deepEqual(character.sources,[{chapterId:chapter.id,revision:saved.revision}]);
    assert.equal((await invoke('chapter.list')).length,2);
    assert.equal((await invoke('graph.list')).length,3);
  });
}

// system prompt admission
{
  test('DSH admits, replaces and retires the writing instructions in real session events', async t => {
    const ctx = new Context();
    t.after(() => ctx.fiber.dispose());
    await ctx.plugin(MemorySessionDataService);
    await ctx.plugin(Projections);
    await ctx.plugin(Sessions);
    await ctx.plugin(SystemPrompt, {includeHarnessIdentity: false, includeRuntimeContext: false});
    let enabled = true;
    let content = '第一本书的创作要求';
    const store = {dispatch(action) {
      if (action === 'guidance.get') return {enabled};
      if (action === 'binding.get') return {novelId: 'book'};
      if (action === 'preset.read') return {enabled: true, content};
      throw Error(action);
    }};
    registerPrompt(ctx, {store});
    const session = await createLiveSession(ctx, {id: 'writing-admission'});
    async function admit() {
      const assembly = await ctx.systemPrompt.assemble({session, agent: {id: session.id}});
      const updates = assembly.systemUpdates(false);
      for (const {message, intent} of updates) {
        session.append('system/message', {turn: 0, step: 0, message}, intent);
      }
      return updates.flatMap(({message}) => message.source.sections);
    }
    assert.deepEqual((await admit()).map(s => s.name), ['cuigengji:writing', 'cuigengji:creative-memory']);
    assert.deepEqual(await admit(), []);
    content = '第二本书的创作要求';
    assert.deepEqual((await admit()).map(s => s.name), ['cuigengji:creative-memory']);
    content = '';
    assert.deepEqual((await admit()).map(s => [s.name, s.state]), [['cuigengji:creative-memory', 'retired']]);
    enabled = false;
    assert.deepEqual((await admit()).map(s => [s.name, s.state]), [['cuigengji:writing', 'retired']]);
    assert.deepEqual(await admit(), []);
    enabled = true;
    assert.deepEqual((await admit()).map(s => s.name), ['cuigengji:writing']);
  });

  test('readPromptState path, STORE_BUSY fallback and compaction rebuild all emit strictly JSON-serializable system/message events', async t => {
    const ctx = new Context();
    t.after(() => ctx.fiber.dispose());
    await ctx.plugin(MemorySessionDataService);
    await ctx.plugin(Projections);
    await ctx.plugin(Sessions);
    await ctx.plugin(SystemPrompt, {includeHarnessIdentity: false, includeRuntimeContext: false});
    let state = {
      binding: {novelId: 'book-a'},
      guidanceEnabled: true,
      preset: {enabled: true, content: '保持冷静克制的叙事基调'},
    };
    let throwBusy = false;
    registerPrompt(ctx, {
      readPromptState: async () => {
        if (throwBusy) throw Object.assign(new Error('busy'), {code: 'STORE_BUSY'});
        return state;
      },
    });
    const session = await createLiveSession(ctx, {id: 'read-prompt-state-admission'});
    async function admit() {
      const assembly = await ctx.systemPrompt.assemble({session, agent: {id: session.id}});
      const updates = assembly.systemUpdates(false);
      for (const {message, intent} of updates) {
        for (const section of message.source.sections) {
          if (section.state === 'active') assert.equal(Number.isFinite(section.order), true);
        }
        session.append('system/message', {turn: 0, step: 0, message}, intent);
      }
      return updates.flatMap(({message}) => message.source.sections);
    }
    assert.deepEqual(
      (await admit()).map(s => [s.name, s.order, s.state]),
      [['cuigengji:writing', 10300, 'active'], ['cuigengji:creative-memory', 10301, 'active']],
    );
    // Transient STORE_BUSY retires cleanly without emitting undefined order or throwing.
    throwBusy = true;
    assert.deepEqual(
      (await admit()).map(s => [s.name, s.state]),
      [['cuigengji:writing', 'retired'], ['cuigengji:creative-memory', 'retired']],
    );
    // Recovery re-admits cleanly, then creativeMemory takeover retires preset only.
    throwBusy = false;
    assert.deepEqual(
      (await admit()).map(s => [s.name, s.order, s.state]),
      [['cuigengji:writing', 10300, 'active'], ['cuigengji:creative-memory', 10301, 'active']],
    );
    state = {binding: {novelId: 'book-a'}, guidanceEnabled: true, preset: {enabled: false, content: ''}};
    assert.deepEqual(
      (await admit()).map(s => [s.name, s.state]),
      [['cuigengji:creative-memory', 'retired']],
    );
    // Compaction rebuild replaces head system/message with strictly valid active sections.
    session.append('compaction/summary', {summary: 'test rebuild'});
    const rebuilt = await admit();
    assert.deepEqual(
      rebuilt.map(s => [s.name, s.order, s.state]),
      [['cuigengji:writing', 10300, 'active']],
    );
  });
}
