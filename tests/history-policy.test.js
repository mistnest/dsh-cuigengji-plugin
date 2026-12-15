import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../src/composition/store.ts';
import {saveVersion} from '../src/modules/workspace/cleanup/policy.ts';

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

test('coalescing uses the most recent timestamp and same human session',()=>{
  const version = (revision,minute,sessionId='a') => ({revision, timestamp:new Date(minute*60_000).toISOString(),
    actor:{kind:'human',sessionId},humanEdit:true});
  let history = [version(1,0)];
  for(const next of [version(2,1),version(3,5),version(4,11),version(5,12,'b')])
    history=saveVersion(history,next,{coalesceMinutes:5,maxVersions:0});
  assert.deepEqual(history.map(item=>item.revision),[1,3,4,5]);
  assert.equal(history[1].editedSince,version(2,1).timestamp);
  assert.equal(history[1].coalescedCount,2);
  const workbench = (revision,session) => ({...version(revision,12,session),workbenchEdit:true});
  history=saveVersion(history,workbench(6,'c'),{coalesceMinutes:5,maxVersions:0});
  history=saveVersion(history,workbench(7,'d'),{coalesceMinutes:5,maxVersions:0});
  assert.equal(history.at(-1).coalescedCount,2);
});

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

test('setting histories coalesce and keep the restore and milestone boundaries',async t=>{
  const {run,nodeId,card}=await fixture(t);
  await card(1,'拿起潮铃');
  await card(2,'收起潮铃');
  await run('graph.update',{nodeId,expectedRevision:3,milestone:true});
  await card(4,'听见船桨');
  await run('graph.restore',{nodeId,expectedRevision:5,targetRevision:3});
  await card(6,'渡船离岸');
  const history=await run('graph.history',{nodeId});
  assert.deepEqual(history.map(version=>version.revision),[1,3,4,5,6,7]);
  assert.equal(history[1].coalescedCount,2);
  assert.equal(history[2].milestone,true);
  await assert.rejects(run('graph.version.pin',{nodeId,revision:3,pinned:true},agent),{code:'HUMAN_REQUIRED'});
});

test('partial policy updates preserve the default and existing coalescing window across restarts',async t=>{
  const {root,run,chapterId,update}=await fixture(t);
  assert.deepEqual(await run('historyPolicy.set',{maxVersions:30}),{coalesceMinutes:5,maxVersions:30});
  await update(1,'第一次编辑');
  await update(2,'继续编辑');
  assert.deepEqual((await run('chapter.history',{chapterId})).map(version=>version.revision),[1,3]);
  assert.deepEqual(await run('historyPolicy.set',{coalesceMinutes:10}),{coalesceMinutes:10,maxVersions:30});
  assert.deepEqual(await run('historyPolicy.set',{maxVersions:0}),{coalesceMinutes:10,maxVersions:0});
  await assert.rejects(run('historyPolicy.set',{maxVersions:null}),{code:'INVALID_INPUT'});
  assert.deepEqual(await new Store(root).dispatch('settings.get'),{coalesceMinutes:10,maxVersions:0});
});

test('configured limits retain protected chapter and setting snapshots and the current planning revert',async t=>{
  const {root,run,chapterId,nodeId,update,card,plan}=await fixture(t);
  assert.deepEqual(await run('settings.get'),{coalesceMinutes:5,maxVersions:50});
  await run('historyPolicy.set',{coalesceMinutes:0,maxVersions:30});
  assert.deepEqual(await new Store(root).dispatch('settings.get'),{coalesceMinutes:0,maxVersions:30});
  assert.equal(JSON.parse(await readFile(join(root,'library.json'),'utf8')).storageVersion,5);
  const {mapping}=await plan([{op:'node.create',ref:'scene',value:{title:'潮落'}}]);
  let latest;
  for(let revision=1;revision<34;revision++){
    const actor=revision===3?agent:human;
    await update(revision,'稿件 '+revision,actor);
    await card(revision,'设定 '+revision,actor);
    latest=await plan([{op:'node.update',id:mapping.scene,expectedRevision:revision,value:{content:'规划 '+revision}}]);
    if(revision===1){
      await run('chapter.version.pin',{chapterId,revision:2,pinned:true});
      await run('graph.version.pin',{nodeId,revision:2,pinned:true});
    }
    if(revision===2)await run('graph.create',{type:'world_entry',name:'旧潮汛',status:'retired',sources:[{chapterId,revision:3}]});
  }
  for(const history of [await run('chapter.history',{chapterId}),await run('graph.history',{nodeId})]){
    assert.equal(history.length,30);
    for(const revision of [1,2,3,4,34])assert.ok(history.some(version=>version.revision===revision));
    assert.ok(!history.some(version=>version.revision===5));
  }
  const preview=await run('cleanup.preview',{scope:'memory-history',entityId:nodeId,filter:{mode:'selected',revisions:[2]}});
  assert.equal(preview.count,0);
  assert.equal(preview.rows.find(row=>row.revision===2).reason,'已固定');
  const history=await run('planning.node.history',{nodeId:mapping.scene,limit:50});
  assert.equal(history.total,30);
  assert.ok(history.items.some(version=>version.revision===1));
  await run('planning.revert',{transactionId:latest.transactionId,requestId:randomUUID()});
  assert.equal((await run('planning.get',{nodeId:mapping.scene})).node.content,'规划 32');
});
