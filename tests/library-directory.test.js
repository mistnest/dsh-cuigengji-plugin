import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, writeFile, mkdir, readdir, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LibraryService, within} from '../src/composition/library-runtime.ts';
import {Store} from '../src/composition/store.ts';
import {storageSnapshot} from './helpers/storage-snapshot.js';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';
import {bookPath} from '../src/modules/library/records/project-layout.ts';

// library directory
{
  async function fixture(t){
    const base=await mkdtemp(join(tmpdir(),'cuigengji-library-'));t.after(()=>rm(base,{recursive:true,force:true}));
    let config;
    const libraries=new LibraryService(join(base,'original'),{persist:async(root,recent)=>{config={root,recent};}});
    await libraries.current.maintenance.ensureReady();
    return {base,libraries,config:()=>config,actor:{kind:'human',sessionId:'library-author'}};
  }

  test('create and switch keep libraries separate, persist the choice, and keep old proxy callers on the current runtime',async t=>{
    const {base,libraries,config,actor}=await fixture(t),store=libraries.proxy('store'),original=store.root;
    const book=await store.dispatch('novel.create',{title:'原目录作品'},actor);
    const target=join(base,'empty'),created=await libraries.change({mode:'create',path:target,confirm:true});
    assert.equal(created.dataRoot,target);assert.equal(created.changing,false);assert.deepEqual(await store.dispatch('novel.list'),[]);
    await store.dispatch('novel.create',{title:'新目录作品'},actor);
    assert.equal(config().root,target);assert.deepEqual(config().recent,[target,original]);
    const restarted=new LibraryService(config().root,{recent:config().recent,persist:async()=>{}});
    assert.equal((await restarted.proxy('store').dispatch('novel.list'))[0].title,'新目录作品');
    await libraries.change({mode:'switch',path:original,confirm:true});
    assert.equal((await store.dispatch('novel.list'))[0].id,book.id);
    assert.equal((await libraries.inspect(target)).books[0].title,'新目录作品');
  });

  test('active operations and agents block changes; config failures retain the original library and a recoverable target',async t=>{
    const {base,libraries}=await fixture(t),original=libraries.current.store.root,target=join(base,'target');
    let release;
    const operation=libraries.use(()=>new Promise(resolve=>{release=resolve;}));
    const changing=libraries.change({mode:'create',path:join(base,'drained'),confirm:true});
    await assert.rejects(libraries.use(async()=>{}),{code:'LIBRARY_CHANGING'});
    release();await operation;await changing;
    libraries.configure({busy:()=>true,changed:async()=>{}});
    await assert.rejects(libraries.change({mode:'create',path:target,confirm:true}),{code:'LIBRARY_BUSY'});
    const failing=new LibraryService(original,{persist:async()=>{throw Error('无法保存配置');}});
    await assert.rejects(failing.change({mode:'migrate',path:target,confirm:true}),/无法保存配置/);
    assert.equal(failing.current.store.root,original);assert.equal((await failing.inspect(target)).kind,'existing');
    assert.equal((await failing.status()).changing,false);
  });

  test('bad and nested directories are rejected and no populated target is overwritten',async t=>{
    const {base,libraries}=await fixture(t),original=libraries.current.store.root;
    for(const path of [original,join(original,'nested'),base])await assert.rejects(libraries.change({mode:'create',path,confirm:true}));
    const target=join(base,'occupied');await mkdir(target);await writeFile(join(target,'notes.txt'),'保留');
    await assert.rejects(libraries.change({mode:'migrate',path:target,confirm:true}),{code:'INVALID_LIBRARY'});
    assert.equal(await readFile(join(target,'notes.txt'),'utf8'),'保留');
    await assert.rejects(libraries.inspect('../relative'),{code:'INVALID_INPUT'});
    assert.equal(within(original,join(original,'..合法名称')),true);assert.equal(within(original,base),false);
  });
}

