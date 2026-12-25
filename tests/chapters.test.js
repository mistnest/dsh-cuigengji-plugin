import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, readdir, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/composition/store.ts';
import {selectionOf} from '../src/modules/author-ui/workbench/features/chapters/annotation-layout.ts';
import {anchor, relocate} from '../src/modules/workspace/annotations/anchors.ts';
import {fileId} from '../src/modules/library/records/file-names.ts';
import {directorySnapshot, orderedDirectory} from '../src/modules/workspace/chapters/order.ts';
import {createHandoff} from '../src/modules/workspace/queries/handoff.ts';
import {loadManuscriptRecords} from '../src/modules/workspace/chapters/load.ts';
import {manuscriptQuery} from '../src/modules/workspace/chapters/query.ts';
import {ChapterSync, chapterChanges} from '../src/modules/author-ui/workbench/features/chapters/sync.ts';
import {storageSnapshot} from './helpers/storage-snapshot.js';
import {readFullChapter} from '../src/modules/workspace/chapters/pages.ts';
import {findProse, replaceLiteral} from '../src/modules/workspace/chapters/find.ts';

// chapter annotations
{
  const author={kind:'human',sessionId:'author'},agent={kind:'agent',sessionId:'reviewer'};

  async function library(t){
    const root=await mkdtemp(join(tmpdir(),'cg-annotations-'));t.after(()=>rm(root,{recursive:true,force:true}));
    return new Store(root);
  }

  async function fixture(t){
    const store=await library(t),{id:novelId}=await store.dispatch('novel.create',{title:'北港'},author);
    const run=(action,args={},actor=author)=>store.dispatch(action,{novelId,...args},actor);
    const {id:chapterId}=await run('chapter.create',{title:'第一章',content:'春天。🚢\r\n船来了。'});
    const dir=join(store.root,'novels','北港','annotations');
    const tell={chapterId,chapterRevision:1,start:7,end:10,quote:'船来了',content:'是客船还是货船？'};
    return {run,store,novelId,chapterId,dir,tell};
  }

  test('author notes are private, UTF-16 exact and revisioned independently of chapter content, history and word counts',async t=>{
    const {run,novelId,store,chapterId,dir,tell}=await fixture(t);
    const body=await run('chapter.get',{chapterId}),stats=await run('activity.today');
    assert.equal((await run('annotation.list',{chapterId})).total,0);
    await assert.rejects(stat(dir),{code:'ENOENT'});
    for(const range of [{start:4,end:5,quote:body.content[4]},{start:7,end:11,quote:'船来了'},{quote:'你是谁'},{start:99,end:101,quote:'！！'}])
      await assert.rejects(run('annotation.create',{...tell,...range}),{code:'ANCHOR_CONFLICT'});
    await assert.rejects(run('annotation.create',{...tell,chapterRevision:2}),{code:'CONFLICT'});
    await assert.rejects(run('annotation.create',{...tell,content:'   '}),{code:'INVALID_INPUT'});
    const cmd={...tell,requestId:'once'},saved=await run('annotation.create',cmd);
    assert.deepEqual(await run('annotation.create',cmd),saved);
    assert(!JSON.stringify(saved).includes(tell.content));
    const target={chapterId,annotationId:saved.id};
    const reply=await run('annotation.reply',{...target,expectedRevision:1,content:'看起来是客船。'},agent);
    await assert.rejects(run('annotation.update',{...target,expectedRevision:1,content:'不要覆盖'}),{code:'CONFLICT'});
    const detail=await run('annotation.get',target);
    assert.equal(detail.author,'human');assert.equal(detail.replies[0].author,'agent');
    assert.equal(detail.content,tell.content);assert.equal(detail.chapterRevision,1);
    const resolved=await run('annotation.resolve',{...target,expectedRevision:reply.revision});
    assert.equal((await run('annotation.list')).total,0);
    assert.equal((await run('annotation.list',{status:'resolved'})).total,1);
    await assert.rejects(run('annotation.delete',{...target,expectedRevision:resolved.revision}),{code:'INVALID_INPUT'});
    const gone=await run('annotation.delete',{...target,confirm:true,expectedRevision:resolved.revision});
    assert.equal((await run('annotation.list',{status:'all'})).total,0);
    assert.equal((await run('annotation.list',{status:'deleted'})).total,1);
    const restored=await run('annotation.restore',{...target,expectedRevision:gone.revision});
    await run('annotation.resolve',{...target,expectedRevision:restored.revision,resolved:false});
    assert.deepEqual(await run('chapter.get',{chapterId}),body);
    assert.equal((await run('chapter.history',{chapterId})).length,1);
    assert.deepEqual((await run('activity.today')).stats,stats.stats);
    const view=await store.workbenchView({view:'chapters',novelId},author);
    assert.equal(view[0][0].annotationCount,1);assert.equal(view[0][0].annotationRevision,6);
    for(const data of [view,await run('chapter.list'),await run('novel.get'),await run('context.get',{chapterId}),
      await run('context.readMany',{items:[{kind:'chapter',id:chapterId}]}),JSON.parse(await readFile(join(dir,'index.json'),'utf8'))])
      assert(!JSON.stringify(data).includes(tell.content));
    assert.equal((await run('chapter.list'))[0].annotationCount,undefined);
  });

  test('chapter shards survive unrelated writes, move, rename, replace, restore and soft delete; purge removes only that shard',async t=>{
    const {store,novelId,run,chapterId,dir,tell}=await fixture(t);
    const saved=await run('annotation.create',tell);
    const other=await run('chapter.create',{title:'二',content:'码头'});
    const first=await run('annotation.create',{...tell,chapterId:other.id,start:0,end:2,quote:'码头',content:'保留这条'});
    const otherPath=join(dir,'chapters',fileId(other.id)+'.json'),bytes=await readFile(otherPath);
    const volume=await run('volume.create',{title:'初见'});
    await run('chapter.update',{chapterId,expectedRevision:1,title:'更名',volumeId:volume.id,content:'次日，春天。🚢\r\n船来了。'});
    const target={chapterId,annotationId:saved.id};
    const read=()=>new Store(store.root).dispatch('annotation.get',{...target,novelId},author);
    assert.equal((await read()).start,10);assert.equal((await read()).chapterTitle,'更名');
    const preview=await run('chapter.find',{query:'次日，'});
    await run('chapter.replace',{query:'次日，',replacement:'后来',expectedSnapshot:preview.snapshot,confirm:true});
    assert.equal((await read()).start,9);
    await run('chapter.restore',{chapterId,expectedRevision:3,targetRevision:1});
    assert.equal((await read()).start,7);
    await run('chapter.delete',{chapterId,expectedRevision:4,confirm:true});
    await assert.rejects(read(),{code:'DELETED'});
    assert.equal((await run('annotation.list')).total,1);
    await run('chapter.restore',{chapterId,expectedRevision:5,targetRevision:1});
    assert.equal((await read()).content,tell.content);
    await run('chapter.delete',{chapterId,expectedRevision:6,confirm:true});
    const selection={scope:'chapter-trash',ids:[chapterId]},p=await run('cleanup.preview',selection);
    await run('cleanup.apply',{...selection,token:p.token,confirm:true,requestId:'purge-notes'});
    assert.deepEqual(await readdir(join(dir,'chapters')),[fileId(other.id)+'.json']);
    assert.deepEqual(await readFile(otherPath),bytes);
    assert.equal((await run('annotation.list')).items[0].id,first.id);
  });

  test('patches use one original snapshot, one revision and one annotation relocation',async t=>{
    const {run,chapterId,tell,store}=await fixture(t);
    const {id:annotationId}=await run('annotation.create',tell);
    const patches=[{oldText:'🚢',newText:''},{oldText:'春天',newText:'昨天🚢春天'}];
    const args={chapterId,expectedRevision:1,patches,requestId:'multi'};
    const saved=await run('chapter.update',args,agent);
    assert.equal(saved.revision,2);
    assert.deepEqual(await run('chapter.update',args,agent),saved);
    assert.equal((await run('chapter.get',{chapterId})).content,'昨天🚢春天。\r\n船来了。');
    assert.equal((await run('annotation.get',{chapterId,annotationId})).start,9);
    assert.deepEqual((await run('chapter.history',{chapterId})).map(v=>v.revision),[1,2]);
    const before=await storageSnapshot(store.root);
    const first={oldText:'昨天',newText:'新词'};
    for(const [oldText,why] of [['新词',/不存在/],['。',/不唯一/],['天🚢',/重叠/],['昨天',/重叠/]]){
      await assert.rejects(run('chapter.update',{chapterId,expectedRevision:2,title:'作废',patches:[first,{oldText,newText:''}]},agent),
        e=>e.code==='PATCH_CONFLICT' && e.message.includes('patches[1]') && why.test(e.message));
    }
    for(const bad of [[],Array(51).fill(first),null,[null],[{oldText:'',newText:'x'}],[{oldText:'昨天'}]]){
      await assert.rejects(run('chapter.update',{chapterId,expectedRevision:2,patches:bad},agent),{code:'INVALID_INPUT'});
    }
    for(const extra of [{content:''},{append:''},{patch:first}]){
      await assert.rejects(run('chapter.update',{chapterId,expectedRevision:2,patches:[first],...extra},agent),{code:'INVALID_INPUT'});
    }
    assert.equal(await storageSnapshot(store.root),before);
  });

  test('rewrites never attach an old comment to a different duplicate, and a stale reanchor cannot overwrite it',async t=>{
    const {run,chapterId,tell}=await fixture(t);
    const {id:annotationId}=await run('annotation.create',tell);
    await run('chapter.update',{chapterId,expectedRevision:1,content:'这里已改。'});
    const read=()=>run('annotation.get',{chapterId,annotationId});
    assert.equal((await read()).anchorStatus,'orphaned');
    const next={chapterId,annotationId,expectedRevision:1,chapterRevision:2,start:0,end:2,quote:'这里'};
    await assert.rejects(run('annotation.reanchor',{...next,chapterRevision:1}),{code:'CONFLICT'});
    await run('annotation.reanchor',next);assert.equal((await read()).anchorStatus,'attached');
    const move=(old,next,start,length=2)=>{
      const group={revision:1,items:[anchor(old,start,start+length)]};
      relocate(group,old,next);return group.items[0];
    };
    assert.equal(move('甲渡口乙','左甲渡口乙右',1).start,2);
    assert.equal(move('甲渡口乙','左甲渡口乙右甲渡口乙',1).anchorStatus,'orphaned');
    assert.equal(move('渡口\n渡口','渡口',0).anchorStatus,'orphaned');
    assert.equal(move('渡口\n渡口','渡口',3).anchorStatus,'orphaned');
    assert.equal(move('甲渡口乙','甲渡口后乙',1).start,1);
    assert.equal(move('甲渡口乙','甲前渡口乙',1).start,2);
    assert.equal(move('甲渡口乙','甲新港乙',1).anchorStatus,'orphaned');
    const content='甲\r\n乙\r\n丙',value='甲\n乙\n丙';
    assert.deepEqual(selectionOf({value,selectionStart:2,selectionEnd:5},content),{start:3,end:7,quote:'乙\r\n丙'});
  });
}

