import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, readdir, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../src/composition/store.ts';
import {FileTransaction} from '../src/modules/library/transactions/file-transaction.ts';
import {bookPath, fileId, splitWorkspace, readableFileName, validManagedFileName, namedChapterFiles, managedFileKey, storedChapterFile, storedSettingFile, storedPageFile} from '../src/modules/library/records/project-layout.ts';
import {storageSnapshot} from './helpers/storage-snapshot.js';

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {validManagedPath, treeChapterFiles} from '../src/modules/library/records/tree-layout.ts';

// bom storage
{
  async function temporary(t) {
    const parent = await mkdtemp(join(tmpdir(), 'cuigengji-bom-')), root = join(parent, '文本库');
    await mkdir(root);
    t.after(() => rm(parent, {recursive:true, force:true}));
    return root;
  }

  async function fixture(t) {
    const root = await temporary(t), store = new Store(root), actor = {kind:'human', sessionId:'bom-author'};
    const novel = await store.dispatch('novel.create', {title:'书名（2）'}, actor);
    const run = (action, args={}) => store.dispatch(action, {novelId:novel.id, ...args}, actor);
    await run('binding.set');
    const chapter = await run('chapter.create', {title:'第一章', content:'雨后的街道。'});
    await run('chapter.update', {chapterId:chapter.id, expectedRevision:chapter.revision, content:'雨后\uFEFF的街道。'});
    const node = await run('graph.create', {type:'character_card', name:'林岚', content:'守夜人。'});
    await run('graph.update', {nodeId:node.id, expectedRevision:node.revision, content:'守夜人，保留旧账册。'});
    await run('preset.set', {expectedRevision:0, preset:{name:'作者文风', enabled:true, blocks:[{identifier:'style', name:'叙事', role:'system', enabled:true, content:'短句。\uFEFF保留这个正文字符。'}]}});
    const plan = await run('planning.apply', {requestId:randomUUID(), operations:[{op:'node.create', ref:'scene', value:{title:'来信', content:'收到一封旧信。'}}]});
    const library = JSON.parse(await readFile(join(root, 'library.json'), 'utf8'));
    return {root, store, actor, novel, chapter, node, plan, base:`novels/${library.directories[novel.id]}`, run};
  }

  async function jsonFiles(root, path='') {
    const result = new Map();
    for (const entry of await readdir(join(root, path), {withFileTypes:true})) {
      const child = path ? `${path}/${entry.name}` : entry.name;
      if (entry.isDirectory()) for (const pair of await jsonFiles(root, child)) result.set(...pair);
      else if (entry.isFile() && entry.name.endsWith('.json')) result.set(child, await readFile(join(root, child), 'utf8'));
    }
    return result;
  }

  test('all partitioned JSON files accept a Windows UTF-8 BOM without changing read bytes or body characters', async t => {
    const {root, store, novel, chapter, node, plan, base, actor} = await fixture(t);
    const before = await store.readStoredWorkspace(), files = await jsonFiles(root);
    for (const [path, text] of files) await writeFile(join(root, path), '\uFEFF'+text);
    const saved = await jsonFiles(root), reopened = new Store(root);
    assert.deepEqual(await reopened.readStoredWorkspace(), before);
    const read = (action, args={}) => reopened.dispatch(action, {novelId:novel.id, ...args}, actor);
    assert.match((await read('preset.read')).content, /。\uFEFF保留/);
    assert.equal((await read('chapter.get', {chapterId:chapter.id})).content, '雨后\uFEFF的街道。');
    assert.equal((await read('graph.get', {nodeId:node.id})).content, '守夜人，保留旧账册。');
    assert.equal((await read('planning.get', {nodeId:plan.mapping.scene})).node.content, '收到一封旧信。');
    assert.deepEqual(await jsonFiles(root), saved, 'reads preserve original BOM bytes for hashes and backups');
    const preset = await read('preset.get');
    await read('preset.set', {expectedRevision:preset.revision, preset:{...preset, name:'新文风'}});
    assert.equal(await readFile(join(root, base, 'preset.json'), 'utf8').then(text=>text.charCodeAt(0)), 123, 'changed JSON uses normal UTF-8');
    const current = await read('novel.get');
    await read('novel.update', {expectedRevision:current.revision, title:'改名后的书'});
    assert.equal((await read('chapter.get', {chapterId:chapter.id})).content, '雨后\uFEFF的街道。');
  });

  test('interrupted transactions accept BOM journals and payloads while verifying their original byte hashes', async t => {
    const root = await temporary(t), transaction = new FileTransaction(root), original = '{"old":true}', content = '\uFEFF{"saved":"正文"}';
    await writeFile(join(root, 'library.json'), original);
    transaction.applyEntry = async () => {throw new Error('模拟写入前中断');};
    await assert.rejects(transaction.commit(new Map([['library.json', content]])), /模拟写入前中断/);
    const journalPath = join(root, 'transaction.pending.json'), text = await readFile(journalPath, 'utf8'), journal = JSON.parse(text);
    await writeFile(journalPath, '\uFEFF'+text);
    const stage = join(root, journal.entries[0].stage);
    await writeFile(stage, content.slice(1));
    await assert.rejects(new FileTransaction(root).recover(), {code:'CORRUPT_STORE'});
    assert.equal(await readFile(join(root, 'library.json'), 'utf8'), original, 'removing a BOM must not bypass staged-content integrity');
    await writeFile(stage, content);
    await new FileTransaction(root).recover();
    assert.equal(await readFile(join(root, 'library.json'), 'utf8'), content);
    await assert.rejects(stat(journalPath), {code:'ENOENT'});
  });

  test('truncated or doubled-BOM JSON remains an explicit error instead of an empty replacement', async t => {
    const {root, store, base, novel, actor} = await fixture(t), path = join(root, base, 'preset.json');
    for (const damaged of ['\uFEFF{"broken":', '\uFEFF\uFEFF{}']) {
      await writeFile(path, damaged);
      await assert.rejects(store.dispatch('preset.read', {novelId:novel.id}, actor), {code:'CORRUPT_STORE'});
      assert.equal(await readFile(path, 'utf8'), damaged);
    }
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

  test('request IDs prevent duplicate creation and reject reuse for different payloads', async t => {
    const { run } = await fixture(t);
    const args = { title: '第一章', content: '正文', requestId: 'new-chapter-1' };
    const first = await run('chapter.create', args);
    assert.deepEqual(await run('chapter.create', args), first);
    assert.equal((await run('chapter.list')).length, 1);
    await assert.rejects(run('chapter.create', { ...args, title: '不同' }), { code: 'REQUEST_ID_REUSED' });
  });

  test('simultaneous stale revisions produce one winner without overwriting it', async t => {
    const { run, root, novel } = await fixture(t);
    const ch = await run('chapter.create', { title: '一', content: '原稿' });
    const second = new Store(root);
    const results = await Promise.allSettled([
      run('chapter.update', { chapterId: ch.id, expectedRevision: 1, content: '作者改稿' }),
      second.dispatch('chapter.update', { novelId: novel.id, chapterId: ch.id, expectedRevision: 1, content: 'Agent 改稿' }),
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.find(r => r.status === 'rejected').reason.code, 'CONFLICT');
    assert.equal((await run('chapter.history', { chapterId: ch.id })).length, 2);
  });
}

// project storage
{
  async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-project-storage-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    const store = new Store(root), actor = {kind:'human', sessionId:'storage-author'};
    const novel = await store.dispatch('novel.create', {title:'小说项目'}, actor);
    await store.dispatch('binding.set', {novelId:novel.id}, actor);
    const run = (action, args={}) => store.dispatch(action, {novelId:novel.id, ...args}, actor);
    const chapter = await run('chapter.create', {title:'原稿',content:'雨落在旧书铺的门前。'});
    const otherChapter = await run('chapter.create', {title:'其他章节',content:'这一章要保持原样。'});
    const memory = await run('graph.create', {type:'character_card',name:'店主',summary:'经营旧书铺',content:'她经营旧书铺，保存账册。',status:'active',factType:'fact',sources:[{chapterId:chapter.id,revision:chapter.revision}]});
    const otherMemory = await run('graph.create', {type:'world_entry',name:'旧城',content:'旧城的钟声仍在。'});
    const initial = await run('planning.apply', {requestId:randomUUID(), operations:[
      {op:'node.create',ref:'main',value:{title:'发现账册',content:'主线原文需要完整保留。'}},
      {op:'page.create',ref:'page',value:{name:'决战推演',summary:'局部工作台'}},
      {op:'node.create',ref:'scene',value:{pageId:'page',title:'夜间潜入',content:'专页的原文也需要保留。'}},
      {op:'decoration.create',ref:'note',value:{pageId:'page',title:'待讨论',content:'谁会首先发现入侵？'}},
    ]});
    const directories=JSON.parse(await readFile(join(root,'library.json'),'utf8')).directories, base=bookPath(novel.id,directories);
    const chapters=JSON.parse(await readFile(join(root,base,'chapters','index.json'),'utf8')), nodes=JSON.parse(await readFile(join(root,base,'settings','index.json'),'utf8')), planning=JSON.parse(await readFile(join(root,base,'planning','index.json'),'utf8'));
    const paths={chapter:storedChapterFile(chapters[chapter.id],chapter.id,5),otherChapter:storedChapterFile(chapters[otherChapter.id],otherChapter.id,5),memory:storedSettingFile(nodes[memory.id],memory.id,5),page:storedPageFile(planning,initial.mapping.page,5),main:storedPageFile(planning,null,5),scene:planning.nodeFiles[initial.mapping.scene],note:planning.decorationFiles[initial.mapping.note]};
    return {root,store,actor,novel,base,run,chapter,otherChapter,memory,otherMemory,initial,paths};
  }

  test('indexes and targeted reads never open unrelated prose, settings, pages or histories',async t=>{
    const {store,run,novel,base,chapter,memory,initial,paths}=await fixture(t),reads=[];
    const read=store.readText.bind(store);store.readText=async path=>{reads.push(path);return read(path);};
    for(const action of ['binding.get','preset.read','novel.handoff','chapter.list','planning.pages','planning.list','graph.list']) {
      reads.length=0;await run(action);
      assert.ok(reads.every(path=>!/^novels\/[^/]+\/(chapters\/|settings\/entries\/|planning\/|history\/)/.test(path)||path.endsWith('/index.json')||path.endsWith('/planning/groups.json')),`${action} must use metadata only`);
    }
    reads.length=0;assert.equal((await run('chapter.get',{chapterId:chapter.id})).content,'雨落在旧书铺的门前。');
    assert.deepEqual(reads.filter(path=>/^novels\/[^/]+\/chapters\/(?!index)/.test(path)),[`${base}/chapters/${paths.chapter}`]);
    assert.ok(reads.every(path=>!path.includes('/history/')));
    reads.length=0;assert.equal((await run('graph.get',{nodeId:memory.id})).content,'她经营旧书铺，保存账册。');
    assert.deepEqual(reads.filter(path=>path.includes('/settings/entries/')),[`${base}/settings/entries/${paths.memory}`]);
    reads.length=0;assert.equal((await run('planning.get',{nodeId:initial.mapping.scene})).node.content,'专页的原文也需要保留。');
    assert.deepEqual(reads.filter(path=>/^novels\/[^/]+\/planning\/(?!index)/.test(path)).sort(),[`${base}/planning/${paths.page}`,`${base}/planning/${paths.scene}`,`${base}/planning/${paths.note}`].sort());
    assert.ok(reads.every(path=>!path.includes('/history/')));
  });

  test('interrupted multi-file commit recovers prose, affected setting and retry identity together',async t=>{
    const {root,store,novel,actor,run,chapter,memory}=await fixture(t);
    const apply=store.transaction.applyEntry.bind(store.transaction);let count=0;
    store.transaction.applyEntry=async(entry,content)=>{await apply(entry,content);if(++count===1)throw new Error('模拟进程在提交中退出');};
    const args={novelId:novel.id,chapterId:chapter.id,expectedRevision:chapter.revision,content:'提交后的完整新正文。',requestId:'interrupted-save'};
    await assert.rejects(store.dispatch('chapter.update',args,actor),/退出/);
    assert.ok(await stat(join(root,'transaction.pending.json')));
    const recovered=new Store(root),result=await recovered.dispatch('chapter.update',args,actor);
    assert.equal(result.revision,chapter.revision+1);
    assert.equal((await recovered.dispatch('chapter.get',{novelId:novel.id,chapterId:chapter.id})).content,args.content);
    const setting=await recovered.dispatch('graph.get',{novelId:novel.id,nodeId:memory.id});
    assert.equal(setting.status,'active');assert.equal(setting.content,'她经营旧书铺，保存账册。');
    assert.equal((await recovered.dispatch('chapter.history',{novelId:novel.id,chapterId:chapter.id})).length,2,'retry must not create another version');
    await assert.rejects(stat(join(root,'transaction.pending.json')),{code:'ENOENT'});
  });

  test('corrupt or escaping transaction payloads fail before any further destination writes',async t=>{
    const {root,store,run,chapter,novel}=await fixture(t),before=await storageSnapshot(root);
    store.transaction.applyEntry=async()=>{throw new Error('停在首次写入之前');};
    await assert.rejects(run('chapter.update',{chapterId:chapter.id,expectedRevision:chapter.revision,content:'准备中的新正文。',requestId:'failed-preflight'}),/首次写入/);
    const journalPath=join(root,'transaction.pending.json'),journalText=await readFile(journalPath,'utf8'),journal=JSON.parse(journalText);
    const stagePath=join(root,journal.entries[0].stage),stageText=await readFile(stagePath,'utf8');
    await writeFile(stagePath,'损坏的暂存内容');
    await assert.rejects(new Store(root).dispatch('novel.list'),{code:'CORRUPT_STORE'});
    assert.equal(await storageSnapshot(root),before);
    await writeFile(stagePath,stageText);journal.entries[0].path='../escape.json';await writeFile(journalPath,JSON.stringify(journal));
    await assert.rejects(new Store(root).dispatch('novel.list'),{code:'CORRUPT_STORE'});
    assert.equal(await storageSnapshot(root),before);
    await writeFile(journalPath,journalText);
    assert.equal((await new Store(root).dispatch('chapter.get',{novelId:novel.id,chapterId:chapter.id})).content,'准备中的新正文。');
  });
}

// project file names
{
  const json = async path => JSON.parse(await readFile(path, 'utf8'));

  async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-file-names-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    const store = new Store(root), actor = {kind:'human', sessionId:'file-name-author'};
    const novel = await store.dispatch('novel.create', {title:'神人 · 合成测试'}, actor);
    const run = (action, args={}) => store.dispatch(action, {novelId:novel.id, ...args}, actor);
    const chapter = await run('chapter.create', {title:'第1章 雨夜来信', content:'正文、换行和版本需要完整保留。\n\n她收到一封信。', requestId:'create-chapter'});
    await run('chapter.update', {chapterId:chapter.id, expectedRevision:1, content:'第二版正文。\n\n她打开了信。'});
    const duplicate = await run('chapter.create', {title:chapter.title, content:'同名章节不能覆盖原文。'});
    const character = await run('graph.create', {type:'character_card', name:'林序', content:'人物全文。', sources:[{chapterId:chapter.id, revision:2}]});
    const setting = await run('graph.create', {type:'world_entry', name:'雾港/码头', content:'世界设定全文。'});
    await run('edge.create', {from:character.id, to:setting.id, name:'居住', content:'人物与地点的关系。'});
    await run('binding.set', {chapterId:chapter.id});
    const plan = await run('planning.apply', {requestId:'create-plan', operations:[
      {op:'page.create', ref:'page', value:{name:'码头决战推演'}},
      {op:'node.create', ref:'main', value:{title:'等待回信', content:'主线全文。'}},
      {op:'node.create', ref:'scene', value:{pageId:'page', title:'收到警报', content:'规划全文。', chapterRefs:[{chapterId:chapter.id, revision:2}], memoryRefs:[character.id], status:'written'}},
      {op:'decoration.create', ref:'note', value:{pageId:'page', title:'未决问题', content:'是谁发出的警报？'}},
    ]});
    return {root, store, actor, novel, run, chapter, duplicate, character, setting, plan};
  }

  async function indexes(root, id) {
    const library = await json(join(root, 'library.json')), base = bookPath(id, library.directories);
    return {library, base, chapters:await json(join(root, base, 'chapters/index.json')), settings:await json(join(root, base, 'settings/index.json')), planning:await json(join(root, base, 'planning/index.json'))};
  }

  async function versionThree(root, state, directories) {
    const files = splitWorkspace(state, directories, 3);
    for (const [path, content] of files) {await mkdir(dirname(join(root, path)), {recursive:true}); await writeFile(join(root, path), content);}
    return files;
  }

  test('readable filenames are Windows-safe, distinct, bounded and retain collision suffixes with long Unicode titles', () => {
    const titles = ['CON', 'NUL.txt', 'LPT¹', '码头/决战:第?一*部. ', '..', '😀'.repeat(200), 'ABC', 'abc'];
    const names = titles.map((title, i) => readableFileName(title, 'id-' + i));
    assert.ok(names.every(validManagedPath)); assert.ok(names.every(name => name.length <= 120));
    assert.ok(names.every(name => !name.includes('\ufffd'))); assert.ok(names[0].startsWith('条目_CON--'));
    assert.ok(names[3].startsWith('码头_决战_第_一_部--')); assert.ok(names[4].startsWith('未命名--'));
    assert.equal(new Set(names.map(managedFileKey)).size, titles.length);
    const title = '😀'.repeat(200), original = readableFileName(title, 'long-id', '未命名章节');
    const duplicate = namedChapterFiles({'long-id':{title}}, {}, [original])['long-id'];
    assert.ok(duplicate.includes('（2）--')); assert.ok(duplicate.length <= 120); assert.notEqual(duplicate, original);
    assert.equal(validManagedFileName('../章节--12345678.json'), false);
    assert.equal(validManagedFileName('index.json'), false);
    const chapter={chapters:{'long-id':{title}}},first=treeChapterFiles(chapter)['long-id'];
    const collided=treeChapterFiles(chapter,{},[first])['long-id'];
    assert.ok(validManagedPath(collided));assert.ok(collided.includes('（2）--'));assert.ok(!collided.includes('\ufffd'));
  });

  test('invalid or duplicate readable mappings and corrupt v3 records fail before writing any novel file', async t => {
    const {root, store, novel, chapter, duplicate} = await fixture(t), index = await indexes(root, novel.id), legacy = join(root, 'bad-v3');
    const expected = await store.load(); await versionThree(legacy, expected, index.library.directories);
    await writeFile(join(legacy, index.base, 'chapters', `${fileId(chapter.id)}.json`), '{}');
    const beforeLegacy = await storageSnapshot(legacy);
    await assert.rejects(new Store(legacy).dispatch('novel.list'), {code:'CORRUPT_STORE'});
    assert.equal(await storageSnapshot(legacy), beforeLegacy); await assert.rejects(stat(join(legacy, 'backups')), {code:'ENOENT'});
    const path = join(root, index.base, 'chapters/index.json');
    for (const file of ['../outside--12345678.json', 'index.json', index.chapters[duplicate.id].file]) {
      index.chapters[chapter.id].file = file; await writeFile(path, JSON.stringify(index.chapters));
      const before = await storageSnapshot(root);
      await assert.rejects(new Store(root).dispatch('chapter.list', {novelId:novel.id}), {code:'CORRUPT_STORE'});
      assert.equal(await storageSnapshot(root), before);
    }
  });

  test('v4 tree migration recovers after a deleted source file and audit verifies old layouts without changing the source', async t => {
    const {root,store,novel}=await fixture(t),expected=await store.load(),directories=(await indexes(root,novel.id)).library.directories;
    for(const version of [3,4,5]){
      const source=join(root,`audit-v${version}`);
      for(const [path,content] of splitWorkspace(expected,directories,version)){await mkdir(dirname(join(source,path)),{recursive:true});await writeFile(join(source,path),content);}
      await writeFile(join(source,bookPath(novel.id,directories),'作者笔记.txt'),'额外资料保持原样');
      const before=await storageSnapshot(source);
      // Keep rehearsal copies under the fixture so t.after removes them even on failure.
      const {stdout} = await promisify(execFile)(process.execPath, ['scripts/check-project-names-migration.mjs', source], {
        cwd: join(import.meta.dirname, '..'), timeout: 60000,
        env: {...process.env, TMPDIR: root, TMP: root, TEMP: root},
      });
      const report=JSON.parse(stdout);assert.equal(report.storageVersion,5);assert.equal(report.logicalDataUnchanged,true);assert.equal(report.backupRoundtrip,true);
      assert.equal(await storageSnapshot(source),before,'Rehearsal must not migrate the source');
      assert.equal(await readFile(join(source,bookPath(novel.id,directories),'作者笔记.txt'),'utf8'),'额外资料保持原样');
    }
    const source=join(root,'interrupted-v4');
    for(const [path,content] of splitWorkspace(expected,directories,4)){await mkdir(dirname(join(source,path)),{recursive:true});await writeFile(join(source,path),content);}
    const migrating=new Store(source),apply=migrating.transaction.applyEntry.bind(migrating.transaction);
    migrating.transaction.applyEntry=async(entry,content)=>{await apply(entry,content);if(content===null)throw Error('目录迁移中断');};
    await assert.rejects(migrating.withLock(()=>migrating.load()),/目录迁移中断/);
    const recovered=new Store(source);assert.deepEqual(await recovered.load(),expected);assert.deepEqual((await recovered.load()).activity,expected.activity);
    assert.equal((await readdir(join(source,'backups'))).filter(name=>name.startsWith('before-content-tree-')).length,1);
    await assert.rejects(stat(join(source,'transaction.pending.json')),{code:'ENOENT'});
  });
}