// novel recycle
{
  const library = async root => JSON.parse(await readFile(join(root,'library.json'),'utf8'));

  async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(),'cuigengji-recycle-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const store = new Store(root), actor = {kind:'human',sessionId:'author'};
    const novel = await store.dispatch('novel.create',{title:'测试故事'},actor);
    const run = (action,args={})=>store.dispatch(action,{novelId:novel.id,...args},actor);
    const chapterArgs = {title:'初次相遇',content:'她在雨中发现了一封信。',requestId:'first-chapter'};
    const chapter = await run('chapter.create',chapterArgs);
    await run('chapter.update',{chapterId:chapter.id,expectedRevision:chapter.revision,content:'修订后的原稿，不能丢失。'});
    const recycled = await run('chapter.create',{title:'暂时舍弃的章节',content:'回收的正文也必须保留。'});
    await run('chapter.delete',{chapterId:recycled.id,expectedRevision:recycled.revision,confirm:true});
    const character = await run('graph.create',{type:'character_card',name:'送信人',content:'人物正文与来源引用。',sources:[{chapterId:chapter.id,revision:2}]});
    const setting = await run('graph.create',{type:'world_entry',name:'雨城',content:'世界设定原文。'});
    await run('edge.create',{from:character.id,to:setting.id,name:'生活在',content:'关系说明。'});
    await run('preset.set',{expectedRevision:0,preset:{name:'文风要求',enabled:true,blocks:[{identifier:'tone',name:'文风',content:'保留人物声音。',enabled:true}]}});
    await run('planning.apply',{requestId:'planning-seed',operations:[
      {op:'page.create',ref:'page',value:{name:'雨城决战'}},
      {op:'node.create',ref:'beat',value:{pageId:'page',title:'发现来信',content:'情节正文。',chapterRefs:[{chapterId:chapter.id,revision:2}],memoryRefs:[character.id]}},
      {op:'decoration.create',value:{pageId:'page',title:'未决问题',content:'要不要让送信人先开口？'}},
    ]});
    await run('binding.set',{chapterId:chapter.id});
    await store.dispatch('binding.set',{novelId:novel.id},{kind:'human',sessionId:'coauthor'});
    const other = await store.dispatch('novel.create',{title:'另一部故事'},actor);
    await store.dispatch('binding.set',{novelId:other.id},{kind:'human',sessionId:'other-author'});
    const before = await store.load(), bookPath = join(root,'novels',(await library(root)).directories[novel.id]);
    const recycle = () => run('novel.archive',{expectedRevision:before.novels[novel.id].revision,confirm:true,requestId:'recycle-book'});
    return {root,store,actor,novel,run,before,other,bookPath,chapterArgs,recycle};
  }

  const withoutLifecycle = n => {const value=structuredClone(n); for(const key of ['revision','updatedAt','archived','archivedAt'])delete value[key]; return value;};

  test('recycling is metadata-only, unbinds every related session and restores exact contents and IDs after restart',async t=>{
    const f=await fixture(t),{root,novel,before,bookPath,other}=f;
    const files=(await readdir(bookPath,{recursive:true})).filter(path=>path.endsWith('.json')&&path!=='project.json');
    const bytes=await Promise.all(files.map(path=>readFile(join(bookPath,path))));
    const reads=[],read=f.store.readText.bind(f.store);f.store.readText=async path=>{reads.push(path);return read(path);};
    const recycled=await f.recycle();
    assert.ok(reads.every(path=>(!path.includes('/chapters/')||path.endsWith('/chapters/index.json'))&&!path.includes('/history/')&&!path.includes('/planning/')&&!path.includes('/settings/')),'recycling may read chapter counts from the index, but must not read chapter bodies or other novel content');
    assert.ok(recycled.archivedAt);
    assert.equal((await f.store.dispatch('novel.list',{},f.actor)).length,1);
    assert.equal((await f.run('novel.list',{includeArchived:true})).find(n=>n.id===novel.id).archivedAt,recycled.archivedAt);
    assert.equal(await f.store.dispatch('binding.get',{},f.actor),null);
    assert.equal(await f.store.dispatch('binding.get',{}, {kind:'human',sessionId:'coauthor'}),null);
    assert.equal((await f.store.dispatch('binding.get',{}, {kind:'human',sessionId:'other-author'})).novelId,other.id);
    for(let i=0;i<files.length;i++)assert.deepEqual(await readFile(join(bookPath,files[i])),bytes[i],files[i]);
    const fresh=new Store(root),archived=(await fresh.load()).novels[novel.id];
    assert.deepEqual(withoutLifecycle(archived),withoutLifecycle(before.novels[novel.id]));
    await fresh.dispatch('novel.restore',{novelId:novel.id,expectedRevision:recycled.revision},{kind:'human',sessionId:'author'});
    const restored=await fresh.load();
    assert.equal(restored.novels[novel.id].archived,false);
    assert.equal(restored.novels[novel.id].archivedAt,undefined);
    assert.deepEqual(withoutLifecycle(restored.novels[novel.id]),withoutLifecycle(before.novels[novel.id]));
    assert.deepEqual(restored.novels[other.id],before.novels[other.id]);
    assert.equal(await fresh.dispatch('binding.get',{},f.actor),null,'restore does not silently rebind');
  });

  for(const interruption of ['after-directory-move','before-index','after-index'])test(`permanent delete recovers all files, indexes and receipt after interruption ${interruption}`,async t=>{
    const f=await fixture(t),recycled=await f.recycle();
    const args={novelId:f.novel.id,expectedRevision:recycled.revision,confirm:true,requestId:'interrupted-purge'};
    if(interruption==='after-directory-move') {
      const remove=f.store.transaction.applyRemoval.bind(f.store.transaction);
      f.store.transaction.applyRemoval=async(...values)=>{await remove(...values);throw new Error('simulated interruption');};
    }else{
      const apply=f.store.transaction.applyEntry.bind(f.store.transaction);
      f.store.transaction.applyEntry=async(entry,content)=>{
        if(entry.path==='library.json'&&interruption==='before-index')throw new Error('simulated interruption');
        await apply(entry,content);
        if(entry.path==='library.json'&&interruption==='after-index')throw new Error('simulated interruption');
      };
    }
    await assert.rejects(f.store.dispatch('novel.purge',args,f.actor),/simulated interruption/);
    const fresh=new Store(f.root);
    assert.deepEqual(await fresh.dispatch('novel.purge',args,f.actor),{id:f.novel.id,purged:true});
    assert.deepEqual((await fresh.load()).novels[f.other.id],f.before.novels[f.other.id]);
    assert.equal((await fresh.load()).novels[f.novel.id],undefined);
    await assert.rejects(stat(f.bookPath),{code:'ENOENT'});
    await assert.rejects(stat(join(f.root,'transaction.pending.json')),{code:'ENOENT'});
    assert.deepEqual(await readdir(join(f.root,'runtime','transactions')),[]);
  });

  test('unsafe or foreign directory deletion refuses before changing any data',async t=>{
    const f=await fixture(t),before=await storageSnapshot(f.root);
    await assert.rejects(f.store.transaction.commit(new Map([['library.json','{}']]),[],[{path:'novels/../outside',novelId:f.novel.id}]),{code:'CORRUPT_STORE'});
    await assert.rejects(f.store.transaction.commit(new Map([['library.json','{}']]),[],[{path:'novels/另一部故事',novelId:f.novel.id}]),{code:'CORRUPT_STORE'});
    assert.equal(await storageSnapshot(f.root),before);
  });
}