// chapter order
{
  test('long directories count all live chapters, page search hits and load only the requested volume',async()=>{
    const volumes={a:{id:'a',title:'甲',order:2},b:{id:'b',title:'乙',order:1},old:{id:'old',title:'旧卷',order:0,deleted:true}};
    const chapters=Object.fromEntries(Array.from({length:36},(_,i)=>[i,{id:String(i),title:'章'+i,content:'灯灯',order:i,revision:1,
      volumeId:i===35?'old':i%2?'b':'a',deleted:i===34}]));
    const novel={id:'book',volumes,chapters};
    const page=createHandoff(novel,null,{includeCreativeMemory:false});
    assert.equal(page.chapterCount,35);
    assert.deepEqual(page.volumes.map(v=>v.chapterCount),[17,17]);
    assert.equal(page.unassignedChapterCount,1);
    assert.equal(page.chapters.length,20);
    assert.deepEqual(page.chapters.slice(0,3).map(c=>c.id),['31','33','0']);
    assert.equal(page.chapters.at(-1).volumeTitle,null);
    assert.equal(manuscriptQuery(novel,'chapter.list',{}).items.at(-1).volumeTitle,null);
    const reads=[],args={volumeId:'a',query:'灯',offset:1,limit:2};
    await loadManuscriptRecords(novel,'chapter.search',args,{chapter:async id=>reads.push(id)});
    assert.equal(reads.length,17);
    assert.ok(reads.every(id=>chapters[id].volumeId==='a'&&!chapters[id].deleted));
    const hits=manuscriptQuery(novel,'chapter.search',args);
    assert.deepEqual([hits.total,hits.nextOffset],[34,3]);
    assert.deepEqual(hits.items.map(h=>[h.chapterId,h.start]),[['0',1],['2',0]]);
  });

  async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-order-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    const store = new Store(root), actor = {kind: 'human', sessionId: 'directory-author'};
    const novelId = (await store.dispatch('novel.create', {title: '排序测试'}, actor)).id;
    const call = (action, args = {}) => store.dispatch(action, {novelId, ...args}, actor);
    const volumes = [];
    for (const title of ['第一卷', '第二卷', '空卷']) volumes.push(await call('volume.create', {title}));
    const chapters = [];
    for (let i = 0; i < 6; i++) chapters.push(await call('chapter.create', {title: '章节' + i, content: '正文' + i, volumeId: i < 3 ? volumes[0].id : i < 5 ? volumes[1].id : null}));
    const snapshot = async () => directorySnapshot(await call('chapter.list'), await call('volume.list'));
    const move = async (chapterId, volumeId, beforeChapterId = null, extra = {}) => call('chapter.move', {chapterId, volumeId, beforeChapterId, expectedDirectory: await snapshot(), ...extra});
    return {root, store, call, novelId, actor, volumes, chapters, snapshot, move};
  }

  test('directory moves are one persistent global order across volumes, including empty/unassigned groups', async t => {
    const {root, call, move, novelId, volumes: v, chapters: c} = await fixture(t);
    await move(c[2].id, v[0].id, c[0].id);
    assert.deepEqual((await call('chapter.list')).map(chapter => chapter.id), [c[2], c[0], c[1], c[3], c[4], c[5]].map(chapter => chapter.id));
    await move(c[2].id, v[0].id);
    await move(c[0].id, v[0].id, c[2].id);
    assert.deepEqual((await call('chapter.list')).map(chapter => chapter.id), [c[1], c[0], c[2], c[3], c[4], c[5]].map(chapter => chapter.id));
    await move(c[1].id, v[2].id);
    await move(c[3].id, null, c[5].id);
    const persisted = await new Store(root).dispatch('chapter.list', {novelId});
    assert.deepEqual(persisted.map(chapter => chapter.id), [c[0], c[2], c[4], c[1], c[3], c[5]].map(chapter => chapter.id));
    assert.deepEqual(persisted.map(chapter => chapter.order), [0, 1, 2, 3, 4, 5]);
    assert.equal(persisted.find(chapter => chapter.id === c[1].id).volumeId, v[2].id);
    assert.equal(persisted.find(chapter => chapter.id === c[3].id).volumeId, null);
    const handoff = await call('novel.handoff');
    assert.deepEqual(handoff.chapters.map(chapter => chapter.id), persisted.map(chapter => chapter.id));
    const context = await call('context.get', {chapterId: c[3].id});
    assert.deepEqual(context.items.filter(item => item.kind === 'previous_chapter').map(item => item.id), [c[4].id, c[1].id]);
  });

  test('agent listings are compact, human metadata survives and handoff follows volume order even with a bound chapter',async t=>{
    const {call,store,novelId,volumes:v,chapters:c}=await fixture(t);
    const agent=(action,args={})=>store.dispatch(action,{novelId,...args},{kind:'agent',sessionId:'reader'});
    const light=await agent('chapter.list');
    assert.deepEqual(light[0],{id:c[0].id,title:'章节0',volumeId:v[0].id,volumeTitle:v[0].title,order:0,revision:1,charCount:3,textCount:3});
    assert.equal(light.at(-1).volumeTitle,null);
    assert.deepEqual(await agent('chapter.list',{includeMeta:false}),light);
    const full=await call('chapter.list',{includeMeta:false});
    assert.deepEqual(full[0],{...c[0],volumeTitle:v[0].title});
    assert.deepEqual(await agent('chapter.list',{includeMeta:true}),full);
    const search=volumeId=>agent('chapter.search',{query:'正文',volumeId});
    assert.deepEqual((await search(v[1].id)).map(hit=>hit.volumeTitle),[v[1].title,v[1].title]);
    assert.deepEqual((await search(null)).map(hit=>hit.chapterId),[c[5].id]);
    await call('volume.update',{volumeId:v[1].id,order:-1,expectedRevision:1});
    await call('binding.set',{chapterId:c[3].id});
    const handoff=await call('novel.handoff',{chapterLimit:2});
    assert.deepEqual(handoff.chapters.map(ch=>ch.id),[c[3].id,c[2].id,c[5].id]);
    assert.deepEqual(handoff.chapters.map(ch=>ch.volumeTitle),[v[1].title,v[0].title,null]);
    assert.deepEqual(handoff.volumes.map(vol=>vol.chapterCount),[2,3,0]);
    assert.equal(handoff.unassignedChapterCount,1);
    assert.equal(handoff.chapterCount,6);
    assert.deepEqual((await call('novel.handoff',{chapterLimit:0})).chapters.map(ch=>ch.id),[c[3].id]);
    await call('volume.delete',{volumeId:v[0].id,expectedRevision:1,confirm:true,chapterPolicy:'delete'});
    assert.equal((await call('chapter.list',{includeDeleted:true})).find(ch=>ch.id===c[0].id).volumeTitle,null);
    assert.equal((await call('novel.handoff')).chapterCount,3);
  });

  test('placement CAS ignores concurrent prose edits, but rejects competing moves, membership and volume changes', async t => {
    const {root, call, move, snapshot, volumes: v, chapters: c} = await fixture(t);
    const expectedDirectory = await snapshot();
    await call('chapter.update', {chapterId: c[2].id, expectedRevision: c[2].revision, content: '作者正在修改的新正文'});
    await call('chapter.move', {chapterId: c[2].id, volumeId: v[0].id, beforeChapterId: c[0].id, expectedDirectory});
    assert.equal((await call('chapter.get', {chapterId: c[2].id})).content, '作者正在修改的新正文');
    const stable = await storageSnapshot(root);
    await assert.rejects(call('chapter.move', {chapterId: c[0].id, volumeId: null, expectedDirectory}), {code: 'CONFLICT'});
    assert.equal(await storageSnapshot(root), stable);
    const beforeCreate = await snapshot(); await call('chapter.create', {title: '新增章节'});
    await assert.rejects(call('chapter.move', {chapterId: c[0].id, volumeId: null, expectedDirectory: beforeCreate}), {code: 'CONFLICT'});
    const beforeVolume = await snapshot(); await call('volume.update', {volumeId: v[1].id, expectedRevision: v[1].revision, order: -1});
    await assert.rejects(call('chapter.move', {chapterId: c[0].id, volumeId: null, expectedDirectory: beforeVolume}), {code: 'CONFLICT'});
    await move(c[0].id, null);
  });

  test('an in-flight prose save merges a directory move without undoing it or losing later typing', async t => {
    const {call, move, volumes: v, chapters: c} = await fixture(t);
    const initial = await call('chapter.get', {chapterId: c[1].id});
    let release; const gate = new Promise(resolve => {release = resolve;}), requests = [], storage = new Map();
    const sync = new ChapterSync({key: 'chapter', initial, delay: 60000, storage: {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)}, read: () => call('chapter.get', {chapterId: initial.id}), write: async (value, base, requestId) => {
      const changes = chapterChanges(value, base); requests.push(changes);
      if (requests.length === 1) await gate;
      return call('chapter.update', {chapterId: initial.id, ...changes, expectedRevision: base.revision, expectedHash: base.contentHash, requestId});
    }, onSaved: () => {}});
    t.after(() => sync.dispose());
    sync.change(value => ({...value, content: '第一段输入'})); const pending = sync.flush();
    await move(initial.id, v[1].id, c[3].id);
    sync.change(value => ({...value, content: '第一段输入，继续写完'})); release(); await pending; await sync.flush();
    assert.equal(sync.state.phase, 'saved');
    const chapter = await call('chapter.get', {chapterId: initial.id});
    assert.equal(chapter.content, '第一段输入，继续写完'); assert.equal(chapter.volumeId, v[1].id); assert.equal(chapter.order, 2);
    assert.deepEqual(requests, [{content: '第一段输入'}, {content: '第一段输入，继续写完'}]);
    assert.deepEqual(orderedDirectory(await call('chapter.list'), v).map(chapter => chapter.id), [c[0], c[2], c[1], c[3], c[4], c[5]].map(chapter => chapter.id));
  });
}

