import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/composition/store.ts';
import {bookPath} from '../src/modules/library/records/project-layout.ts';
import {folderObjects} from '../src/modules/workspace/cards/canvas/folders.ts';
import {arrangeFolders} from '../src/modules/workspace/cards/canvas/folder-layout.ts';
import {foldProjection, objectBox, inside} from '../src/modules/workspace/cards/canvas/model.ts';
import {imageGalleryKey} from '../src/modules/workspace/cards/image-types.ts';
import {storageSnapshot} from './helpers/storage-snapshot.js';
import {randomUUID} from 'node:crypto';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';
import {TransferService} from '../src/modules/library/archives/transfer-service.ts';
import {groupTrail} from '../src/modules/workspace/cards/directory/groups.ts';

// canvas workspaces
{
  async function fixture(t){
   const root=await mkdtemp(join(tmpdir(),'cg-canvas-workspaces-'));t.after(()=>rm(root,{recursive:true,force:true}));
   const store=new Store(root),actor={kind:'human',sessionId:'canvas-workspaces'};
   const novel=await store.dispatch('novel.create',{title:'画布隔离合成作品'},actor);
   const run=(action,args={})=>store.dispatch(action,{novelId:novel.id,requestId:crypto.randomUUID(),...args},actor);
   const apply=operations=>run('planning.apply',{operations});
   const indexes=async()=>{const library=JSON.parse(await readFile(join(root,'library.json'),'utf8'));const base=join(root,bookPath(novel.id,library.directories));return {base,planning:JSON.parse(await readFile(join(base,'planning/index.json'),'utf8').catch(e=>{if(e.code==='ENOENT')return 'null';throw e;})),memory:JSON.parse(await readFile(join(base,'settings/index.json'),'utf8'))};};
   return {root,store,novel,actor,run,apply,indexes};
  }

  test('folder creation and mixed card/folder layout validate every revision before committing',async t=>{
   const {run,store}=await fixture(t),a=await run('graph.create',{type:'world_entry',name:'甲',content:'甲原文'}),b=await run('graph.create',{type:'world_entry',name:'乙',content:'乙原文'});
   const before=await store.load();
   await assert.rejects(run('graph.group.create',{name:'不应留下',members:[{id:a.id,expectedRevision:1},{id:b.id,expectedRevision:9}]}),{code:'CONFLICT'});
   assert.deepEqual(await store.load(),before);
   const g=await run('graph.group.create',{name:'收纳',members:[{id:a.id,expectedRevision:1},{id:b.id,expectedRevision:1}]}),grouped=await store.load();
   await assert.rejects(run('graph.layout',{positions:[{nodeId:a.id,expectedRevision:2,position:{x:700,y:500}}],folders:[{groupId:g.id,expectedRevision:9,position:{x:0,y:0}}]}),{code:'CONFLICT'});
   assert.deepEqual(await store.load(),grouped);
   await run('graph.layout',{positions:[{nodeId:a.id,expectedRevision:2,position:{x:700,y:500}}],folders:[{groupId:g.id,expectedRevision:1,position:{x:0,y:0}}]});
   assert.equal((await run('graph.get',{nodeId:a.id})).content,'甲原文');assert.equal((await run('graph.history',{nodeId:b.id,revision:2,includeContent:true}))[0].content,'乙原文');
   const empty=await run('graph.group.create',{name:'空文件夹'});await run('graph.group.update',{groupId:empty.id,expectedRevision:1,position:{x:-700,y:90}});
   assert.deepEqual((await run('graph.groups')).find(g=>g.id===empty.id).position,{x:-700,y:90});
  });

  test('outer folder folding hides descendants and aggregates only true external edges; nested layout does not overlap siblings',async()=>{
   const groups=[{id:'outer',name:'阵营',revision:1},{id:'inner',name:'行动',parentId:'outer',revision:1},{id:'peer',name:'其他阵营',revision:1}];
   const nodes=[{id:'a',groupId:'inner',position:{x:100,y:100}},{id:'b',groupId:'inner',position:{x:500,y:100}},{id:'c',groupId:'outer',position:{x:100,y:500}},{id:'d',groupId:'peer',position:{x:1000,y:100}}];
   const edges=[{id:'ab',from:'a',to:'b'},{id:'ad',from:'a',to:'d'},{id:'bd',from:'b',to:'d'}];
   const folders=folderObjects(groups,nodes),view=foldProjection([...nodes,...folders],edges,['inner','outer']);
   assert.deepEqual(new Set(view.objects.map(n=>n.id)),new Set(['outer','peer','d']));
   assert.equal(view.owner.get('a'),'outer');assert.equal(view.owner.get('inner'),'outer');
   assert.equal(view.edges.length,1);assert.deepEqual(view.edges[0].originalIds,['ad','bd']);assert.equal(view.edges[0].from,'outer');
   const positions=await arrangeFolders(nodes,edges,groups),arranged=folderObjects(groups,nodes,positions),outer=objectBox(arranged.find(g=>g.id==='outer')),peer=objectBox(arranged.find(g=>g.id==='peer'));
   assert.ok(outer.x+outer.width<=peer.x||peer.x+peer.width<=outer.x||outer.y+outer.height<=peer.y||peer.y+peer.height<=outer.y);
   for(const n of nodes.filter(n=>n.groupId!=='peer'))assert.ok(inside(outer,objectBox(n,positions)));
   const folded=await arrangeFolders(nodes,edges,groups,['inner']);assert.equal(folded.b.x-folded.a.x,400);assert.equal(folded.b.y-folded.a.y,0);
  });
}

