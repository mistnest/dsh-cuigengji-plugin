import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, readdir, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../src/composition/store.ts';
import {HUMAN_ACTIONS, TOOL_ACTIONS} from '../src/modules/access/catalog/actions.ts';

// card history
{
  async function setup(t){
    const root=await mkdtemp(join(tmpdir(),'card-history-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),actor={kind:'human',sessionId:'card-history'};
    const novel=await store.dispatch('novel.create',{title:'合成的云海行记'},actor);
    const run=(action,args={})=>store.dispatch(action,{novelId:novel.id,...args},actor);
    return {root,run,apply:operations=>run('planning.apply',{requestId:randomUUID(),operations})};
  }

  test('single planning card versions derive from persisted transactions; restoring keeps siblings, structure and full history',async t=>{
    const {root,run,apply}=await setup(t);
    const first=await apply([{op:'group.create',ref:'g',value:{name:'开篇'}},{op:'node.create',ref:'a',value:{title:'旧标题',summary:'旧摘要',content:'旧正文😀',groupId:'g',position:{x:10,y:20}}},{op:'node.create',ref:'b',value:{title:'同批的另一张卡片'}}]);
    const a=first.mapping.a,b=first.mapping.b,g=first.mapping.g;
    await apply([{op:'node.update',id:a,expectedRevision:1,value:{title:'新标题',summary:'新摘要',content:'新正文😀'}},{op:'node.update',id:b,expectedRevision:1,value:{content:'同批更新，恢复 A 不应撤销 B'}}]);
    await apply([{op:'node.update',id:a,expectedRevision:2,value:{groupId:null,parentId:b,position:{x:700,y:600}}},{op:'edge.create',value:{from:b,to:a}}]);
    const history=await run('planning.node.history',{nodeId:a});
    assert.deepEqual(history.items.map(v=>[v.revision,v.kind]),[[3,'organization'],[2,'content'],[1,'baseline']]);
    assert.ok(history.items.every(v=>!Object.hasOwn(v,'content')&&!Object.hasOwn(v,'changes')));
    const full=await run('planning.node.history',{nodeId:a,revision:1,includeContent:true});assert.equal(full.items[0].content,'旧正文😀');
    await assert.rejects(run('planning.node.history',{nodeId:a,includeContent:true}),{code:'INVALID_INPUT'});
    await assert.rejects(run('planning.node.history',{nodeId:a,revision:99,includeContent:true}),{code:'NOT_FOUND'});
    await assert.rejects(run('planning.node.history',{nodeId:a,revision:0}),{code:'INVALID_INPUT'});
    await assert.rejects(run('planning.node.restore',{nodeId:a,expectedRevision:2,targetRevision:1,requestId:randomUUID()}),{code:'CONFLICT'});
    const args={nodeId:a,expectedRevision:3,targetRevision:1,requestId:randomUUID()};
    const restored=await run('planning.node.restore',args);assert.deepEqual(await run('planning.node.restore',args),restored);
    assert.equal(restored.node.content,'旧正文😀');assert.equal(restored.node.title,'旧标题');assert.equal(restored.node.revision,4);
    assert.deepEqual(restored.node.position,{x:700,y:600});assert.equal(restored.node.parentId,b);assert.equal(restored.node.groupId,null);
    assert.equal((await run('planning.get',{nodeId:b})).node.content,'同批更新，恢复 A 不应撤销 B');
    assert.equal((await run('planning.get',{nodeId:a})).edges.length,1);
    assert.equal((await run('planning.node.history',{nodeId:a})).total,4);
    const reopened=new Store(root);const body=await reopened.dispatch('planning.node.history',{novelId:(await run('novel.list'))[0].id,nodeId:a,revision:2,includeContent:true});
    assert.equal(body.items[0].content,'新正文😀');
    assert.equal((await run('planning.groups')).find(group=>group.id===g).name,'开篇');
  });
}

// cleanup
{
  async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'cuigengji-cleanup-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),actor={kind:'human',sessionId:'cleanup-author'};
    const novel=await store.dispatch('novel.create',{title:'合成的雨城故事'},actor);
    await store.dispatch('historyPolicy.set',{coalesceMinutes:0,maxVersions:50},actor);
    const run=(action,args={})=>store.dispatch(action,{novelId:novel.id,...args},actor);
    const chapter=await run('chapter.create',{title:'雨中来信',content:'第一版的信。',requestId:'chapter-create-once'});
    for(let revision=1;revision<5;revision++)await run('chapter.update',{chapterId:chapter.id,expectedRevision:revision,content:`第 ${revision+1} 版的信。`});
    const preview=selection=>run('cleanup.preview',selection);
    const clean=async selection=>{const p=await preview(selection);return run('cleanup.apply',{...selection,token:p.token,confirm:true,requestId:randomUUID()});};
    return {root,store,novel,actor,run,chapter,preview,clean};
  }

  test('chapter history keeps current and referenced versions, supports selected/keep/date, and survives restart',async t=>{
    const {root,novel,run,chapter,preview,clean}=await fixture(t);
    const selection={scope:'chapter-history',entityId:chapter.id,filter:{mode:'selected',revisions:[1,3,5]}};
    const p=await preview(selection);assert.equal(p.count,2);assert.equal(p.protectedCount,1);
    assert.equal(p.rows.find(r=>r.revision===5).reason,'当前版本');
    const done=await clean(selection);assert.deepEqual(done,{deleted:2});
    await assert.rejects(stat(join(root,'backups','cleanup')),{code:'ENOENT'});
    const fresh=new Store(root),history=await fresh.dispatch('chapter.history',{novelId:novel.id,chapterId:chapter.id});
    assert.deepEqual(history.map(v=>v.revision),[2,4,5]);
    assert.equal((await run('chapter.get',{chapterId:chapter.id})).revision,5);
    assert.equal((await preview({...selection,filter:{mode:'keep',count:2}})).count,1);
    const before=await preview({...selection,filter:{mode:'before',date:'9999-01-01'}});assert.equal(before.count,2);
    for(const date of ['2026-02-30','bad','2026-11-31'])await assert.rejects(preview({...selection,filter:{mode:'before',date}}),{code:'INVALID_INPUT'});
    await assert.rejects(preview({...selection,filter:{mode:'keep',count:0}}),{code:'INVALID_INPUT'});
  });

  test('permanent chapter deletion removes body and history without a backup; retries cannot resurrect it',async t=>{
    const {root,store,novel,actor,run,chapter,clean}=await fixture(t);
    const gone=await run('chapter.create',{title:'删除的支线',content:'仍在回收站的内容',requestId:'trash-create-once'});
    await run('chapter.delete',{chapterId:gone.id,expectedRevision:1,confirm:true});
    const lib=JSON.parse(await readFile(join(root,'library.json'),'utf8')),base=join(root,'novels',lib.directories[novel.id]);
    const oldIndex=JSON.parse(await readFile(join(base,'chapters','index.json'),'utf8'));
    const selection={scope:'chapter-trash',ids:[gone.id]};
    const p=await run('cleanup.preview',selection),args={...selection,token:p.token,confirm:true,requestId:'trash-clean-once'};
    const done=await run('cleanup.apply',args);assert.equal(done.deleted,1);
    assert.deepEqual(await run('cleanup.apply',args),done);
    await assert.rejects(stat(join(root,'backups','cleanup')),{code:'ENOENT'});
    await assert.rejects(stat(join(base,'chapters',oldIndex[gone.id].file)),{code:'ENOENT'});
    const historyFiles=await readdir(join(base,'history','chapters'));assert.equal(historyFiles.length,1);
    assert.equal((await run('chapter.get',{chapterId:chapter.id})).revision,5);
    // Delayed create retries cannot silently resurrect permanently deleted data.
    await assert.rejects(run('chapter.create',{title:'删除的支线',content:'仍在回收站的内容',requestId:'trash-create-once'}),{code:'REQUEST_EXPIRED'});
    const fresh=new Store(root);assert.equal((await fresh.dispatch('chapter.list',{novelId:novel.id,includeDeleted:true},actor)).length,1);
    await assert.rejects(clean({scope:'chapter-trash',ids:[chapter.id]}),{code:'CONFLICT'});
  });

  test('human confirmation, request identity and a valid preview are required; stale backup promises are rejected',async t=>{
    const {store,novel,run,chapter,preview}=await fixture(t);
    for(const action of ['cleanup.preview','cleanup.apply']){
      assert.ok(HUMAN_ACTIONS.includes(action));assert.ok(!Object.values(TOOL_ACTIONS).flat().includes(action));
      await assert.rejects(store.dispatch(action,{novelId:novel.id},{kind:'agent',sessionId:'agent'}),{code:'HUMAN_REQUIRED'});
    }
    const selection={scope:'chapter-history',entityId:chapter.id,filter:{mode:'selected',revisions:[1]}},p=await preview(selection);
    assert.ok(!HUMAN_ACTIONS.includes('cleanup.backup'));
    for(const missing of ['confirm','requestId']){
      const args={...selection,token:p.token,confirm:true,requestId:randomUUID()};delete args[missing];
      await assert.rejects(run('cleanup.apply',args),{code:'CONFIRM_REQUIRED'});
    }
    await assert.rejects(run('cleanup.apply',{...selection,token:p.token,confirm:true,backup:true,requestId:randomUUID()}),{code:'INVALID_INPUT'});
    await assert.rejects(run('cleanup.apply',{...selection,token:'wrong',confirm:true,requestId:randomUUID()}),{code:'CONFLICT'});
    assert.equal((await run('chapter.history',{chapterId:chapter.id})).length,5);
  });

  test('interrupted cleanup commit recovers deletion and cached result without preserving a backup',async t=>{
    const {root,novel,store,run,chapter,actor,preview}=await fixture(t);
    const selection={scope:'chapter-history',entityId:chapter.id,filter:{mode:'keep',count:1}},p=await preview(selection);
    const args={novelId:novel.id,...selection,token:p.token,confirm:true,requestId:'interrupted-cleanup'};
    const applyEntry=store.transaction.applyEntry.bind(store.transaction);let count=0;
    store.transaction.applyEntry=async(...args)=>{await applyEntry(...args);if(++count===1)throw Error('模拟清理中断');};
    await assert.rejects(run('cleanup.apply',args),/模拟清理中断/);
    const recovered=new Store(root),result=await recovered.dispatch('cleanup.apply',args,actor);assert.equal(result.deleted,4);
    assert.deepEqual((await recovered.dispatch('chapter.history',{novelId:novel.id,chapterId:chapter.id})).map(v=>v.revision),[5]);
    await assert.rejects(stat(join(root,'backups','cleanup')),{code:'ENOENT'});
    await assert.rejects(stat(join(root,'transaction.pending.json')),{code:'ENOENT'});
  });

  test('variable anchors protect historical prose and clearing histories does not change writing counters',async t=>{
    const {run,chapter,clean,preview}=await fixture(t);
    await run('variables.configure',{baseRevision:0,enabled:true});
    await run('variables.patch',{baseRevision:1,anchor:{kind:'chapter',chapterId:chapter.id,chapterRevision:5,position:'end'},operations:[{op:'set',path:'/等级',value:2}],requestId:randomUUID()});
    await run('chapter.update',{chapterId:chapter.id,expectedRevision:5,content:'第六版，角色发生了变化。'});
    const selection={scope:'chapter-history',entityId:chapter.id,filter:{mode:'selected',revisions:[1,5]}};
    const p=await preview(selection);assert.equal(p.count,1);assert.equal(p.protectedCount,1);assert.equal(p.rows.find(r=>r.revision===5).references[0].kind,'variables');
    const before=await run('activity.today');await clean(selection);
    assert.deepEqual(await run('activity.today'),before);
    assert.deepEqual((await run('chapter.history',{chapterId:chapter.id})).map(v=>v.revision),[2,3,4,5,6]);
  });
}

// history policy
{
  const human = {kind:'human',sessionId:'author'};

  const agent = {kind:'agent',sessionId:'writer'};

  async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(),'cuigengji-version-policy-'));
    t.after(() => rm(root,{recursive:true,force:true}));
    const store = new Store(root);
    const {id:novelId} = await store.dispatch('novel.create',{title:'潮汛簿'},human);
    const run = (action,args={},actor=human) => store.dispatch(action,{novelId,...args},actor);
    const {id:chapterId} = await run('chapter.create',{title:'江月照船',content:'旧稿'});
    const {id:nodeId} = await run('graph.create',{type:'character_card',name:'林清砚'});
    const update = (revision,content,actor,extra={}) => run('chapter.update',{chapterId,expectedRevision:revision,content,...extra},actor);
    const card = (revision,content,actor) => run('graph.update',{nodeId,expectedRevision:revision,content},actor);
    const plan = operations => run('planning.apply',{operations,requestId:randomUUID()});
    return {root,novelId,run,chapterId,nodeId,update,card,plan};
  }

  test('chapter coalescing advances CAS, preserves historical chapter references, and respects pin, milestone and AI boundaries',async t=>{
    const {run,chapterId,nodeId,update,plan}=await fixture(t);
    const history=()=>run('chapter.history',{chapterId,includeContent:true});
    await update(1,'第二稿');
    await update(2,'第三稿',human,{requestId:'save-retry'});
    assert.equal((await update(2,'第三稿',human,{requestId:'save-retry'})).revision,3);
    await assert.rejects(update(2,'冲突'),{code:'CONFLICT'});
    assert.deepEqual((await history()).map(version=>version.revision),[1,3]);
    await run('graph.update',{nodeId,expectedRevision:1,status:'stale',sources:[{chapterId,revision:3}]});
    await run('graph.update',{nodeId,expectedRevision:2,sources:[],milestone:true});
    await update(3,'设定旧快照保护第三稿');
    const {mapping}=await plan([{op:'node.create',ref:'scene',value:{title:'潮落',chapterRefs:[{chapterId,revision:4}]}}]);
    await plan([{op:'node.update',id:mapping.scene,expectedRevision:1,value:{chapterRefs:[]}}]);
    await update(4,'规划旧快照保护第四稿');
    await run('chapter.version.pin',{chapterId,revision:5,pinned:true});
    await update(5,'固定后一笔');
    await run('chapter.update',{chapterId,expectedRevision:6,milestone:true});
    await update(7,'里程碑后一笔');
    await update(8,'AI 的修订',agent);
    await update(9,'人工接手');
    await update(10,'人工续写');
    assert.deepEqual((await history()).map(version=>version.revision),[1,3,4,5,6,7,8,9,11]);
    const selection={scope:'chapter-history',entityId:chapterId,filter:{mode:'selected',revisions:[5,7]}};
    const preview=await run('cleanup.preview',selection);
    assert.equal(preview.protectedCount,2);
    assert.equal(preview.rows.find(row=>row.revision===5).reason,'已固定');
    await run('chapter.version.pin',{chapterId,revision:5,pinned:false});
    assert.equal((await run('cleanup.preview',selection)).count,1);
  });
}