// chapter studio
{
  test('a full chapter pins every continuation to the first revision', async () => {
    const requests = [];
    const read = async ({start = 0, expectedRevision}) => {
      requests.push(expectedRevision);
      return {revision: 4, content: ['甲', '乙', '丙'][start], nextStart: start < 2 ? start + 1 : null};
    };
    const chapter = await readFullChapter(read);
    assert.equal(chapter.content, '甲乙丙');
    assert.equal(chapter.nextStart, null);
    assert.equal(chapter.end, 3);
    assert.deepEqual(requests, [undefined, 4, 4]);
    await assert.rejects(readFullChapter(async args => ({...await read(args), revision: args.start ? 5 : 4})), {code: 'CONFLICT'});
  });
}

// core
{
  async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-core-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new Store(root);
    const novel = await store.dispatch('novel.create', { title: '夜间来客' });
    const human = { kind: 'human', sessionId: 'author' };
    const agent = { kind: 'agent', sessionId: 'writer' };
    await store.dispatch('binding.set', { novelId: novel.id }, human);
    await store.dispatch('binding.set', { novelId: novel.id }, agent);
    const run = (action, args = {}, actor = human) => store.dispatch(action, args, actor);
    return { root, store, novel, human, agent, run };
  }

  test('chapter windows, unique patches, CAS, history, soft deletion and restore', async t => {
    const { run } = await fixture(t);
    const volume = await run('volume.create', { title: '第一卷' });
    let c = await run('chapter.create', { title: '第一章', volumeId: volume.id, content: '雨夜，访客敲门。' });
    assert.equal((await run('chapter.get', { chapterId: c.id, start: 2, maxChars: 3 })).content, '，访客');
    await assert.rejects(run('chapter.update', { chapterId: c.id, content: 'bad' }), { code: 'REVISION_REQUIRED' });
    c = await run('chapter.update', { chapterId: c.id, expectedRevision: c.revision, expectedHash: c.contentHash, patch: { oldText: '访客', newText: '猫' } });
    await assert.rejects(run('chapter.update', { chapterId: c.id, expectedRevision: 1, content: 'bad' }), { code: 'CONFLICT' });
    await assert.rejects(run('chapter.update', { chapterId: c.id, expectedRevision: c.revision, patch: { oldText: '不存在', newText: '' } }), { code: 'PATCH_CONFLICT' });
    await assert.rejects(run('chapter.delete', { chapterId: c.id, expectedRevision: c.revision }), { code: 'CONFIRM_REQUIRED' });
    c = await run('chapter.delete', { chapterId: c.id, expectedRevision: c.revision, confirm: true });
    assert.equal((await run('chapter.list')).length, 0);
    c = await run('chapter.restore', { chapterId: c.id, expectedRevision: c.revision, targetRevision: 1 });
    assert.equal((await run('chapter.get', { chapterId: c.id })).content, '雨夜，访客敲门。');
    assert.equal((await run('chapter.history', { chapterId: c.id })).length, 4);
  });

  test('chapter.diff compares retained snapshots, counts all changes and never substitutes a cleaned revision',async t=>{
    const {run,agent,novel,root}=await fixture(t);
    const {id:chapterId}=await run('chapter.create',{title:'灯',content:'甲\r\n中间\r\n乙'});
    const diff=(args={})=>run('chapter.diff',{chapterId,...args},agent);
    await assert.rejects(diff(),{code:'NOT_FOUND'});
    await run('chapter.update',{chapterId,expectedRevision:1,content:'丙\n中间\n丁\n戊'},agent);
    await run('chapter.update',{chapterId,expectedRevision:2,title:'灯塔'},agent);
    const unchanged=await diff();
    assert.deepEqual([unchanged.fromRevision,unchanged.toRevision,unchanged.changed,unchanged.hunks],[2,3,false,[]]);
    assert.equal((await diff({fromRevision:1,toRevision:1})).changed,false);
    const history=await run('chapter.history',{chapterId});
    const limited=await diff({fromRevision:1,toRevision:2,maxChanges:1});
    assert.deepEqual(limited,{chapterId,title:'灯塔',fromRevision:1,toRevision:2,
      fromTimestamp:history[0].timestamp,toTimestamp:history[1].timestamp,changed:true,
      summary:{changedHunks:2,addedLines:3,removedLines:2,truncated:true},
      hunks:[{index:0,oldLine:1,newLine:1,before:['甲'],after:['丙']}]});
    assert.deepEqual((await diff({toRevision:2})).hunks[1],{index:1,oldLine:3,newLine:3,before:['乙'],after:['丁','戊']});
    assert.equal((await diff({fromRevision:2,toRevision:1})).summary.removedLines,3);
    for(const args of [{maxChanges:0},{maxChanges:101},{toRevision:0},{fromRevision:1.5}])
      await assert.rejects(diff(args),{code:'INVALID_INPUT'});
    const selection={novelId:novel.id,scope:'chapter-history',entityId:chapterId,filter:{mode:'selected',revisions:[2]}};
    const {token}=await run('cleanup.preview',selection);
    await run('cleanup.apply',{...selection,token,confirm:true,requestId:'clean-v2'});
    const before=await storageSnapshot(root);
    assert.equal((await diff()).fromRevision,1);
    for(const args of [{fromRevision:2},{toRevision:2},{toRevision:1},{fromRevision:99},{toRevision:99}])
      await assert.rejects(diff(args),{code:'NOT_FOUND'});
    assert.equal(await storageSnapshot(root),before);
  });

  test('nonempty volume deletion requires explicit policy and chapters remain recoverable', async t => {
    const { run } = await fixture(t);
    const volume = await run('volume.create', { title: '卷一' });
    const ch = await run('chapter.create', { title: '一', volumeId: volume.id, content: '正文' });
    await assert.rejects(run('volume.delete', { volumeId: volume.id, expectedRevision: 1, confirm: true }), { code: 'CHAPTER_POLICY_REQUIRED' });
    await run('volume.delete', { volumeId: volume.id, expectedRevision: 1, confirm: true, chapterPolicy: 'delete' });
    const restored = await run('chapter.restore', { chapterId: ch.id, expectedRevision: 2, targetRevision: 1 });
    assert.equal(restored.deleted, false);
    assert.equal(restored.volumeId, null);
  });
}

