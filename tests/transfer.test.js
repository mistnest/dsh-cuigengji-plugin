import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, mkdir, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {previewTavern, parseTavernFile, crc32} from '../src/modules/workspace/transfer/formats/tavern.ts';
import {Store} from '../src/composition/store.ts';
import {randomUUID, createHash} from 'node:crypto';
import {TransferService} from '../src/modules/library/archives/transfer-service.ts';
import {registerRpcRoute} from '../src/modules/access/rpc/route.ts';
import {TOOL_ACTIONS} from '../src/modules/access/catalog/actions.ts';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';

// tavern import
{
  const card = { spec:'chara_card_v2',spec_version:'2.0',data:{name:'林素',description:'守夜人',personality:'沉静',scenario:'雨夜',first_mes:'谁？',mes_example:'示例',system_prompt:'保留但不注入',extensions:{unknown:{a:1}},character_book:{name:'雨城',entries:[{keys:['雨城'],content:'终年下雨',enabled:true},{keys:['旧城'],content:'废弃设定',enabled:false}]}} };

  function chunk(type, data) {
    const buffer=Buffer.alloc(12+data.length);buffer.writeUInt32BE(data.length);buffer.write(type,4);data.copy(buffer,8);buffer.writeUInt32BE(crc32(buffer.subarray(4,-4)),buffer.length-4);return buffer;
  }

  function png(chunks) {
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),...chunks,chunk('IEND',Buffer.alloc(0))]);
  }

  const textChunk = (key,data) => chunk('tEXt',Buffer.from(`${key}\0${Buffer.from(JSON.stringify(data)).toString('base64')}`));

  test('Tavern V1/V2 and world info preserve prose, disabled entries and raw extensions',()=>{
    const p=previewTavern({json:card});assert.equal(p.nodes.length,3);
    assert.match(p.nodes[0].content,/性格\n\n沉静/);assert.doesNotMatch(p.nodes[0].content,/保留但不注入/);
    assert.equal(p.nodes[2].status,'retired');assert.deepEqual(p.raw,card);
    assert.equal(previewTavern({json:{name:'甲',description:'乙'}}).format,'chara_card_v1');
    const w=previewTavern({json:{entries:{'0':{key:['城'],comment:'城池',content:'城市',disable:true,keysecondary:['雨'],extensions:{custom:true}}}},fileName:'城市.json'});
    assert.equal(w.nodes.length,1);assert.equal(w.nodes[0].name,'城池');assert.equal(w.nodes[0].status,'retired');assert.equal(w.nodes[0].sourceIndex,1);
    assert.deepEqual(w.nodes[0].aliases,['城']);
    assert.equal(previewTavern({json:{name:'书',description:'简介',entries:[]}}).format,'world_info');
  });

  test('PNG reads Unicode card data and prefers ccv3; corrupt and plain PNG fail clearly',()=>{
    const v3={...card,spec:'chara_card_v3',spec_version:'3.0'};
    const image=png([textChunk('chara',card),textChunk('ccv3',v3)]);
    assert.equal(previewTavern({pngBase64:image.toString('base64')}).format,'chara_card_v3');
    image[22]^=1;assert.throws(()=>parseTavernFile({pngBase64:image.toString('base64')}),/校验/);
    assert.throws(()=>parseTavernFile({pngBase64:png([]).toString('base64')}),/普通 PNG/);
    assert.throws(()=>parseTavernFile({pngBase64:png([]).subarray(0,15).toString('base64')}),/截断/);
  });

  test('Import is human-only, confirmed, atomic, selected and idempotent; backup preserves original JSON',async t=>{
    const root=await mkdtemp(join(tmpdir(),'tavern-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root), human={kind:'human',sessionId:'author'};
    const novel=await store.dispatch('novel.create',{title:'测试'},human);
    const args={novelId:novel.id,json:card};
    const preview=await store.dispatch('tavern.preview',args,human);
    assert.equal((await store.dispatch('graph.list',{novelId:novel.id},human)).length,0);
    await assert.rejects(store.dispatch('tavern.import',args,human),{code:'CONFIRM_REQUIRED'});
    const confirmed={...args,confirm:true,fingerprint:preview.fingerprint};
    await assert.rejects(store.dispatch('tavern.import',confirmed,{kind:'agent'}),{code:'HUMAN_REQUIRED'});
    await assert.rejects(store.dispatch('tavern.import',{...confirmed,selected:[0,999]},human),{code:'INVALID_INPUT'});
    assert.equal((await store.dispatch('graph.list',{novelId:novel.id},human)).length,0);
    await assert.rejects(store.dispatch('tavern.import',{...confirmed,fingerprint:'wrong'},human),{code:'CONFLICT'});
    const first=await store.dispatch('tavern.import',{...confirmed,selected:[0,2]},human);assert.equal(first.imported,2);
    const second=await store.dispatch('tavern.import',confirmed,human);assert.equal(second.imported,1);assert.equal(second.skipped,2);
    const backup=await store.dispatch('novel.export',{novelId:novel.id},human);
    assert.deepEqual(backup.novel.tavernSources[preview.fingerprint].raw,card);
    const otherRoot=await mkdtemp(join(tmpdir(),'tavern-backup-'));t.after(()=>rm(otherRoot,{recursive:true,force:true}));
    const other=new Store(otherRoot);await other.dispatch('novel.import',{backup},human);
    assert.deepEqual((await other.dispatch('novel.export',{novelId:novel.id},human)).novel.tavernSources,backup.novel.tavernSources);
  });
}

// transfer rpc
{
  test('transfer RPC works before binding a session, validates envelopes and stays off Agent tool actions', async t => {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-transfer-rpc-')); t.after(() => rm(root, {recursive: true, force: true}));
    const store = new Store(root), transfer = new TransferService(store);
    let route; registerRpcRoute({connection: {fetch: {register: value => {route = value;}}}}, {dispatch: (...args) => store.dispatch(...args), dataRoot: root, transfer});
    const call = async (action, args = {}) => {const response = await route.fetch(new Request('http://localhost/api/cuigengji/dispatch', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({type: 'client-request', method: 'cuigengji/dispatch', rpcId: 'test', payload: {action, args}})})); return (await response.json()).result;};
    const file = {name: '章节.txt', text: '第一章 来信\n\n　　她打开信封。'};
    assert.equal((await call('transfer.catalog')).ok, true);
    const inspect = await call('transfer.inspect', {file}); assert.equal(inspect.ok, true); assert.equal(inspect.value.kind, 'chapters');
    const options = {mode: 'copy', title: '新小说'}, preview = await call('transfer.preview', {file, options});
    const imported = await call('transfer.import', {file, options, proof: preview.value.proof, requestId: randomUUID()});
    assert.equal(imported.ok, true); assert.equal((await call('transfer.catalog')).value.books[0].title, '新小说');
    assert.equal((await call('transfer.unknown')).ok, false);
    assert.equal(Object.values(TOOL_ACTIONS).flat().some(a => a.startsWith('transfer.')), false);
  });
}