// memory history
{
  async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'cg-memory-timeline-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),human={kind:'human',sessionId:'history'},agent={kind:'agent',sessionId:'history'};
    const novel=await store.dispatch('novel.create',{title:'独立历史测试'},human);
    await store.dispatch('binding.set',{novelId:novel.id},human);
    const run=(action,args={},actor=human)=>store.dispatch(action,{novelId:novel.id,...args},actor);
    const node=await run('graph.create',{name:'测试人物',type:'character_card',summary:'初始摘要',content:'最初的正文。'});
    return {root,store,human,agent,novel,node,run};
  }

  test('history returns one requested body, classifies semantic changes and preserves every saved revision',async t=>{
    const {run,node,agent}=await fixture(t);
    await run('graph.update',{nodeId:node.id,expectedRevision:1,content:'第二版正文。',reason:'作者调整动机'});
    await run('graph.layout',{positions:[{nodeId:node.id,expectedRevision:2,position:{x:-240,y:180}}]});
    const group=await run('graph.group.create',{name:'调查组'});
    await run('graph.move',{groupId:group.id,members:[{id:node.id,expectedRevision:3}]});
    await run('graph.update',{nodeId:node.id,expectedRevision:4,summary:'AI 补充摘要',content:'第三版正文。'},agent);
    const summaries=await run('graph.history',{nodeId:node.id});
    assert.deepEqual(summaries.map(v=>[v.revision,v.kind]),[[1,'baseline'],[2,'content'],[3,'layout'],[4,'organization'],[5,'content']]);
    assert.deepEqual(summaries[4].changedFields,['summary','content']);assert.equal(summaries[4].actor.kind,'agent');
    assert.ok(summaries.every(v=>!('content' in v)));assert.equal(summaries[4].previousRevision,4);
    for(const [revision,content] of [[1,'最初的正文。'],[2,'第二版正文。'],[3,'第二版正文。'],[4,'第二版正文。'],[5,'第三版正文。']]){
      const selected=await run('graph.history',{nodeId:node.id,revision,includeContent:true});
      assert.equal(selected.length,1);assert.equal(selected[0].revision,revision);assert.equal(selected[0].content,content);
    }
    assert.equal((await run('graph.history',{nodeId:node.id,revision:2})).length,1);
    await assert.rejects(run('graph.history',{nodeId:node.id,includeContent:true}),{code:'INVALID_INPUT'});
    for(const revision of [0,-1,1.2,'2',null])await assert.rejects(run('graph.history',{nodeId:node.id,revision,includeContent:true}),{code:'INVALID_INPUT'});
    await assert.rejects(run('graph.history',{nodeId:node.id,revision:99,includeContent:true}),{code:'NOT_FOUND'});
    await assert.rejects(run('graph.restore',{nodeId:node.id,expectedRevision:4,targetRevision:1}),{code:'CONFLICT'});
    const requestId=randomUUID(),restored=await run('graph.restore',{nodeId:node.id,expectedRevision:5,targetRevision:1,requestId});
    assert.equal(restored.content,'最初的正文。');assert.equal(restored.revision,6);
    assert.deepEqual(await run('graph.restore',{nodeId:node.id,expectedRevision:5,targetRevision:1,requestId}),restored);
    assert.deepEqual((await run('graph.history',{nodeId:node.id})).map(v=>v.revision),[1,2,3,4,5,6]);
    assert.equal((await run('graph.history',{nodeId:node.id,revision:5,includeContent:true}))[0].content,'第三版正文。');
  });

  test('restoring an old setting preserves status and evidence',async t=>{
    const {run}=await fixture(t);
    const chapter=await run('chapter.create',{title:'证据',content:'原文。'});
    const setting=await run('graph.create',{type:'world_entry',name:'曾经有效的设定',content:'旧结论。',status:'active',sources:[{chapterId:chapter.id,revision:1}]});
    await run('chapter.update',{chapterId:chapter.id,expectedRevision:1,content:'已改变的正文。'});
    const current=await run('graph.get',{nodeId:setting.id});
    const restored=await run('graph.restore',{nodeId:setting.id,expectedRevision:current.revision,targetRevision:1});
    assert.equal(restored.status,'active');assert.equal(restored.sources[0].revision,1);assert.equal(restored.content,'旧结论。');
  });
}