// card images
{
  const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cTKsAAAAASUVORK5CYII=';

  const file={name:'人物.png',data:pixel,thumbnail:{mimeType:'image/png',data:pixel}};

  const actor={kind:'human',sessionId:'image-author'};

  async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'cuigengji-images-'));t.after(()=>rm(root,{recursive:true,force:true}));
    class CountingStore extends Store{reads=[];async readText(path){this.reads.push(path);return super.readText(path);}}
    const store=new CountingStore(root),novel=await store.dispatch('novel.create',{title:'配图合成作品'},actor);
    const run=(action,args={})=>store.dispatch(action,{novelId:novel.id,...args},actor);
    const memory=await run('graph.create',{type:'character_card',name:'林岚',content:'最初的文字设定'});
    const plan=await run('planning.apply',{requestId:crypto.randomUUID(),operations:[{op:'node.create',ref:'a',value:{title:'夜访灯塔',position:{x:40,y:60}}}]});
    return {root,store,novel,run,memory,planning:plan.mapping.a};
  }

  test('gallery storage is independent, lazy, durable and does not enter ordinary AI reads',async t=>{
    const {store,root,novel,run,memory,planning}=await fixture(t),key=imageGalleryKey('memory',memory.id);
    const input={kind:'memory',nodeId:memory.id,expectedRevision:0,files:[file],requestId:'image-upload-once'};
    const gallery=await run('image.import',input);
    assert.equal(gallery.revision,1);assert.equal(gallery.images.length,1);assert.equal(gallery.images[0].data,undefined);
    assert.deepEqual(await run('image.import',input),gallery);
    await assert.rejects(run('image.import',{...input,requestId:'other'}),{code:'CONFLICT'});
    await run('image.import',{kind:'planning',nodeId:planning,expectedRevision:0,files:[{...file,name:'灯塔.png'}]});
    store.reads=[];
    assert.equal((await run('graph.get',{nodeId:memory.id})).revision,1);
    await run('graph.list');await run('planning.list');await run('planning.get',{nodeId:planning});
    assert(!store.reads.some(path=>path.includes('/images/')));
    store.reads=[];
    const index=await run('image.list',{kind:'memory',includeThumbnails:true});
    assert.equal(index.galleries[key].images[0].thumbnail.data,pixel);
    assert(!store.reads.some(path=>/\/images\/(?!index\.json)/.test(path)));
    const plain=await store.dispatch('image.list',{novelId:novel.id,includeThumbnails:true},{kind:'agent',sessionId:'image-reader'});
    assert(!JSON.stringify(plain).includes(pixel));
    store.reads=[];
    const image=await run('image.read',{kind:'memory',nodeId:memory.id,imageId:gallery.coverId});
    assert.equal(image.data,pixel);assert.equal(store.reads.filter(path=>/\/images\/(?!index\.json)/.test(path)).length,1);
    const data=await store.load();store.validate(data);
    const reloaded=new Store(root);assert.deepEqual((await reloaded.load()).novels[novel.id].cardImages,data.novels[novel.id].cardImages);
    await run('graph.update',{nodeId:memory.id,expectedRevision:1,content:'人工编辑后的正文'});
    await run('novel.update',{expectedRevision:(await run('novel.get')).revision,title:'改名后的配图作品'});
    assert.equal((await run('image.read',{kind:'memory',nodeId:memory.id,imageId:gallery.coverId})).data,pixel);
  });

  test('replace, cover and remove use gallery CAS without changing text history',async t=>{
    const {run,memory}=await fixture(t),args={kind:'memory',nodeId:memory.id};
    let gallery=await run('image.import',{...args,expectedRevision:0,files:[file,{...file,name:'服饰.png'}]});
    const second=gallery.images[1].id;
    gallery=await run('image.update',{...args,expectedRevision:1,coverId:second});assert.equal(gallery.coverId,second);
    gallery=await run('image.import',{...args,expectedRevision:2,replaceImageId:second,files:[{...file,name:'新服饰.png'}]});
    assert.equal(gallery.images.length,2);assert.notEqual(gallery.coverId,second);assert.equal(gallery.images[1].name,'新服饰.png');
    await assert.rejects(run('image.read',{...args,imageId:second}),{code:'NOT_FOUND'});
    gallery=await run('image.delete',{...args,expectedRevision:3,imageId:gallery.coverId});assert.equal(gallery.coverId,gallery.images[0].id);
    gallery=await run('image.delete',{...args,expectedRevision:4,imageId:gallery.coverId});assert.equal(gallery.coverId,null);assert.equal(gallery.images.length,0);
    assert.equal((await run('graph.get',{nodeId:memory.id})).revision,1);assert.equal((await run('graph.history',{nodeId:memory.id})).length,1);
    await assert.rejects(run('image.import',{...args,expectedRevision:5,files:[{name:'假图.png',data:Buffer.from('<script>invalid</script>').toString('base64')}]}),{code:'INVALID_IMAGE'});
    assert.equal((await run('image.list')).galleries[imageGalleryKey('memory',memory.id)].revision,5);
  });
}