// transfer
{
  const actor = {kind: 'human', sessionId: 'transfer-author'};

  async function setup(t) {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-transfer-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    const source = new Store(join(root, 'source')), target = new Store(join(root, 'target'));
    const n = await source.dispatch('novel.create', {title: '雨城来信'}, actor), n2 = await source.dispatch('novel.create', {title: '独立作品'}, actor);
    const call = (action, args = {}) => source.dispatch(action, {novelId: n.id, ...args}, actor);
    const v = await call('volume.create', {title: '第一卷'});
    const c = await call('chapter.create', {title: '第一章 来信', content: '她打开了信。', volumeId: v.id});
    await call('chapter.update', {chapterId: c.id, expectedRevision: c.revision, content: '她在雨中打开了信。'});
    const otherChapter = await call('chapter.create', {title: '第二章 尚未发生', content: '不应带走的正文。'});
    const g = await call('graph.group.create', {name: '雨城'});
    const world = await call('graph.create', {name: '雨城旧港', type: 'world_entry', content: '港口的详细设定。', status: 'unconfirmed', groupId: g.id, sources: [{chapterId: c.id, revision: 1}]});
    const person = await call('graph.create', {name: '林澈', type: 'character_card', content: '林澈的人物正文。', status: 'unconfirmed', groupId: g.id, dependsOn: [world.id], knownBy: [world.id], sources: [{chapterId: c.id, revision: 1}]});
    const edge = await call('edge.create', {from: person.id, to: world.id, name: '居住于', content: '她生于旧港。', status: 'unconfirmed', sources: [{chapterId: c.id, revision: 1}]});
    const page = await call('planning.page.create', {name: '码头决战', requestId: randomUUID()});
    const plan = await call('planning.apply', {requestId: randomUUID(), operations: [
      {op: 'node.create', ref: 'a', value: {title: '潜入码头', summary: '先拿到信', content: '讨论过程', pageId: page.id, position: {x: -200, y: 20}, memoryRefs: [person.id], chapterRefs: [{chapterId: c.id, revision: 1}], status: 'written'}},
      {op: 'node.create', ref: 'b', value: {title: '反派设伏', pageId: page.id}},
      {op: 'edge.create', value: {from: 'a', to: 'b'}},
      {op: 'decoration.create', value: {kind: 'frame', title: '阶段一', pageId: page.id}},
      {op: 'decoration.create', value: {kind: 'note', content: '待讨论的选择', pageId: page.id}},
    ]});
    await call('preset.set', {expectedRevision: 0, preset: {name: '作者要求', enabled: true, blocks: [{identifier: 'voice', name: '声音', content: '使用修改后的写作要求。', enabled: true}], raw: {content: '原始要求'}}});
    await call('binding.set', {novelId: n.id});
    const targetNovel = await target.dispatch('novel.create', {title: '目标作品'}, actor);
    const to = new TransferService(target), from = new TransferService(source);
    const packet = async selection => {const result = await from.export({selection}); return {name: result.filename, text: result.content};};
    const importFile = async (file, options) => {const preview = await to.preview({file, options}); return to.import({file, options, proof: preview.proof, requestId: randomUUID()}, actor);};
    return {root, source, target, n, n2, c, v, person, world, edge, g, page, plan, otherChapter, targetNovel, from, to, packet, importFile};
  }

  test('select works and restore with IDs and history; duplicate identical restores skip and conflicts block atomically', async t => {
    const s = await setup(t), file = await s.packet({kind: 'works', novelIds: [s.n.id]});
    const report = await s.importFile(file, {mode: 'restore'});
    assert.equal(report.counts.works, 1); assert.deepEqual((await s.target.load()).novels[s.n.id], (await s.source.load()).novels[s.n.id]);
    assert.equal((await s.importFile(file, {mode: 'restore'})).skipped.length, 1);
    const old = await s.target.dispatch('novel.get', {novelId: s.n.id}, actor);
    await s.target.dispatch('novel.update', {novelId: s.n.id, title: '本地更新', expectedRevision: old.revision}, actor);
    const preview = await s.to.preview({file, options: {mode: 'restore'}});
    assert.equal(preview.valid, false);
    const before = await s.target.load(); await assert.rejects(s.to.import({file, proof: preview.proof, options: {mode: 'restore'}, requestId: randomUUID()}), /冲突/);
    assert.deepEqual(await s.target.load(), before);
  });

  test('dependency closure copies evidence, groups, edges and remaps every reference without confirming imported settings', async t => {
    const s = await setup(t), selection = {kind: 'memory', novelId: s.n.id, nodeIds: [s.person.id], includeDependencies: true};
    const report = await s.from.exportPreview({selection}); assert.equal(report.dependencies.length, 2);
    const result = await s.importFile(await s.packet(selection), {mode: 'copy', targetId: s.targetNovel.id, selection: {...selection, novelId: s.n.id}});
    const target = (await s.target.load()).novels[s.targetNovel.id], person = Object.values(target.nodes).find(n => n.name === '林澈'), world = Object.values(target.nodes).find(n => n.name === '雨城旧港');
    assert.notEqual(person.id, s.person.id); assert.deepEqual(person.dependsOn, [world.id]); assert.deepEqual(person.knownBy, [world.id]);
    assert.equal(person.groupId, world.groupId); assert.notEqual(person.groupId, s.g.id); assert.equal(person.status, 'unconfirmed');
    assert.equal(target.chapters[person.sources[0].chapterId].versions[0].revision, person.sources[0].revision);
    const edge = Object.values(target.edges)[0]; assert.equal(edge.from, person.id); assert.equal(edge.to, world.id);
    assert.equal(Object.values(target.chapters).some(c => c.title === s.otherChapter.title), false); assert.equal(result.counts.memory, 2);
  });

  test('TXT and Markdown export/import preserve chapters and body text, and raw text can create a work', async t => {
    const s = await setup(t);
    for (const format of ['txt', 'md']) {
      const output = await s.from.export({selection: {kind: 'chapters', novelId: s.n.id}, format});
      const file = {name: output.filename, text: output.content}, inspection = s.to.inspect({file});
      assert.equal(inspection.catalog.books[0].chapters.length, 2);
      const result = await s.importFile(file, {mode: 'copy', title: '正文' + format});
      const n = (await s.target.load()).novels[result.novelIds[0]]; assert.equal(Object.values(n.chapters)[0].content, '她在雨中打开了信。');
    }
    const result = await s.importFile({name: '片段.txt', text: '　　这是一个保留缩进的片段。\n\n　　第二段。'}, {mode: 'copy', title: '新作品'});
    assert.equal(Object.values((await s.target.load()).novels[result.novelIds[0]].chapters).length, 1);
  });

  test('partial TXT and Markdown chapter exports preserve original chapter numbers and descriptive filenames', async t => {
    const s = await setup(t);
    const call = (action, args = {}) => s.source.dispatch(action, {novelId: s.n.id, ...args}, actor);
    const c3 = await call('chapter.create', {title: '雨夜归港', content: '第三章正文。'});
    const c4 = await call('chapter.create', {title: '雾中灯塔', content: '第四章正文。'});
    const subsetTxt = await s.from.export({selection: {kind: 'chapters', novelId: s.n.id, chapterIds: [c3.id, c4.id]}, format: 'txt'});
    assert.equal(subsetTxt.filename, '雨城来信-正文(2章).txt');
    assert.match(subsetTxt.content, /第3章 雨夜归港/);
    assert.match(subsetTxt.content, /第4章 雾中灯塔/);
    assert.doesNotMatch(subsetTxt.content, /第1章/);
    const singleMd = await s.from.export({selection: {kind: 'chapters', novelId: s.n.id, chapterIds: [c3.id]}, format: 'md'});
    assert.equal(singleMd.filename, '雨城来信-雨夜归港.md');
    assert.match(singleMd.content, /## 雨夜归港/);
    const fullTxt = await s.from.export({selection: {kind: 'chapters', novelId: s.n.id}, format: 'txt'});
    assert.equal(fullTxt.filename, '雨城来信-正文.txt');
  });

  test('preview proof blocks target edits and content changes; no partial import or automatic overwrite', async t => {
    const s = await setup(t), file = await s.packet({kind: 'memory', novelId: s.n.id}), options = {mode: 'copy', targetId: s.targetNovel.id};
    const preview = await s.to.preview({file, options});
    await s.target.dispatch('chapter.create', {novelId: s.targetNovel.id, title: '新章节', content: '新正文'}, actor);
    const before = await s.target.load();
    await assert.rejects(s.to.import({file, options, proof: preview.proof, requestId: randomUUID()}), /已变化/);
    assert.deepEqual(await s.target.load(), before);
  });

  test('integrity failures, invalid references and empty selections fail without changing the target', async t => {
    const s = await setup(t), file = await s.packet({kind: 'works', novelIds: [s.n.id]});
    const value = JSON.parse(file.text); value.payload.projects[0].title = '篡改';
    const before = await s.target.load(); assert.throws(() => s.to.inspect({file: {name: 'bad.json', json: value}}), /校验/);
    await assert.rejects(s.from.export({selection: {kind: 'chapters', novelId: s.n.id, chapterIds: []}}), /至少选择/);
    await assert.rejects(s.from.export({selection: {kind: 'works', novelIds: []}}), /至少选择/);
    assert.deepEqual(await s.target.load(), before);
  });

  test('interrupted workspace commit recovers attachments, books and the retry receipt as one transaction', async t => {
    const s = await setup(t), audit = 'audit/' + 'b'.repeat(64) + '.jsonl';
    await mkdir(join(s.source.root, 'audit')); await writeFile(join(s.source.root, audit), 'new audit\n');
    const output = await s.from.export({selection: {kind: 'workspace'}}), file = {name: output.filename, text: output.content}, options = {mode: 'restore'};
    const preview = await s.to.preview({file, options}), args = {file, options, proof: preview.proof, requestId: randomUUID()};
    const apply = s.target.transaction.applyEntry.bind(s.target.transaction);
    s.target.transaction.applyEntry = async (entry, content) => {if (entry.path === 'library.json') throw new Error('simulated interruption'); return apply(entry, content);};
    await assert.rejects(s.to.import(args, actor), /simulated interruption/);
    const recovered = new Store(s.target.root), service = new TransferService(recovered), result = await service.import(args, actor);
    assert.equal(result.repeated, true); assert.equal(await readFile(join(s.target.root, audit), 'utf8'), 'new audit\n');
    assert.equal(Object.keys((await recovered.load()).novels).length, 3);
  });
}

// work data
{
  const checksum=b=>{b.sha256=createHash('sha256').update(JSON.stringify(b.payload)).digest('hex');return b;};

  async function setup(t){const root=await mkdtemp(join(tmpdir(),'cuigengji-data-'));t.after(()=>rm(root,{recursive:true,force:true}));const source=new Store(join(root,'source')),target=new Store(join(root,'target'));const actor={kind:'human',sessionId:'author'};const n=await source.dispatch('novel.create',{title:'工作数据测试作品'},actor);await source.dispatch('binding.set',{novelId:n.id},actor);const c=await source.dispatch('chapter.create',{title:'第一章',content:'原稿'},actor);await source.dispatch('chapter.update',{chapterId:c.id,expectedRevision:c.revision,content:'修改后的正文'},actor);await mkdir(join(source.root,'audit'));await writeFile(join(source.root,'audit','a'.repeat(64)+'.jsonl'),'test audit\n');return {source,target,actor,n,from:new WorkData(source),to:new WorkData(target)};}

  test('tampered and path traversal archives reject before changing target',async t=>{const {target,from,to}=await setup(t);const before=await target.load(),backup=await from.export();backup.payload.files[0].path='../escape.json';await assert.rejects(to.import(backup),/校验/);checksum(backup);await assert.rejects(to.import(backup),/路径/);assert.deepEqual(await target.load(),before);});
}