// manuscript search
{
  async function fixture(t) {
    const root=await mkdtemp(join(tmpdir(),'cuigengji-find-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),actor={kind:'human',sessionId:'find-author'};
    const novelId=(await store.dispatch('novel.create',{title:'查找验收'},actor)).id;
    const call=(action,args={})=>store.dispatch(action,{novelId,...args},actor);
    const a=await call('chapter.create',{title:'雨夜',content:'雨声。雨声。Cat CAT cat\n下一行。'});
    const b=await call('chapter.create',{title:'远行',content:'雨声之后，她离开了。'});
    const trash=await call('chapter.create',{title:'旧稿',content:'雨声不应参与替换'});
    await call('chapter.delete',{chapterId:trash.id,expectedRevision:trash.revision,confirm:true});
    const read=id=>call('chapter.get',{chapterId:id,maxChars:200000});
    return {root,store,actor,novelId,call,a,b,trash,read};
  }

  test('literal matching treats regex/$ syntax literally, handles Unicode/CRLF, and paginates without losing counts',()=>{
    assert.deepEqual(replaceLiteral('[a]. [a]. $&','[a].','$&'),{content:'$& $& $&',count:2});
    assert.deepEqual(replaceLiteral('CAT Cat cat','cat','猫'),{content:'猫 猫 猫',count:3});
    assert.equal(replaceLiteral('CAT Cat cat','cat','猫',true).count,1);
    assert.deepEqual(replaceLiteral('猫猫','猫','猫'),{content:'猫猫',count:0});
    assert.deepEqual(replaceLiteral('abc','', '猫'),{content:'abc',count:0});
    const chapter={id:'c',title:'一',revision:2,contentHash:'hash',content:'🙂雨\r\n雨'+ '雨'.repeat(70),order:0};
    const result=findProse([chapter],'雨',false,60,10);
    assert.equal(result.total,72);assert.equal(result.matches.length,10);assert.equal(result.chapters[0].count,72);
    assert.equal(findProse([chapter],'🙂').matches[0].end,2);
    assert.equal(findProse([chapter],'雨').matches[1].start,5);
  });

  test('find searches live prose only in directory order; chapter/offset/case scopes are read-only',async t=>{
    const {root,call,a,b,trash}=await fixture(t);
    const before=await storageSnapshot(root);
    const result=await call('chapter.find',{query:'雨声',limit:2,offset:1});
    assert.equal(result.total,3);assert.deepEqual(result.matches.map(m=>m.chapterId),[a.id,b.id]);
    assert.deepEqual(result.snapshot.map(c=>c.chapterId),[a.id,b.id]);
    assert.equal((await call('chapter.find',{chapterId:trash.id,query:'雨声'})).total,0);
    assert.equal((await call('chapter.find',{chapterId:a.id,query:'cat'})).total,3);
    assert.equal((await call('chapter.find',{chapterId:a.id,query:'cat',matchCase:true})).total,1);
    assert.equal(await storageSnapshot(root),before);
  });

  test('whole book replace is durable/idempotent, retains histories and preserves referenced settings',async t=>{
    const {root,novelId,call,a,b,trash,read}=await fixture(t);
    const setting=await call('graph.create',{type:'world_entry',name:'雨城',content:'依据正文',factType:'fact',sources:[{chapterId:a.id,revision:1}]});
    const preview=await call('chapter.find',{query:'雨声'});
    const args={query:'雨声',replacement:'风声',expectedSnapshot:preview.snapshot,confirm:true,requestId:'replace-once'};
    const result=await call('chapter.replace',args);
    assert.equal(result.count,3);assert.equal(result.chapters.length,2);
    assert.equal((await read(a.id)).content,'风声。风声。Cat CAT cat\n下一行。');
    assert.equal((await read(trash.id)).content,'雨声不应参与替换');
    assert.equal((await call('chapter.history',{chapterId:b.id,includeContent:true}))[0].content,'雨声之后，她离开了。');
    assert.equal((await call('graph.get',{nodeId:setting.id})).status,'active');
    const history=await call('graph.history',{nodeId:setting.id});assert.equal(history.length,1);
    const bytes=await storageSnapshot(root);
    assert.deepEqual(await call('chapter.replace',args),result);assert.equal(await storageSnapshot(root),bytes);
    assert.equal((await new Store(root).dispatch('chapter.get',{novelId,chapterId:b.id})).content,'风声之后，她离开了。');
    const stats=await call('activity.today');assert.ok(stats);
  });

  test('concurrent edits/new chapters reject the entire replacement and retain every chapter unchanged',async t=>{
    const {root,call,a,b,read}=await fixture(t);
    const preview=await call('chapter.find',{query:'雨声'});
    await call('chapter.update',{chapterId:b.id,expectedRevision:b.revision,append:'AI续写。'});
    const before=await storageSnapshot(root);
    await assert.rejects(()=>call('chapter.replace',{query:'雨声',replacement:'风声',expectedSnapshot:preview.snapshot,confirm:true}),{code:'CONFLICT'});
    assert.equal(await storageSnapshot(root),before);assert.ok((await read(a.id)).content.startsWith('雨声'));
    const fresh=await call('chapter.find',{query:'雨声'});
    await call('chapter.create',{title:'新章',content:'雨声也是新的。'});
    await assert.rejects(()=>call('chapter.replace',{query:'雨声',replacement:'风声',expectedSnapshot:fresh.snapshot,confirm:true}),{code:'CONFLICT'});
  });
}
