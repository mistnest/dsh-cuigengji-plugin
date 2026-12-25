import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, readdir, writeFile, rm, symlink, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, dirname, basename} from 'node:path';
import {createHash} from 'node:crypto';
import {Store} from '../src/composition/store.ts';
import {UpgradeCoordinator} from '../src/modules/library/upgrade/upgrade.ts';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {ordinaryBindings} from '../src/modules/workspace/novels/session/state.ts';
import {backupParent, verifyUpgradeBackup} from '../src/modules/library/upgrade/backup.ts';
import {splitWorkspace, fileId} from '../src/modules/library/records/project-layout.ts';

// upgrade readiness
{
  const empty=()=>({schemaVersion:1,novels:{},bindings:{},requests:{}});

  const actor={kind:'human',sessionId:'readiness-test'};

  const hash=value=>createHash('sha256').update(value).digest('hex');

  async function temporary(t){
    const parent=await mkdtemp(join(tmpdir(),'cuigengji-readiness-')),root=join(parent,'data');
    await mkdir(root);
    t.after(async()=>{
      assert.equal(dirname(resolve(parent)),resolve(tmpdir()));
      assert.ok(basename(parent).startsWith('cuigengji-readiness-'));
      await rm(parent,{recursive:true,force:true});
    });
    return {parent,root};
  }

  async function put(root,path,value){await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),JSON.stringify(value));}

  async function snapshot(root){
    const result={};
    async function scan(path=''){
      for(const entry of await readdir(join(root,path),{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;})){
        const file=path?`${path}/${entry.name}`:entry.name;
        if(file==='.lock'||file==='runtime/upgrade.json')continue;
        if(entry.isDirectory())await scan(file);
        else if(entry.isFile())result[file]=hash(await readFile(join(root,file)));
      }
    }
    await scan();return result;
  }

  test('both Store entry points preserve orphaned projects, including old accidentally empty indexes',async t=>{
    const {root}=await temporary(t),store=new Store(root),book=await store.dispatch('novel.create',{title:'不能变成孤儿的作品'},actor);
    await store.dispatch('chapter.create',{novelId:book.id,title:'正文',content:'必须保留的正文'},actor);
    const originalLibrary=JSON.parse(await readFile(join(root,'library.json'),'utf8'));
    await rm(join(root,'library.json'));
    const before=await snapshot(root);
    await assert.rejects(store.load(),{code:'UPGRADE_SOURCE_MISSING'});
    await assert.rejects(store.dispatch('novel.list'),{code:'UPGRADE_SOURCE_MISSING'});
    await assert.rejects(new WorkData(store).status(),{code:'UPGRADE_SOURCE_MISSING'});
    const libraries=new LibraryService(root,{persist:async()=>{}}),status=await libraries.status();
    assert.equal(status.novels,null);assert.equal(status.error.code,'UPGRADE_SOURCE_MISSING');
    assert.deepEqual(await snapshot(root),before);
    for(let i=0;i<2;i++){
      const result=await new UpgradeCoordinator(new Store(root)).start();
      assert.equal(result.error.code,'UPGRADE_SOURCE_MISSING');
      assert.deepEqual(await snapshot(root),before);
    }
    await put(root,'library.json',{...originalLibrary,novels:{},directories:{}});
    await assert.rejects(new Store(root).load(),{code:'UPGRADE_SOURCE_MISSING'});
    await assert.rejects(new Store(root).readStoredWorkspace(),{code:'UPGRADE_SOURCE_MISSING'});
  });

  test('a missing modern index never falls back to an older single-file snapshot',async t=>{
    const {root}=await temporary(t),store=new Store(root),fixture=resolve('tests/fixtures/public-0.3.13/store.json');
    await writeFile(join(root,'store.json'),await readFile(fixture,'utf8'));
    const migrated=await new UpgradeCoordinator(store).start();
    assert.equal(migrated.status,'ready',JSON.stringify(migrated.error));
    const added=await store.dispatch('novel.create',{title:'迁移后新增作品'},actor);
    assert.ok(added.id);
    await rm(join(root,'library.json'));const before=await snapshot(root);
    const result=await new UpgradeCoordinator(new Store(root)).start();
    assert.equal(result.status,'failed');assert.equal(result.error.code,'UPGRADE_SOURCE_MISSING');
    assert.deepEqual(await snapshot(root),before);
    await assert.rejects(new Store(root).load(),{code:'UPGRADE_SOURCE_MISSING'});
    const recovery=new Store(root);
    await assert.rejects(recovery.restoreIndexCopy(false),{code:'INVALID_INPUT'});
    assert.equal((await recovery.restoreIndexCopy(true)).novels,3);
    assert.equal((await new UpgradeCoordinator(recovery).start()).status,'ready');
    const files=await snapshot(root);delete files['library.json'];
    const generation='runtime/head.json';
    assert.notEqual(files[generation],before[generation],'restoring the published index commits a new activity read generation');
    assert.equal(JSON.parse(await readFile(join(root,generation),'utf8')).state,'clean');
    delete files[generation];delete before[generation];assert.deepEqual(files,before);
  });

  test('real contention reports the current attempt alongside the previous success and retries without restart',async t=>{
    const {root}=await temporary(t),writer=new Store(root);
    const good=await new UpgradeCoordinator(writer).ensureReady();
    const release=await writer.acquire(),reader=new UpgradeCoordinator(new Store(root,{lockTimeoutMs:100}));
    try {
      await assert.rejects(reader.ensureReady(),e=>e.details.reason==='STORE_BUSY' && e.details.stage==='prepare');
      const failed=await reader.status();assert.equal(failed.status,'failed');assert.equal(failed.lastSuccessfulAt,good.completedAt);
      assert.equal((JSON.parse(await readFile(join(root,'runtime/upgrade.json'),'utf8'))).status,'ready');
    } finally {await release();}
    assert.equal((await reader.ensureReady()).status,'ready');
  });

  test('retrying a corrupt source can recover in the same process after the source is repaired',async t=>{
    const {root}=await temporary(t);await writeFile(join(root,'store.json'),'{invalid');
    const coordinator=new UpgradeCoordinator(new Store(root));
    assert.equal((await coordinator.start()).status,'failed');
    await put(root,'store.json',empty());
    const result=await coordinator.ensureReady();assert.equal(result.status,'ready');
    assert.equal((await coordinator.verify()).verified,true);
  });

  test('physical aliases share one readiness attempt while prompt and status can return before the writer opens',async t=>{
    const {parent,root}=await temporary(t),alias=join(parent,'alias');
    await symlink(root,alias,process.platform==='win32'?'junction':'dir');
    const stores=[new Store(root),new Store(alias)];
    const gate=Promise.withResolvers(),entered=Promise.withResolvers();
    let attempts=0;
    for(const store of stores){
      const acquire=store.acquire.bind(store);
      store.acquire=async(...args)=>{attempts++;entered.resolve();await gate.promise;return acquire(...args);};
    }
    const [a,b]=stores.map(store=>new UpgradeCoordinator(store));
    const first=a.start();await entered.promise;
    const second=b.start();assert.equal(await b.readyForChat(),false);assert.equal((await b.status()).status,'pending');
    gate.resolve();const reports=await Promise.all([first,second]);
    assert.equal(attempts,1);assert.ok(reports.every(r=>r.status==='ready'));
    assert.equal(reports[0].storeUUID,reports[1].storeUUID);
  });
}

