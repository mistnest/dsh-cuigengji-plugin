import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {Store} from '../src/composition/store.ts';
import {changesProse, MEMORY_ACTIONS} from '../src/modules/access/catalog/actions.ts';

// commit batch
{
  const actor={kind:'agent',sessionId:'batch-writer'};

  const ref=$ref=>({$ref});

  const item=(action,args,ref)=>({action,args,...ref?{ref}:{}});

  const create=(title='一',content='渡口见。')=>item('chapter.create',{title,content},'chapter');

  const setting=(name='小雪')=>item('graph.create',{type:'character_card',name,sources:[{chapterId:ref('chapter')}]},'friend');

  const plan=operations=>item('planning.apply',{operations});

  async function fingerprint(root){
    const files=await readdir(root,{recursive:true,withFileTypes:true});
    return Promise.all(files.filter(f=>f.isFile()).sort((a,b)=>a.name.localeCompare(b.name)).map(async file=>{
      const path=join(file.parentPath,file.name);
      return [path.slice(root.length),createHash('sha256').update(await readFile(path)).digest('hex')];
    }));
  }

  async function setup(t){
    const root=await mkdtemp(join(tmpdir(),'cg-commit-batch-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root);
    const {id:novelId}=await store.dispatch('novel.create',{title:'灯船'},actor);
    const run=(action,args={})=>store.dispatch(action,{novelId,...args},actor);
    const batch=(items,requestId=randomUUID())=>run('context.commitBatch',{requestId,items});
    return {root,store,novelId,run,batch};
  }

  test('a cross-module batch commits once and replays from a compact, stable receipt',async t=>{
    const {root,store,novelId,run,batch}=await setup(t);
    const folder=await run('graph.group.create',{name:'船员'});
    const memory=await run('creativeMemory.read');
    const input=[create(),setting(),item('graph.create',{name:'灯船',type:'world_entry',groupId:folder.id},'ship'),
      item('graph.move',{groupId:folder.id,members:[{id:ref('friend')}]}),
      item('edge.create',{from:ref('friend'),to:ref('ship'),name:'在船上'},'edge'),
      item('edge.update',{edgeId:ref('edge'),summary:'掌灯'}),
      plan([{op:'node.create',ref:'event',value:{title:'初见',status:'written',memoryRefs:[ref('friend')],chapterRefs:[{chapterId:ref('chapter')}]}}]),
      item('creativeMemory.update',{append:'只跟随小雪的视角。',expectedRevision:memory.revision,expectedHash:memory.contentHash}),
      item('annotation.create',{chapterId:ref('chapter'),start:0,end:2,quote:'渡口',content:'地点要更具体。'},'note')];
    assert.equal(changesProse('context.commitBatch',{items:input}),true);
    assert.equal(changesProse('context.commitBatch',{items:input.slice(1)}),false);
    assert.equal(changesProse('context.commitBatch',{items:[item('chapter.update',{title:'仅改标题'})]}),false);
    let saves=0;
    const save=store.save.bind(store);store.save=(...args)=>{saves++;return save(...args);};
    const oldCount=(await readdir(join(root,'runtime','requests')).catch(()=>[])).length;
    const receipt=await batch(input,'initial');
    assert.equal(saves,1);
    const [chapter,friend,ship,,edge,,scene,,,]=receipt.items;
    assert.equal(receipt.novelId,novelId);
    assert.equal(receipt.items.length,input.length);
    assert.equal((await run('graph.get',{nodeId:friend.id})).groupId,folder.id);
    assert.equal((await run('edge.get',{edgeId:edge.id})).summary,'掌灯');
    assert.equal((await run('graph.get',{nodeId:friend.id})).sources[0].chapterId,chapter.id);
    assert.deepEqual((await run('planning.get',{nodeId:scene.mapping.event})).node.memoryRefs,[friend.id]);
    assert.equal((await run('annotation.list',{chapterId:chapter.id})).items[0].id,receipt.items.at(-1).id);
    assert.equal((await run('creativeMemory.read',{full:true})).content,'只跟随小雪的视角。');
    assert.equal((await readdir(join(root,'runtime','requests'))).length-oldCount,1);
    assert.equal(receipt.items[2].id,ship.id);
    assert.doesNotMatch(JSON.stringify(receipt),/地点要更具体|渡口见|只跟随/);
    const before=await fingerprint(root);
    const reordered=input.map(({action,args,ref})=>({...ref?{ref}:{},args:Object.fromEntries(Object.entries(args).reverse()),action}));
    assert.deepEqual(await batch(reordered,'initial'),receipt);assert.equal(saves,1);
    assert.deepEqual(await fingerprint(root),before);
    const today=await run('activity.today');
    assert.equal(today.stats.proseAdded,4);assert.equal(today.stats.chaptersTouched,1);
    await assert.rejects(batch([create('改名')],'initial'),{code:'REQUEST_ID_REUSED'});
    assert.equal(MEMORY_ACTIONS.includes('context.commitBatch'),false);
  });

  test('multi-patch edits bind one new revision and conflicts roll back earlier batch members',async t=>{
    const {root,run,batch}=await setup(t);
    const {id:chapterId}=await run('chapter.create',{title:'港口',content:'甲乙丙aaa'});
    const edit=patches=>item('chapter.update',{chapterId,expectedRevision:1,patches},'chapter');
    const replace=(oldText,newText='')=>({oldText,newText});
    const update=edit([replace('乙','甲'),replace('甲','新乙'),replace('丙')]);
    assert.equal(changesProse('chapter.update',update.args),true);
    assert.equal(changesProse('context.commitBatch',{items:[update]}),true);
    const before=await fingerprint(root);
    for(const invalid of ['aa','甲乙','不存在']){
      const failed=edit([replace('甲','替换'),replace(invalid)]);
      await assert.rejects(batch([create('撤销','作废'),{...failed,ref:'failed'}],'retry-patches'),
        e=>e.code==='PATCH_CONFLICT' && e.details.index===1 && e.message.includes('patches[1]'));
      assert.deepEqual(await fingerprint(root),before);
    }
    const input=[update,setting()];
    const result=await batch(input,'retry-patches');
    assert.deepEqual(await batch(input,'retry-patches'),result);
    assert.equal(result.items[0].revision,2);
    assert.equal((await run('chapter.get',{chapterId})).content,'新乙甲aaa');
    assert.equal((await run('graph.get',{nodeId:result.items[1].id})).sources[0].revision,2);
    assert.equal((await run('chapter.history',{chapterId})).length,2);
  });

  test('late CAS and patch failures discard every staged byte, activity and receipt, with the failing item identified',async t=>{
    const {root,run,batch}=await setup(t);
    const chapter=await run('chapter.create',{title:'已有',content:'只说一遍'});
    const before=await fingerprint(root);
    for(const [args,code] of [[{expectedRevision:99,append:'错版'},'CONFLICT'],[{expectedRevision:1,patch:{oldText:'找不到',newText:'替换'}},'PATCH_CONFLICT']]){
      const items=[create(),setting(),plan([{op:'node.create',value:{title:'作废'}}]),item('chapter.update',{chapterId:chapter.id,...args},'bad')];
      await assert.rejects(batch(items,'retry'),e=>e.code===code&&e.details.index===3&&e.details.ref==='bad'&&e.details.action==='chapter.update');
      assert.deepEqual(await fingerprint(root),before);
    }
    await batch([create()],'retry');assert.equal((await run('chapter.list')).length,2);
  });

  test('rejects nested, destructive, untyped, forward and duplicate references and over-budget inputs',async t=>{
    const {root,batch}=await setup(t),before=await fingerprint(root);
    for(const items of [
      [item('context.commitBatch',{items:[create()]})],[item('chapter.delete',{confirm:true})],
      [item('graph.create',{type:'world_entry',name:'越界',novelId:'wrong'})],
      [item('chapter.create',{title:'错',actor:'human'})],[item('chapter.create',{title:'错',requestId:'other'})],
      [plan([{op:'node.delete',id:'x'}])],Array.from({length:21},()=>create()),[],
    ])await assert.rejects(batch(items),{code:'INVALID_INPUT'});
    await assert.rejects(batch([create(),create()]),{code:'INVALID_REFERENCE'});
    await assert.rejects(batch([setting(),create()]),{code:'INVALID_REFERENCE'});
    await assert.rejects(batch([create(),item('graph.update',{nodeId:ref('chapter'),summary:'错引用'})]),{code:'INVALID_REFERENCE'});
    await assert.rejects(batch([create('大','字'.repeat(350000))]),{code:'BATCH_TOO_LARGE'});
    const many=Array.from({length:51},()=>({op:'node.create',value:{title:'故事'}}));
    await assert.rejects(batch([plan(many),plan(many)]),{code:'BATCH_TOO_LARGE'});
    assert.deepEqual(await fingerprint(root),before);
  });

  test('batch protects a version referenced by a later edit before human history coalescing',async t=>{
    const {store,novelId}=await setup(t);
    const human={kind:'human',sessionId:'workbench',workbench:true};
    const run=(action,args)=>store.dispatch(action,{novelId,...args},human);
    const chapter=await run('chapter.create',{title:'小港',content:'旧稿'});
    const chapterId=chapter.id;
    await run('chapter.update',{chapterId,expectedRevision:1,append:'第二稿'});
    const {items}=await run('context.commitBatch',{requestId:'keep-sources',items:[
      item('chapter.update',{chapterId,expectedRevision:2,append:'第三稿'},'v3'),
      item('chapter.update',{chapterId:ref('v3'),append:'第四稿'}),
      item('graph.create',{name:'原因',type:'world_entry',sources:[{chapterId,revision:2},{chapterId:ref('v3')}]})
    ]});
    assert.deepEqual((await run('chapter.history',{chapterId})).map(v=>v.revision),[1,2,3,4]);
    assert.deepEqual((await run('graph.get',{nodeId:items[2].id})).sources.map(v=>v.revision),[2,3]);
  });

  test('a ref can chain chapter, card, planning and annotation updates without changing unrelated records',async t=>{
    const {run,batch}=await setup(t);
    const existing=await run('chapter.create',{title:'旧章',content:'没有改变'});
    const input=[create(),setting(),item('graph.updateMany',{updates:[{nodeId:ref('friend'),summary:'船客'}]}),
      item('annotation.create',{chapterId:ref('chapter'),start:0,end:2,quote:'渡口',content:'换个地方'},'a'),
      item('annotation.update',{chapterId:ref('chapter'),annotationId:ref('a'),content:'改为桥头'},'reply'),
      item('chapter.update',{chapterId:ref('chapter'),content:'桥头见。'},'revision'),
      item('annotation.resolve',{chapterId:ref('chapter'),annotationId:ref('reply')}),
      item('planning.apply',{operations:[{op:'node.create',value:{title:'会合'}}]},'plan'),
      plan([{op:'node.update',id:ref('plan'),value:{status:'written',chapterRefs:[{chapterId:ref('revision')}]}}])];
    const {items}=await batch(input);
    assert.equal((await run('chapter.get',{chapterId:existing.id})).content,'没有改变');
    assert.equal((await run('graph.get',{nodeId:items[1].id})).summary,'船客');
    assert.equal((await run('planning.get',{nodeId:items[7].id})).node.chapterRefs[0].revision,2);
    assert.equal((await run('annotation.list',{status:'resolved'})).items[0].revision,3);
    assert.equal((await run('annotation.list',{status:'resolved'})).items[0].anchorStatus,'orphaned');
  });
}