// project directories
{
  const library = async root=>JSON.parse(await readFile(join(root,'library.json'),'utf8'));

  async function temporary(t) {
    const root=await mkdtemp(join(tmpdir(),'cuigengji-book-names-'));
    t.after(()=>rm(root,{recursive:true,force:true})); return root;
  }

  async function seed(t) {
    const root=await temporary(t),store=new Store(root),actor={kind:'human',sessionId:'named-book-author'};
    const novel=await store.dispatch('novel.create',{title:'旧书名'},actor);
    const run=(action,args={})=>store.dispatch(action,{novelId:novel.id,...args},actor);
    const chapter=await run('chapter.create',{title:'第一章',content:'正文与人物引用必须原样保留。',requestId:'first-chapter'});
    await run('chapter.update',{chapterId:chapter.id,expectedRevision:1,content:'修订后的正文必须原样保留。'});
    const deleted=await run('chapter.create',{title:'回收站章节',content:'可恢复的原文。'});
    await run('chapter.delete',{chapterId:deleted.id,expectedRevision:1,confirm:true});
    await run('binding.set',{chapterId:chapter.id});
    await run('graph.create',{type:'character_card',name:'书中人物',content:'人物完整设定。',sources:[{chapterId:chapter.id,revision:2}]});
    await run('preset.set',{expectedRevision:0,preset:{name:'文风',enabled:true,blocks:[{identifier:'style',name:'叙事',content:'保持人物视角。',enabled:true}],raw:{original:'导入原文'}}});
    const planning=await run('planning.apply',{requestId:'named-plan',operations:[
      {op:'page.create',ref:'page',value:{name:'局部推演'}},
      {op:'node.create',ref:'first',value:{pageId:'page',title:'发现线索',content:'待讨论的剧情全文。',chapterRefs:[{chapterId:chapter.id,revision:2}],status:'written'}},
      {op:'node.create',ref:'second',value:{pageId:'page',title:'追查',content:'另一段构思。'}},
      {op:'edge.create',value:{from:'first',to:'second'}},
      {op:'decoration.create',value:{pageId:'page',kind:'note',title:'未决问题',content:'谁提供线索？'}}
    ]});
    return {root,store,actor,novel,run,chapter,deleted,planning};
  }

  test('renaming moves all prose, history, planning, settings and extra files while retaining IDs and references',async t=>{
    const {root,store,novel,actor,run,chapter,deleted,planning}=await seed(t);
    const before=await store.load(),oldIndex=await library(root),oldPath=bookPath(novel.id,oldIndex.directories);
    await writeFile(join(root,oldPath,'创作摘录.txt'),'目录中的额外文件也保留。');
    const current=await run('novel.get');await run('novel.update',{expectedRevision:current.revision,title:'神人',requestId:'rename-book'});
    const index=await library(root);assert.equal(index.directories[novel.id],'神人');
    await assert.rejects(stat(join(root,oldPath)),{code:'ENOENT'});
    assert.equal(await readFile(join(root,'novels','神人','创作摘录.txt'),'utf8'),'目录中的额外文件也保留。');
    const after=await new Store(root).load(),expected=structuredClone(before);
    for(const field of ['title','revision','updatedAt'])expected.novels[novel.id][field]=after.novels[novel.id][field];
    assert.deepEqual(after, {...expected,requests:after.requests});
    assert.deepEqual(await run('binding.get'),await new Store(root).dispatch('binding.get',{},actor));
    assert.equal((await run('planning.get',{nodeId:planning.mapping.first})).node.chapterRefs[0].chapterId,chapter.id);
    await run('chapter.restore',{chapterId:deleted.id,targetRevision:1,expectedRevision:2});
    assert.equal((await run('chapter.get',{chapterId:deleted.id})).content,'可恢复的原文。');
    const backup=await new WorkData(store).export(),restored=new Store(join(root,'restore'));
    await new WorkData(restored).import(backup);assert.deepEqual(await restored.load(),await store.load());
    const second=await new Store(root).dispatch('novel.update',{novelId:novel.id,expectedRevision:current.revision,title:'神人',requestId:'rename-book'},actor);
    assert.equal(second.title,'神人','same request survives a directory rename');
  });

  test('interrupted rename recovers mapping, metadata and request identity as one transaction',async t=>{
    const {root,store,novel,actor,run,chapter}=await seed(t),current=await run('novel.get');
    const args={novelId:novel.id,title:'神人',expectedRevision:current.revision,requestId:'interrupted-rename'};
    store.transaction.applyEntry=async()=>{throw new Error('目录已移动，元数据尚未提交');};
    await assert.rejects(store.dispatch('novel.update',args,actor),/尚未提交/);
    assert.equal((await library(root)).directories[novel.id],'旧书名');
    assert.ok(await stat(join(root,'novels','神人','project.json')));
    const recovered=new Store(root),result=await recovered.dispatch('novel.update',args,actor);
    assert.equal(result.revision,current.revision+1);assert.equal(result.title,'神人');
    assert.equal((await recovered.dispatch('chapter.get',{novelId:novel.id,chapterId:chapter.id})).content,'修订后的正文必须原样保留。');
    assert.equal((await library(root)).directories[novel.id],'神人');
  });
}