// upgrade
{
  const currentVersion = JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;

  async function temporary(t) {
    const parent = await mkdtemp(join(tmpdir(), 'cuigengji-upgrade-')), root = join(parent,'data');
    await mkdir(root); t.after(() => rm(parent, {recursive:true, force:true})); return root;
  }

  async function currentRoot(t) {
    const root = await temporary(t);
    const store = new Store(root), author = {kind:'human', sessionId:'upgrade-author'};
    const novel = await store.dispatch('novel.create', {title:'升级验收'}, author);
    const chapter = await store.dispatch('chapter.create', {novelId:novel.id, title:'第一章', content:'正文不会丢失。'}, author);
    const updated = await store.dispatch('chapter.update', {novelId:novel.id, chapterId:chapter.id, expectedRevision:chapter.revision, content:'正文的第二个版本。'}, author);
    await store.dispatch('graph.create', {novelId:novel.id, type:'character_card', name:'主角', content:'设定正文。', sources:[{chapterId:chapter.id, revision:updated.revision}]}, author);
    await writeFile(join(root, 'author-extra.txt'), '作者额外文件');
    return {root, store, novel};
  }

  test('startup upgrade backs up current data, verifies the logical state, and is idempotent', async t => {
    const {root, store, novel} = await currentRoot(t);
    const before = await store.load(), coordinator = new UpgradeCoordinator(new Store(root));
    const result = await coordinator.start();
    assert.equal(result.status, 'ready');
    assert.equal(result.migrated, false);
    assert.deepEqual(result.summary.counts, {novels:1, chapters:1, chapterVersions:2, recycledChapters:0, settings:1, planningNodes:0, bindings:0, requests:0});
    assert.equal(result.beforeStateDigest, result.afterStateDigest);
    assert.ok(result.backupPath);
    assert.equal(await readFile(join(result.backupPath, 'data', 'author-extra.txt'), 'utf8'), '作者额外文件');
    const verified = await coordinator.verify({expectedVersion:currentVersion, expectedDataRoot:root, expectedNovelIds:[novel.id]});
    assert.equal(verified.verified, true);
    const backupPath = result.backupPath;
    const second = new UpgradeCoordinator(new Store(root));
    assert.equal((await second.start()).backupPath, backupPath);
    assert.equal((await readdir(backupParent(root))).length,1,'a normal restart reuses the existing backup');
    assert.deepEqual(await new Store(root).load(), before);
  });

  test('failed migration remains queryable and never publishes an empty library', async t => {
    const root = await temporary(t);
    await writeFile(join(root, 'store.json'), JSON.stringify({schemaVersion:1, novels:{broken:{id:'broken', title:'坏数据'}}, bindings:{}, requests:{}}));
    const coordinator = new UpgradeCoordinator(new Store(root)), result = await coordinator.start();
    assert.equal(result.status, 'failed');
    assert.equal((await coordinator.status()).status, 'failed');
    await assert.rejects(coordinator.ensureReady(), error => error.code === 'UPGRADE_REQUIRED');
    await assert.rejects(stat(join(root, 'library.json')), {code:'ENOENT'});
    const status = await coordinator.verify(); assert.equal(status.verified, false);
  });

  async function publicState() {
    const bytes = await readFile(new URL('./fixtures/public-0.3.13/store.json',import.meta.url));
    const provenance = JSON.parse(await readFile(new URL('./fixtures/public-0.3.13/provenance.json',import.meta.url),'utf8'));
    assert.equal(provenance.synthetic,true); assert.equal(createHash('sha256').update(bytes).digest('hex'),provenance.sha256);
    return JSON.parse(bytes);
  }

  async function seed(root,state,version) {
    if (version === 1) return writeFile(join(root,'store.json'),JSON.stringify(state));
    const directories = Object.fromEntries(Object.keys(state.novels).map((id,i) => [id,version === 2 ? fileId(id) : `合成作品-${i}`]));
    const files = splitWorkspace(state,directories,version === 2 ? 3 : version);
    if (version === 2) {const library = JSON.parse(files.get('library.json')); library.storageVersion = 2; delete library.directories; files.set('library.json',JSON.stringify(library));}
    for (const [path,text] of files) {await mkdir(dirname(join(root,path)),{recursive:true}); await writeFile(join(root,path),text);}
  }

  for (const version of [1,2,3,4]) test(`public 0.3.13 data and physical v${version} retain complete history, recycled prose, pages, groups, presets, originals and IDs`,async t => {
    const state = await publicState(), root = await temporary(t); await seed(root,state,version);
    await mkdir(join(root,'extra-empty-directory'));
    await writeFile(join(root,'extra-file.txt'),'作者额外记录');
    const store = new Store(root), upgrade = new UpgradeCoordinator(store), result = await upgrade.start();
    assert.equal(result.status,'ready',JSON.stringify(result.error)); assert.equal(result.fromStorageVersion,version);
    assert.deepEqual(await store.readStoredWorkspace(),{...state,bindings:ordinaryBindings(state.bindings)});
    assert.equal((await upgrade.verify({expectedVersion:currentVersion,expectedDataRoot:root,expectedNovelIds:Object.keys(state.novels)})).verified,true);
    const backup = await verifyUpgradeBackup(root,result.backupPath);
    assert.ok(backup.entries.some(e => e.path === 'extra-empty-directory' && e.kind === 'directory'));
    assert.equal(await readFile(join(result.backupPath,'data/extra-file.txt'),'utf8'),'作者额外记录');
    const again = new UpgradeCoordinator(new Store(root)); assert.equal((await again.start()).backupPath,result.backupPath);
    assert.equal((await readdir(backupParent(root))).length,1);
  });

  test('interrupted migration resumes the same complete backup and persisted logical baseline',async t => {
    const root = await temporary(t), state = await publicState(); await seed(root,state,1);
    const store = new Store(root), write = store.transaction.applyEntry.bind(store.transaction); let count = 0;
    store.transaction.applyEntry = async (...args) => {await write(...args); if (++count === 2) throw new Error('模拟写入中断');};
    const failed = await new UpgradeCoordinator(store).start();
    assert.equal(failed.status,'failed'); assert.equal(failed.failedStage,'migrate'); assert.ok(failed.beforeStateDigest);
    assert.ok(await stat(join(root,'transaction.pending.json')));
    const recovered = await new UpgradeCoordinator(new Store(root)).start();
    assert.equal(recovered.status,'ready',JSON.stringify(recovered.error)); assert.equal(recovered.fromStorageVersion,1);
    assert.equal(recovered.backupPath,failed.backupPath); assert.equal(recovered.beforeStateDigest,failed.beforeStateDigest);
    assert.deepEqual(await new Store(root).readStoredWorkspace(),{...state,bindings:ordinaryBindings(state.bindings)});
    assert.equal((await readdir(backupParent(root))).length,1);
  });

  test('corrupt input is backed up before failure and logical loss blocks readiness',async t => {
    const root = await temporary(t); await writeFile(join(root,'store.json'),'{invalid');
    const failed = await new UpgradeCoordinator(new Store(root)).start();
    assert.equal(failed.status,'failed'); assert.equal(await readFile(join(failed.backupPath,'data/store.json'),'utf8'),'{invalid');
    await assert.rejects(stat(join(root,'library.json')),{code:'ENOENT'});
    const another = await temporary(t), state = await publicState(); await seed(another,state,1);
    const store = new Store(another), load = store.load.bind(store);
    store.load = async () => {const state = await load(); delete state.novels[Object.keys(state.novels)[0]]; return state;};
    assert.equal((await new UpgradeCoordinator(store).start()).error.code,'UPGRADE_CONTENT_MISMATCH');
  });

  test('an interrupted upgrade with a damaged completed backup stops without replacing its recovery snapshot',async t => {
    const root = await temporary(t); await seed(root,await publicState(),1);
    const store = new Store(root); store.load = async () => {throw new Error('模拟进入迁移前中断');};
    const first = await new UpgradeCoordinator(store).start(); assert.equal(first.status,'failed');
    await writeFile(join(first.backupPath,'data/store.json'),'corrupted-backup');
    const second = await new UpgradeCoordinator(new Store(root)).start();
    assert.equal(second.status,'failed'); assert.equal(second.error.code,'UPGRADE_BACKUP_INVALID');
    assert.equal(second.backupPath,first.backupPath); assert.equal((await readdir(backupParent(root))).length,1);
    await assert.rejects(stat(join(root,'library.json')),{code:'ENOENT'});
  });
}