// memory edit
{
  const actor={kind:'agent',sessionId:'setting-editor'};

  async function fixture(t,value={}) {
    const root=await mkdtemp(join(tmpdir(),'cuigengji-memory-edit-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),novel=await store.dispatch('novel.create',{title:'设定编辑测试'},actor);
    const run=(action,args={})=>store.dispatch(action,{novelId:novel.id,...args},actor);
    const folder=await run('graph.group.create',{name:'书铺'});
    const chapter=await run('chapter.create',{title:'初见',content:'她在书铺中翻阅旧账册。'});
    const card=await run('graph.create',{type:'character_card',name:'林舟',summary:'十八岁的书铺店主。',
      content:'她十八岁。她继承了母亲留下的书铺。她会炼丹。',aliases:['夜间店主'],groupId:folder.id,
      sources:[{chapterId:chapter.id,revision:chapter.revision}],position:{x:50,y:-80},...value});
    return {root,store,novel,run,folder,card};
  }

  test('one decision updates multiple cards atomically with per-card history, activity and one replayable receipt',async t=>{
    const {root,store,novel,card,run}=await fixture(t);
    const other=await run('graph.create',{type:'world_entry',name:'密信',content:'旧说法'});
    const args={requestId:'one-decision',reason:'统一密信设定',updates:[
      {nodeId:card.id,expectedRevision:1,patch:{oldText:'她十八岁。',newText:'她十九岁。'}},
      {nodeId:other.id,expectedRevision:1,content:'统一说法',summary:'已修订'},
    ]};
    const before=await storageSnapshot(root), activity=(await run('activity.today')).stats;
    for(const [extra,code] of [[{expectedRevision:9},'CONFLICT'],[{content:undefined,patch:{oldText:'缺失原文',newText:''}},'PATCH_CONFLICT']]){
      await assert.rejects(run('graph.updateMany',{...args,updates:[args.updates[0],{...args.updates[1],...extra}]}),
        err=>err.code===code && err.details.nodeId===other.id && err.details.currentRevision===1);
      assert.equal(await storageSnapshot(root),before);
    }
    await assert.rejects(run('graph.updateMany',{...args,updates:[args.updates[0],args.updates[0]]}),{code:'INVALID_INPUT'});
    const saved=await run('graph.updateMany',args);
    assert.deepEqual(saved.items.map(item=>[item.id,item.revision,item.changed]),[[card.id,2,true],[other.id,2,true]]);
    for(const {id} of saved.items)assert.deepEqual((await run('graph.history',{nodeId:id})).map(v=>[v.revision,v.reason]).at(-1),[2,args.reason]);
    assert.equal((await run('activity.today')).stats.settingsTouched,activity.settingsTouched+2);
    const after=await storageSnapshot(root);
    assert.deepEqual(await new Store(root).dispatch('graph.updateMany',{novelId:novel.id,...args},actor),saved);
    assert.equal(await storageSnapshot(root),after);
    await assert.rejects(run('graph.updateMany',{...args,reason:'不同请求'}),{code:'REQUEST_ID_REUSED'});
    await store.dispatch('graph.update',{novelId:novel.id,nodeId:other.id,expectedRevision:2,content:'作者刚刚改过'},
      {kind:'human',sessionId:'author'});
    const afterAuthor=await storageSnapshot(root);
    await assert.rejects(run('graph.updateMany',{requestId:'after-author',updates:[
      {nodeId:card.id,expectedRevision:2,summary:'再次统一'},
      {nodeId:other.id,expectedRevision:2,summary:'再次统一'},
    ]}),err=>err.code==='CONFLICT'&&err.details.nodeId===other.id&&err.details.currentRevision===3);
    assert.equal(await storageSnapshot(root),afterAuthor);
    assert.equal((await run('graph.get',{nodeId:other.id})).content,'作者刚刚改过');
  });

  test('whole-card deletion reports affected edges, hides current search results and preserves references and recoverable history',async t=>{
    const {run,card}=await fixture(t);
    const place=await run('graph.create',{type:'world_entry',name:'书铺',content:'独立资料。'});
    const related=await run('edge.create',{from:card.id,to:place.id,name:'经营'});
    const unrelated=await run('edge.create',{from:place.id,to:place.id,name:'沿用旧址'});
    const plan=await run('planning.apply',{requestId:'setting-delete-ref',operations:[{op:'node.create',ref:'scene',value:{title:'探访书铺',memoryRefs:[card.id,place.id]}}]});
    await assert.rejects(run('graph.delete',{nodeId:card.id,expectedRevision:1}),{code:'CONFIRM_REQUIRED'});
    const args={nodeId:card.id,expectedRevision:1,confirm:true,requestId:'delete-setting',reason:'作者撤去这张人物卡'};
    const result=await run('graph.delete',args);
    assert.equal(result.deleted,true);assert.equal(result.changed,true);assert.deepEqual(result.changedFields,['deleted']);assert.deepEqual(result.deletedEdgeIds,[related.id]);
    assert.deepEqual(await run('graph.delete',args),result);
    assert.deepEqual((await run('graph.list')).map(n=>n.id),[place.id]);
    assert.equal((await run('graph.list',{includeDeleted:true})).length,2);
    assert.deepEqual((await run('edge.list')).map(e=>e.id),[unrelated.id]);
    const detail=await run('planning.get',{nodeId:plan.mapping.scene});
    assert.deepEqual(detail.node.memoryRefs,[card.id,place.id]);assert.equal(detail.resources.items.find(item=>item.id===card.id).availability,'deleted');
    const deleted=await run('graph.get',{nodeId:card.id});assert.equal(deleted.deleted,true);assert.equal(deleted.content,card.content);
    const history=await run('graph.history',{nodeId:card.id});assert.equal(history.at(-1).reason,args.reason);
    const repeated=await run('graph.delete',{nodeId:card.id,expectedRevision:result.revision,confirm:true});
    assert.equal(repeated.changed,false);assert.equal(repeated.revision,result.revision);assert.deepEqual(repeated.deletedEdgeIds,[]);
    const restored=await run('graph.restore',{nodeId:card.id,expectedRevision:result.revision,targetRevision:1});
    assert.equal(restored.deleted,false);assert.equal(restored.content,card.content);assert.equal(restored.id,card.id);
    assert.equal((await run('edge.get',{edgeId:related.id})).deleted,true,'restoring a card does not silently recreate its old relationships');
  });
}

// nested groups
{
  async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'cuigengji-nested-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),actor={kind:'human',sessionId:'folder-author'},novel=await store.dispatch('novel.create',{title:'多层目录测试'},actor);
    const run=(action,args={})=>store.dispatch(action,{novelId:novel.id,...args},actor);
    const apply=operations=>run('planning.apply',{requestId:randomUUID(),operations});
    return {root,store,actor,novel,run,apply};
  }

  const json=async path=>JSON.parse(await readFile(path,'utf8'));

  async function settingIndex(root,novel){const library=await json(join(root,'library.json'));const base=join(root,'novels',library.directories[novel.id]);return {base,index:await json(join(base,'settings/index.json'))};}

  test('planning nested folders include descendants, reject cycles atomically, and dissolve/revert without changing story parents or links',async t=>{
    const {run,apply,store,root}=await fixture(t);
    const tx=await apply([
      {op:'group.create',ref:'root',value:{name:'第一卷'}},
      {op:'group.create',ref:'child',value:{name:'皇城篇',parentId:'root'}},
      {op:'group.create',ref:'leaf',value:{name:'各方布局',parentId:'child'}},
      {op:'node.create',ref:'a',value:{title:'卷目标',groupId:'root',content:'目标原文',position:{x:30,y:90}}},
      {op:'node.create',ref:'b',value:{title:'守方部署',groupId:'child',parentId:'a',content:'部署原文'}},
      {op:'node.create',ref:'c',value:{title:'第三方行动',groupId:'leaf',content:'行动原文'}},
      {op:'edge.create',value:{from:'a',to:'c',type:'next'}},
      {op:'node.create',value:{title:'未分组事件'}},
    ]);
    const ids=tx.mapping,groups=await run('planning.groups');
    assert.deepEqual(groups.find(g=>g.id===ids.leaf).path,['第一卷','皇城篇','各方布局']);
    assert.equal((await run('planning.list',{groupId:ids.root})).total,3);
    assert.equal((await run('planning.list',{groupId:ids.child})).total,2);
    assert.equal((await run('planning.list',{groupId:null})).total,1);
    const before=await store.load();
    await assert.rejects(run('planning.group.update',{groupId:ids.root,expectedRevision:1,parentId:ids.leaf,requestId:randomUUID()}),{code:'INVALID_PLANNING'});
    assert.deepEqual(await store.load(),before);
    const deletion=await run('planning.group.delete',{groupId:ids.child,expectedRevision:1,confirm:true,requestId:randomUUID()});
    assert.equal((await run('planning.groups')).find(g=>g.id===ids.leaf).parentId,ids.root);
    const moved=(await run('planning.get',{nodeId:ids.b})).node;
    assert.equal(moved.groupId,ids.root);assert.equal(moved.parentId,ids.a);assert.equal(moved.content,'部署原文');
    await run('planning.revert',{transactionId:deletion.transactionId,requestId:randomUUID()});
    assert.equal((await run('planning.groups')).find(g=>g.id===ids.leaf).parentId,ids.child);
    assert.equal((await run('planning.get',{nodeId:ids.b})).node.groupId,ids.child);
    assert.equal((await run('planning.list')).edges.length,1);
    const backup=await new WorkData(store).export(),restored=new Store(join(root,'restored'));
    await new WorkData(restored).import(backup);assert.deepEqual(await restored.load(),await store.load());
  });

  test('setting folder rename/reparent moves readable paths and preserves bodies, history and IDs; deletion lifts direct members and children',async t=>{
    const {run,store,root,novel}=await fixture(t);
    const parent=await run('graph.group.create',{name:'皇城'}),child=await run('graph.group.create',{name:'各方阵营',parentId:parent.id}),leaf=await run('graph.group.create',{name:'守方',parentId:child.id});
    const node=await run('graph.create',{type:'character_card',name:'守卫',groupId:leaf.id,content:'完整的人物正文。'});
    const direct=await run('graph.create',{type:'world_entry',name:'城门',groupId:child.id,content:'完整的世界正文。'});
    await run('graph.update',{nodeId:node.id,expectedRevision:1,content:'补充后的完整人物正文。'});
    const original=await run('graph.get',{nodeId:node.id}),history=await run('graph.history',{nodeId:node.id}),old=await settingIndex(root,novel);
    assert.match(old.index[node.id].file,/皇城.*各方阵营.*守方.*守卫/);
    assert.equal((await run('graph.list',{groupId:parent.id})).length,2);
    const before=await store.load();await assert.rejects(run('graph.group.update',{groupId:parent.id,expectedRevision:1,parentId:leaf.id}),{code:'INVALID_INPUT'});assert.deepEqual(await store.load(),before);
    await run('graph.group.update',{groupId:parent.id,expectedRevision:1,name:'北境'});
    const renamed=await settingIndex(root,novel);assert.match(renamed.index[node.id].file,/北境/);assert.doesNotMatch(renamed.index[node.id].file,/皇城/);
    await assert.rejects(stat(join(old.base,'settings/entries',old.index[node.id].file)),{code:'ENOENT'});
    assert.deepEqual(await run('graph.get',{nodeId:node.id}),original);assert.deepEqual(await run('graph.history',{nodeId:node.id}),history);
    await run('graph.group.update',{groupId:leaf.id,expectedRevision:1,parentId:parent.id});
    assert.doesNotMatch((await settingIndex(root,novel)).index[node.id].file,/各方阵营/);
    await run('graph.group.update',{groupId:leaf.id,expectedRevision:2,parentId:child.id});
    await run('graph.group.delete',{groupId:child.id,expectedRevision:1,confirm:true});
    assert.equal((await run('graph.groups')).find(g=>g.id===leaf.id).parentId,parent.id);
    assert.equal((await run('graph.get',{nodeId:direct.id})).groupId,parent.id);
    assert.equal((await run('graph.get',{nodeId:node.id})).content,original.content);
    assert.deepEqual((await new Store(root).load()).novels[novel.id],(await store.load()).novels[novel.id]);
  });

  test('partial export selects descendants and retains ancestor paths, and copy remaps every parent in both folder systems',async t=>{
    const {run,store,root,novel,apply,actor}=await fixture(t);
    const a=await run('graph.group.create',{name:'总设定'}),b=await run('graph.group.create',{name:'北境',parentId:a.id}),c=await run('graph.group.create',{name:'阵营',parentId:b.id});
    const chosen=await run('graph.create',{type:'world_entry',name:'选中的设定',groupId:c.id,content:'仅包含这条正文。'});
    await run('graph.create',{type:'world_entry',name:'不选中的设定',groupId:a.id});
    await apply([{op:'group.create',ref:'p',value:{name:'卷'}},{op:'group.create',ref:'c',value:{name:'阶段',parentId:'p'}},{op:'node.create',value:{title:'推进事件',groupId:'c',content:'规划原文'}}]);
    const service=new TransferService(store),partial=await service.export({selection:{kind:'memory',novelId:novel.id,groupIds:[b.id]}}),payload=JSON.parse(partial.content).payload.projects[0];
    assert.deepEqual(Object.keys(payload.nodes),[chosen.id]);assert.equal(Object.keys(payload.memoryGroups).length,3);
    const target=new Store(join(root,'target')),to=new TransferService(target);
    for(const selection of [{kind:'memory',novelId:novel.id,nodeIds:[chosen.id]},{kind:'planning',novelId:novel.id,pageIds:[null]}]){
      const exported=await service.export({selection}),file={name:exported.filename,text:exported.content},options={mode:'copy'};
      const preview=await to.preview({file,options});assert.equal(preview.valid,true);
      await to.import({file,options,proof:preview.proof,requestId:randomUUID()},actor);
    }
    for(const n of Object.values((await target.load()).novels)){
      if(Object.keys(n.nodes).length){const node=Object.values(n.nodes)[0],trail=groupTrail(Object.values(n.memoryGroups),node.groupId);assert.deepEqual(trail.map(g=>g.name),['总设定','北境','阵营']);assert.ok(trail.every(g=>![a.id,b.id,c.id].includes(g.id)));assert.equal(node.content,'仅包含这条正文。');}
      if(n.planning){const node=Object.values(n.planning.nodes)[0];assert.deepEqual(groupTrail(Object.values(n.planning.groups),node.groupId).map(g=>g.name),['卷','阶段']);assert.equal(node.content,'规划原文');}
    }
  });
}

// planning pages
{
  async function fixture(t){const root=await mkdtemp(join(tmpdir(),'planning-pages-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=new Store(root),actor={kind:'agent',sessionId:'planner'};const novel=await store.dispatch('novel.create',{title:'分页面讨论'},{kind:'human'});await store.dispatch('binding.set',{novelId:novel.id},{kind:'human',sessionId:actor.sessionId});const run=(action,args={})=>store.dispatch(action,args,actor);const apply=operations=>run('planning.apply',{requestId:crypto.randomUUID(),operations});return{root,store,novel,run,apply};}

  test('page/annotation changes are atomic, undoable and portable including styles and coordinates',async t=>{
   const {root,store,novel,run,apply}=await fixture(t);
   const tx=await apply([{op:'page.create',ref:'page',value:{name:'讨论草图'}},{op:'decoration.create',ref:'frame',value:{pageId:'page',kind:'frame',title:'动机待讨论',width:500,height:330,color:'sky',fontSize:24,fontFamily:'serif',position:{x:100,y:80}}}]);
   const id=tx.mapping.frame,pageId=tx.mapping.page;
   for(const value of [{fontSize:999},{color:'url(malicious)'},{width:-1},{position:{x:NaN,y:0}},{pageId:'missing'}])await assert.rejects(apply([{op:'decoration.update',id,expectedRevision:1,value}]),{code:'INVALID_PLANNING'});
   assert.equal((await run('planning.decorations',{pageId})).items[0].revision,1);
   const moved=await apply([{op:'decoration.update',id,expectedRevision:1,value:{position:{x:240,y:200},width:660,content:'待确认动机'}}]);
   await assert.rejects(apply([{op:'decoration.update',id,expectedRevision:1,value:{title:'过期'}}]),{code:'CONFLICT'});
   const archive=await new WorkData(store).export(),target=new Store(join(root,'restored'));
   await new WorkData(target).import(archive);
   assert.deepEqual((await target.load()).novels[novel.id],(await store.load()).novels[novel.id]);
   await run('planning.revert',{transactionId:moved.transactionId,requestId:crypto.randomUUID()});
   let frame=(await run('planning.decorations',{pageId})).items[0];assert.deepEqual(frame.position,{x:100,y:80});assert.equal(frame.width,500);
   const removed=await apply([{op:'decoration.delete',id,expectedRevision:frame.revision,confirm:true},{op:'page.delete',id:pageId,expectedRevision:1,confirm:true}]);
   assert.equal((await run('planning.pages')).length,1);
   await run('planning.revert',{transactionId:removed.transactionId,requestId:crypto.randomUUID()});
   assert.equal((await run('planning.decorations',{pageId})).items[0].fontFamily,'serif');
  });
}

// planning
{
  async function setup(t){const root=await mkdtemp(join(tmpdir(),'planning-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=new Store(root);const novel=await store.dispatch('novel.create',{title:'协同规划'});const actor={kind:'human',sessionId:'author'};await store.dispatch('binding.set',{novelId:novel.id},actor);return {root,store,novel,actor,run:(action,args={},a=actor)=>store.dispatch(action,args,a),apply:operations=>store.dispatch('planning.apply',{operations,requestId:randomUUID()},actor)};}

  test('planning atomic batch, references, cycle validation, retry and revision conflicts',async t=>{
   const {run,apply}=await setup(t);
   const operations=[{op:'node.create',ref:'a',value:{title:'主线',scope:'long'}},{op:'node.create',ref:'b',value:{title:'来客',parentId:'a'}},{op:'edge.create',value:{from:'a',to:'b',type:'next'}}];
   const args={requestId:'same',operations};const tx=await run('planning.apply',args);assert.deepEqual(await run('planning.apply',args),tx);
   assert.equal((await run('planning.list')).total,2);
   await assert.rejects(apply([{op:'node.create',value:{title:'不应落盘'}},{op:'edge.create',value:{from:tx.mapping.b,to:tx.mapping.a,type:'next'}}]),{code:'INVALID_PLANNING'});
   assert.equal((await run('planning.list')).total,2);
   await assert.rejects(apply([{op:'node.update',id:tx.mapping.a,expectedRevision:1,value:{parentId:tx.mapping.b}}]),{code:'INVALID_PLANNING'});
   const id=tx.mapping.b;
   const results=await Promise.allSettled([apply([{op:'node.update',id,expectedRevision:1,value:{content:'作者'}}]),apply([{op:'node.update',id,expectedRevision:1,value:{content:'AI'}}])]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
   await assert.rejects(run('planning.revert',{requestId:randomUUID(),transactionId:tx.transactionId}),{code:'CONFLICT'});
   const found=await run('planning.search',{query:'来客'});assert.equal(found.total,1);
  });

  test('story units support many-to-many chapter evidence while unresolved ideas remain unlinked',async t=>{
   const {run,apply}=await setup(t);
   const first=await run('chapter.create',{title:'第一章',content:'潜入与围堵同时发生。'});
   const second=await run('chapter.create',{title:'第二章',content:'围堵持续，最终冲突落定。'});
   const tx=await apply([
    {op:'node.create',ref:'a',value:{title:'潜入',status:'written',chapterRefs:[{chapterId:first.id,revision:first.revision}]}},
    {op:'node.create',ref:'b',value:{title:'围堵',status:'written',chapterRefs:[{chapterId:first.id,revision:first.revision},{chapterId:second.id,revision:second.revision}]}},
    {op:'node.create',ref:'idea',value:{title:'待推演的背叛'}},
    {op:'node.create',ref:'seed',value:{title:'长线伏笔',status:'selected'}},
   ]);
   const shared=(await run('planning.get',{nodeId:tx.mapping.b})).node;
   assert.equal(shared.chapterRefs.length,2);
   assert.equal((await run('planning.get',{nodeId:tx.mapping.a})).node.chapterRefs[0].chapterId,shared.chapterRefs[0].chapterId);
   await apply([{op:'node.update',id:tx.mapping.seed,expectedRevision:1,value:{summary:'留待更远的情节使用'}}]);
   assert.equal((await run('planning.get',{nodeId:tx.mapping.idea})).node.status,'idea');
   const seed=(await run('planning.get',{nodeId:tx.mapping.seed})).node;
   assert.equal(seed.status,'selected');assert.deepEqual(seed.chapterRefs,[]);
  });

  test('setting cards and edges match author-visible metadata for agents while keeping legacy human cleanup',async t=>{
   const {run,apply,novel}=await setup(t);
   const agent={kind:'agent',sessionId:'writer'};
   await run('binding.set',{novelId:novel.id},agent);
   const fresh=await run('graph.create',{type:'character_card',name:'阿青',content:'正文角色'});
   assert.equal(fresh.factType,'fact');
   const legacy=await run('graph.create',{type:'world_entry',name:'密信',content:'A 已知晓全部内容',status:'active',factType:'plan',knownBy:[fresh.id],dependsOn:[fresh.id]});
   const edge=await run('edge.create',{from:fresh.id,to:legacy.id,name:'知晓',content:'已阅读密信',status:'unconfirmed',factType:'plan',knownBy:[fresh.id]});
   const tx=await apply([{op:'node.create',ref:'scene',value:{title:'摊牌',memoryRefs:[legacy.id]}}]);

   // Agent views never see hidden metadata or get filtered by legacy factType/knownBy.
   const agentNode=await run('graph.get',{nodeId:legacy.id},agent);
   for(const hidden of ['factType','knownBy','dependsOn']) assert.equal(Object.hasOwn(agentNode,hidden),false);
   const listed=(await run('graph.list',{},agent)).find(n=>n.id===legacy.id);
   for(const hidden of ['factType','knownBy','dependsOn']) assert.equal(Object.hasOwn(listed,hidden),false);
   const agentEdge=await run('edge.get',{edgeId:edge.id},agent);
   assert.equal(agentEdge.name,'知晓');assert.equal(agentEdge.content,'已阅读密信');
   for(const hidden of ['summary','status','factType','storyTime','aliases','knownBy','dependsOn','sources']) assert.equal(Object.hasOwn(agentEdge,hidden),false);
   const linked=(await run('planning.get',{nodeId:tx.mapping.scene},agent)).resources.items[0];
   assert.equal(Object.hasOwn(linked,'factType'),false);
   const batch=(await run('context.readMany',{items:[{kind:'setting',id:legacy.id}]},agent)).items[0];
   for(const hidden of ['factType','knownBy','dependsOn']) assert.equal(Object.hasOwn(batch,hidden),false);
   const ctx=await run('context.get',{nodeIds:[legacy.id],povNodeId:'other-pov'},agent);
   assert.equal(ctx.items.some(item=>item.id===legacy.id),true);

   // Human workbench can still see legacy knownBy and clear it cleanly.
   assert.deepEqual((await run('graph.get',{nodeId:legacy.id})).knownBy,[fresh.id]);
   const cleared=await run('graph.update',{nodeId:legacy.id,expectedRevision:legacy.revision,knownBy:[],requestId:randomUUID()});
   assert.deepEqual(cleared.knownBy,[]);
  });
}
