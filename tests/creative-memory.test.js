import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBody, writeBody} from '../src/modules/author-ui/workbench/features/creative-memory/markdown.ts';
import {operations, mergeDocument, label, mergeMemory} from '../src/modules/author-ui/workbench/features/creative-memory/editor.ts';
import {EditorState} from 'prosemirror-state';
import {memoryRead, memoryUpdate, validateCollection, resolveEffectiveCreativeMemory} from '../src/modules/workspace/creative-memory/document.ts';
import {splitMarkdown} from '../src/modules/workspace/creative-memory/model.ts';
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../src/composition/store.ts';
import {Context} from '@deepseek-ai/cordis';
import Projections from '@deepseek-ai/dsh-session-projection';
import {createLiveSession, MemorySessionDataService} from '@deepseek-ai/dsh-agent-loop-testkit';
import Sessions from '@deepseek-ai/dsh-session-store';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import {createSessionPolicy} from '../src/modules/access/dsh/session-policy.ts';
import {registerPrompt} from '../src/modules/access/guidance/prompt.ts';
import {QueryService} from '../src/modules/workspace/queries/service.ts';
import {extractCreativeMemory, copyWork} from '../src/modules/workspace/transfer/copy.ts';
import {recognize} from '../src/modules/workspace/transfer/recognize.ts';
import {selectProjects} from '../src/modules/workspace/transfer/packages.ts';
import {WorkData} from '../src/modules/library/archives/workspace-archive.ts';
import {randomUUID} from 'node:crypto';
import {TransferService} from '../src/modules/library/archives/transfer-service.ts';
import {importPreset, compilePreset} from '../src/modules/workspace/presets/index.ts';

// creative memory markdown
{
  const example=[
    '1. **严守人物知情边界**：严格立足当前视点人物的所见所闻……',
    '2. **符合人际常识与动机**：行动要有缘由。','',
    '**叙事视角（POV）**：写清**「反派」**的动机，以及*（立场）*的变化。','',
    '- 无序','- 第二项','','> 引用，~~删除线~~、`代码`。'
  ].join('\n');

  test('memory parses Chinese punctuation, list and quote marks without source delimiters',()=>{
    const doc=parseBody(example);
    assert.deepEqual(doc.content.content.map(n=>n.type.name),['ordered_list','paragraph','bullet_list','blockquote']);
    assert.equal(doc.firstChild.childCount,2);
    assert.equal(doc.firstChild.firstChild.type.name,'list_item');
    const marked=[];
    doc.descendants(node=>{if(node.isText&&node.marks.length)marked.push([node.marks[0].type.name,node.text]);});
    assert.deepEqual(marked,[['strong','严守人物知情边界'],['strong','符合人际常识与动机'],['strong','叙事视角（POV）'],
      ['strong','「反派」'],['em','（立场）'],['strike','删除线'],['code','代码']]);
    assert.doesNotMatch(doc.textContent,/[*~`#>]|- /);
  assert.equal(writeBody(doc),example);
  assert.ok(parseBody(writeBody(doc)).eq(doc));
});

test('editing inside strong preserves Markdown and leaves untouched source byte-for-byte intact',()=>{
  const state=EditorState.create({doc:parseBody(example)});
  let pos;
  state.doc.descendants((node,start)=>{if(node.text==='严守人物知情边界')pos=start+4;});
  const content=writeBody(state.tr.insertText('的',pos).doc);
  assert.equal(content,example.replace('人物知情','人物的知情'));
  assert.ok(!content.includes('\\'));
  const base=[{id:'a',content:example},{id:'b',content:'  +  **原文**：  \r\n\r\n'}];
  assert.deepEqual(operations(base,[{...base[0],content},{...base[1]}]),[{op:'update',itemId:'a',content}]);
});

test('memory round-trips subheadings, soft breaks, rules, fenced code and literal delimiters',()=>{
  const source='#### 章内提示\n\n一、甲。\n二、乙。\n\n---\n\n```md\n## 原样\n**「原样」**的\n```\n\n`**不加粗**`';
  const doc=parseBody(source);
  assert.equal(doc.firstChild.attrs.level,4);
  assert.equal(doc.child(2).type.name,'horizontal_rule');
  assert.equal(doc.child(3).type.name,'code_block');
  assert.equal(writeBody(doc),source);
  assert.equal(parseBody('\\*\\*原样\\*\\*').firstChild.firstChild.marks.length,0);
});
}

// creative memory sync
{
  const book=()=>({id:'n',revision:1});

  const read=novel=>memoryRead(novel,{view:'full'});

  function commit(novel,ops){
    const {revision,contentHash}=read(novel);
    memoryUpdate(novel,{requestId:crypto.randomUUID(),expectedRevision:revision,expectedHash:contentHash,operations:ops},{kind:'human'});
    return read(novel);
  }

  const sample='前言\n\n# 文风\n\n## 视角\n\n写眼前事。\n\n### 对白\n\n少用副词。';

  test('level changes and title-only edits retain IDs, invalid operations roll back the whole document',()=>{
    const novel=book();
    const initial=commit(novel,splitMarkdown(sample).map(item=>({...item,op:'create'})));
    assert.equal(initial.content,sample);
    const itemId=initial.items[2].id;
    const changed=commit(novel,[{op:'update',itemId,level:1,content:''}]);
    assert.equal(changed.items[2].id,itemId);
    assert.equal(changed.content,sample.replace('## 视角\n\n写眼前事。','# 视角'));
    for(const invalid of [{level:0},{level:4},{level:'2'},{title:'  ',content:'\n'}]){
      assert.throws(()=>commit(novel,[{op:'delete',itemId:initial.items[0].id},{op:'update',itemId,...invalid}]));
      assert.deepEqual(read(novel),changed);
    }
    assert.throws(()=>commit(novel,[{op:'create',title:' ',content:''}]));
    assert.throws(()=>validateCollection({...novel.memoryCollection,items:[{...changed.items[0],level:4}]}));
  });

  const row=id=>({id,title:id,content:'文字',enabled:true});

  test('ID merge keeps local and remote insertions, independent fields and untitled summaries',()=>{
    const [a,b]=['a','b'].map(row),x=row('x'),y=row('y');
    const next=mergeDocument({base:[a,b],rows:[{...a,level:1},x,b]},[y,{...a,title:'改名'},b]);
    assert.deepEqual(next.conflicts,[]);
    assert.deepEqual(next.rows,[y,{...a,title:'改名',level:1},x,b]);
    assert.equal(label({...a,title:'',content:'第一句。第二句。'}),'第一句。');
    assert.equal(label({...a,title:'',content:'字'.repeat(40)}),'字'.repeat(14));
  });
}

// creative memory v20
{
  const author={kind:'human',sessionId:'writer'};

  async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'cg-memory-v20-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root);
    const {id:novelId}=await store.dispatch('novel.create',{title:'合成记忆'},author);
    const call=(action,args={},actor=author)=>store.dispatch(action,{novelId,...args},actor);
    await call('binding.set');
    const read=()=>call('creativeMemory.read',{view:'full'});
    const update=async(payload,actor=author,base)=>{
      const snapshot=await (base??read());
      return call('creativeMemory.update',{requestId:crypto.randomUUID(),expectedRevision:snapshot.revision,
        expectedHash:snapshot.contentHash,...payload},actor);
    };
    return {store,novelId,call,read,update};
  }

  test('Layout v5 saves heading-only parents and Markdown levels to both files, with paused text only in JSON',async t=>{
    const {store,update,read}=await fixture(t);
    const root=join(store.root,'novels','合成记忆');
    const content='# 文风\n\n## 视角\n\n跟随徒弟。\n\n### 对话\n\n留有停顿。';
    await update({content});
    const base=await read();
    assert.deepEqual(base.items.map(i=>i.level),[1,2,3]);
    await update({operations:[
      {op:'update',itemId:base.items[1].id,title:'叙事视角'},
      {op:'create',title:'暂停的标题',level:1,enabled:false}
    ]});
    const saved=JSON.parse(await readFile(join(root,'memory.json'),'utf8'));
    assert.deepEqual(saved.items.map(i=>i.level),[1,2,3,1]);
    assert.deepEqual(saved.items.slice(0,3).map(i=>i.id),base.items.map(i=>i.id));
    assert.equal(saved.items[0].content,'');
    assert.equal(saved.items[3].enabled,false);
    assert.equal(await readFile(join(root,'memory.md'),'utf8'),content.replace('视角','叙事视角'));
    assert.equal((await read()).effective.text,'《文风》\n\n【叙事视角】\n跟随徒弟。\n\n〈对话〉\n留有停顿。');
  });

  const preset={enabled:true,name:'原有预设',blocks:[
    {name:'第一条',identifier:'one',content:'原有写法',enabled:true},
    {name:'暂存',identifier:'two',content:'禁用的写法',enabled:false}
  ]};

  test('DSH next request, disabled edits, switching books, guidance, compaction and permanent empty takeover',async t=>{
    const {store,novelId,call,update,read}=await fixture(t);
    await call('preset.set',{expectedRevision:0,preset});
    const ctx=new Context();
    t.after(()=>ctx.fiber.dispose());
    for(const plugin of [MemorySessionDataService,Projections,Sessions])await ctx.plugin(plugin);
    await ctx.plugin(SystemPrompt,{includeHarnessIdentity:false,includeRuntimeContext:false});
    registerPrompt(ctx,{store});
    const session=await createLiveSession(ctx,{id:author.sessionId});
    const admit=async()=>{
      const assembly=await ctx.systemPrompt.assemble({session,agent:{id:session.id}});
      const updates=assembly.systemUpdates(false);
      for(const {message,intent} of updates)session.append('system/message',{turn:0,step:0,message},intent);
      return updates.flatMap(({message})=>message.source.sections.map(s=>[s.name,s.state]));
    };
    const memory='cuigengji:creative-memory',writing='cuigengji:writing';
    assert.deepEqual(await admit(),[[writing,'active'],[memory,'active']]);
    assert.deepEqual(await admit(),[]);
    const [first,off]=(await read()).items;
    await update({operations:[{op:'update',itemId:off.id,content:'首次转换只改停用内容'}]});
    assert.deepEqual(await admit(),[]);
    await update({operations:[{op:'update',itemId:first.id,content:'新写法'}]});
    assert.deepEqual(await admit(),[[memory,'active']]);
    const base=await read();
    await update({operations:[{op:'update',itemId:off.id,content:'停用期间改稿'}]});
    const edited=await read();
    assert.notEqual(base.contentHash,edited.contentHash);
    assert.equal(base.effective.effectiveHash,edited.effective.effectiveHash);
    assert.deepEqual(await admit(),[]);
    const other=await store.dispatch('novel.create',{title:'另一本'},author);
    await call('binding.set',{novelId:other.id});
    assert.deepEqual(await admit(),[[memory,'retired']]);
    await call('binding.set',{novelId});assert.deepEqual(await admit(),[[memory,'active']]);
    await store.dispatch('guidance.set',{enabled:false},author);
    assert.deepEqual(await admit(),[[writing,'retired'],[memory,'retired']]);
    await store.dispatch('guidance.set',{enabled:true},author);
    assert.deepEqual(await admit(),[[writing,'active'],[memory,'active']]);
    session.append('compaction/summary',{summary:'压缩'});
    assert.deepEqual(await admit(),[[writing,'active'],[memory,'active']]);
    await update({operations:[{op:'setEnabled',itemId:first.id,enabled:false}]});
    assert.deepEqual(await admit(),[[memory,'retired']]);
    await update({operations:[first,off].map(i=>({op:'delete',itemId:i.id}))});
    assert.deepEqual(await admit(),[]);
    assert.equal((await new Store(store.root).readSessionPrompt('writer')).preset.content,'');
    assert.deepEqual(JSON.parse(await readFile(join(store.root,'novels','合成记忆','memory.json'),'utf8')).items,[]);
    assert.equal((await call('preset.get')).enabled,true);
    assert.equal((await call('novel.get')).memoryCollection,undefined);
  });

  test('legacy markdown wins even when empty, imports preserve both levels of disabled switches',()=>{
    const source={id:'a',preset};
    assert.equal(extractCreativeMemory(source),'## 第一条\n\n原有写法');
    assert.equal(extractCreativeMemory({...source,preset:{...preset,enabled:false}}),'');
    assert.equal(resolveEffectiveCreativeMemory({...source,creativeMemory:''}).text,'');
    assert.equal(resolveEffectiveCreativeMemory({...source,creativeMemory:'## 视角\n只看窗外。'}).text,'【视角】\n只看窗外。');
    const nested={data:{enabled:false,prompts:preset.blocks,prompt_order:[{identifier:'two',enabled:true},{identifier:'one',enabled:true}]}};
    const convert=()=>recognize({name:'导入.json',text:JSON.stringify(nested)},{intent:'creativeMemory'}).projects[0];
    assert.equal(extractCreativeMemory(convert()),'');
    nested.data.enabled=true;
    assert.deepEqual(memoryRead(convert(),{view:'full'}).items.map(i=>i.enabled),[false,true]);
    for(const enabled of [false,true]){
      const [project]=recognize({name:'酒馆.json',text:JSON.stringify({enabled,prompts:preset.blocks})},{intent:'creativeMemory'}).projects;
      const imported=copyWork(project,{intent:'creativeMemory'});
      assert.deepEqual(memoryRead(imported,{view:'full'}).items.map(i=>i.enabled),[enabled,false]);
      assert.equal(imported.creativeMemory.includes('禁用的写法'),false);
    }
  });

  test('2000/4000 token budget allows warning, refuses overflow atomically, retains disabled originals',async t=>{
    const {update,read}=await fixture(t);
    await update({operations:[{op:'create',content:'字'.repeat(2001)},{op:'create',content:'文'.repeat(5000),enabled:false}]});
    const base=await read();
    assert.equal(base.effective.warnings.length,1);
    assert.equal(base.effective.text.length,2001);
    await assert.rejects(update({operations:[{op:'setEnabled',itemId:base.items[1].id,enabled:true}]}),{code:'MEMORY_BUDGET'});
    assert.deepEqual(await read(),base);
    assert.equal(base.items[1].content.length,5000);
    const oversized=resolveEffectiveCreativeMemory({id:'big',creativeMemory:'文'.repeat(4001)});
    assert.equal(oversized.text,'');assert.ok(oversized.overBudget);assert.equal(oversized.included.length,0);
  });

  test('configurable memoryPolicy raises or disables token budget across writes, prompts and queries',async t=>{
    const {store,novelId,update,read}=await fixture(t);
    const agent={kind:'agent',sessionId:'writer'};
    await assert.rejects(store.dispatch('memoryPolicy.set',{maxTokens:8000},agent),{code:'HUMAN_REQUIRED'});
    for(const bad of [-1,499,200001,12.5,'8000']){
      await assert.rejects(store.dispatch('memoryPolicy.set',{maxTokens:bad},author),{code:'INVALID_INPUT'});
    }
    await update({operations:[{op:'create',content:'文'.repeat(5000),enabled:false}]});
    const base=await read();
    await assert.rejects(update({operations:[{op:'setEnabled',itemId:base.items[0].id,enabled:true}]}),{code:'MEMORY_BUDGET'});

    const raised=await store.dispatch('memoryPolicy.set',{maxTokens:8000},author);
    assert.deepEqual(raised,{maxTokens:8000});
    await update({operations:[{op:'setEnabled',itemId:base.items[0].id,enabled:true}]});
    const afterRaise=await read();
    assert.equal(afterRaise.effective.tokenLimit,8000);
    assert.equal(afterRaise.effective.overBudget,false);
    assert.equal(afterRaise.effective.text.length,5000);

    const service=new QueryService(store),reader={id:'x',presets:{}};
    const queried=await service.query('creativeMemory.read',{novelId,view:'effective'},reader,['guidance']);
    assert.equal(queried.tokenLimit,8000);
    assert.equal(queried.overBudget,false);
    assert.equal(queried.text.length,5000);

    await store.dispatch('memoryPolicy.set',{maxTokens:0},author);
    await update({operations:[{op:'update',itemId:base.items[0].id,content:'海'.repeat(10000)}]});
    const unlimited=await read();
    assert.equal(unlimited.effective.tokenLimit,0);
    assert.equal(unlimited.effective.overBudget,false);
    assert.deepEqual(unlimited.effective.warnings,[]);
    assert.equal(unlimited.effective.text.length,10000);
  });

  test('human and AI edits rebase by ID, conflicting sentences and destructive AI commands are protected',async t=>{
    const {update,read,call}=await fixture(t);
    const agent={kind:'agent',sessionId:'writer'};
    await update({operations:[{op:'create',content:'看海。'},{op:'create',content:'看山。',enabled:false}]});
    const base=await read(),[a,b]=base.items;
    const draft={base:a,value:{title:'',content:'看渡船。',enabled:true}};
    await update({reason:'作者要求修改',operations:[{op:'update',itemId:b.id,content:'看雾。'}]},agent);
    const current=await read();
    assert.deepEqual(mergeMemory(draft,current.items[0]),draft.value);
    assert.equal(mergeMemory(draft,{...a,content:'看太阳。'}),null);
    assert.equal(mergeMemory(draft,undefined),null);
    await assert.rejects(update({content:''},agent),{code:'HUMAN_REQUIRED'});
    for(const op of [{op:'delete',itemId:a.id},{op:'setEnabled',itemId:b.id,enabled:true}]){
      await assert.rejects(update({operations:[op],reason:'自作主张'},agent),{code:'HUMAN_REQUIRED'});
    }
    await assert.rejects(update({operations:[{op:'create',content:'冲突'}]},author,base),{code:'CONFLICT'});
    assert.equal((await call('creativeMemory.read',{view:'item',itemId:b.id})).content,'看雾。');
    assert.equal((await call('creativeMemory.read',{view:'list'})).items[1].enabled,false);
  });

  test('external guidance grant gates all three views, metadata, hashes and latest changes',async t=>{
    const {update,store,novelId,read}=await fixture(t);
    await update({operations:[{op:'create',title:'雾港视角',content:'只写眼前。'}]});
    const service=new QueryService(store),reader={id:'x',presets:{}};
    const request=(action,args={},grant=false)=>service.query(action,{novelId,...args},reader,grant?['manuscript','guidance']:['manuscript']);
    const base=await read();
    const hidden=JSON.stringify(await request('novel.handoff'));
    for(const word of ['雾港视角','只写眼前',base.contentHash,base.effective.effectiveHash])assert.ok(!hidden.includes(word));
    for(const [action,args] of [['creativeMemory.read',{view:'effective'}],['guidance.read',{section:'creativeMemory'}]]){
      await assert.rejects(request(action,args),{code:'CAPABILITY_DENIED'});
    }
    for(const content of ['只写眼前。','转为第一人称。']){
      if(content!=='只写眼前。')await update({operations:[{op:'update',itemId:base.items[0].id,content}]});
      for(const [action,args] of [['novel.handoff',{}],['creativeMemory.read',{view:'effective'}],['guidance.read',{section:'creativeMemory'}]]){
        const result=await request(action,args,true);
        assert.ok((result.effectiveMemory??result).text.includes(content));
      }
    }
  });
}

// creative memory
{
  async function library(t) {
    const root = await mkdtemp(join(tmpdir(), 'cg-creative-memory-'));
    t.after(()=>rm(root, {recursive:true, force:true}));
    return new Store(root);
  }

  test('legacy preview, one Markdown file, independent edits, rename, export and clear', async t => {
    const store = await library(t), author = {kind:'human',sessionId:'editor'};
    const {id:novelId} = await store.dispatch('novel.create',{title:'试写'},author);
    const call = (action, args={}) => store.dispatch(action,{...args,novelId},author);
    const read = () => call('creativeMemory.read',{full:true});
    const edit = (base, args) => ({requestId:crypto.randomUUID(),expectedRevision:base.revision,expectedHash:base.contentHash,...args});
    await call('preset.set',{expectedRevision:0,preset:{name:'旧规则',enabled:true,blocks:[
      {identifier:'voice',name:'视角',enabled:true,content:'跟着徒弟看。'},
      {identifier:'hidden',name:'停用',enabled:false,content:'不采用。'}]}});
    const selected = await read(), path = join(store.root,'novels','试写','memory.md');
    assert.equal(selected.content,'## 视角\n\n跟着徒弟看。');
    await assert.rejects(readFile(path),{code:'ENOENT'});
    const body = selected.content + '\n\n## 时间\n\n暂时不跳时。';
    const command = edit(selected,{content:body});
    const saved = await call('creativeMemory.update', command);
    assert.deepEqual(await call('creativeMemory.update', command),saved);
    assert.equal(await readFile(path,'utf8'),body);
    assert.equal((await call('preset.read')).enabled,false);
    await assert.rejects(call('creativeMemory.update',edit(selected,{content:''})),{code:'CONFLICT'});
    const outline = await call('novel.handoff');
    assert.equal(outline.creativeMemory.total,2);
    assert.ok(!JSON.stringify(outline).includes('暂时不跳时'));
    const match = await call('creativeMemory.read',{query:'不跳时'});
    assert.deepEqual(match.headings,[{section:1,title:'时间'}]);
    assert.equal((await call('creativeMemory.read',{section:1,expectedHash:match.contentHash})).content,'## 时间\n\n暂时不跳时。');
    await writeFile(path,body+'\n手动改动。');
    await assert.rejects(call('creativeMemory.update',edit(saved,{append:'旧草稿'})),{code:'CONFLICT'});
    await call('novel.update',{expectedRevision:(await call('novel.get')).revision,title:'新书名'});
    const conflict=await call('creativeMemory.read',{view:'full'});
    assert.equal(conflict.projectionConflict,true);
    assert.match(conflict.externalMarkdown,/手动改动/);
    await call('creativeMemory.update',edit(conflict,{content:conflict.externalMarkdown,resolveProjection:true}));
    const after = await read();
    assert.match(after.content,/手动改动/);
    await call('chapter.create',{title:'第一章',content:'合成正文。'});
    const backup = (await call('novel.export')).novel;
    assert.equal(copyWork(backup,{}).creativeMemory,after.content);
    assert.ok(!Object.hasOwn(selectProjects([backup],{kind:'chapters',novelId}).projects[0],'creativeMemory'));
    const restored = await library(t);
    await new WorkData(restored).import(await new WorkData(store).export());
    assert.equal((await restored.dispatch('creativeMemory.read',{novelId,full:true},author)).content,after.content);
    await call('creativeMemory.update',edit(after,{content:''}));
    await assert.rejects(readFile(join(store.root,'novels','新书名','memory.md')),{code:'ENOENT'});
    assert.equal((await new Store(store.root).dispatch('creativeMemory.read',{novelId,full:true},author)).content,'');
    assert.equal((await call('preset.get')).blocks.length,2);
  });
}

// preset import
{
  const actor = {kind: 'human', sessionId: 'preset-import-author'};

  async function setup(t) {
    const root = await mkdtemp(join(tmpdir(), 'cuigengji-preset-import-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    const store = new Store(root), service = new TransferService(store), books = [];
    for (const title of ['作品甲', '作品乙']) {
      const book = await store.dispatch('novel.create', {title}, actor); books.push(book);
      await store.dispatch('chapter.create', {novelId: book.id, title: '第一章', content: `${title}的正文不能改变。`}, actor);
      await store.dispatch('graph.create', {novelId: book.id, name: `${title}的人物`, type: 'character_card', content: '人物设定也不能改变。', status: 'unconfirmed'}, actor);
      await store.dispatch('preset.set', {novelId: book.id, expectedRevision: 0, preset: {name: `${title}的要求`, enabled: true, blocks: [{identifier: 'voice', name: '文风', content: `${title}原有的文风。`, enabled: true}]}}, actor);
    }
    const options = {intent: 'preset', targetId: books[0].id};
    const importFile = async (file, extra = {}) => {const value = {...options, ...extra}, preview = await service.preview({file, options: value}); return service.import({file, options: value, proof: preview.proof, requestId: randomUUID()}, actor);};
    return {store, service, books, options, importFile};
  }

  test('creativeMemory intent imports Markdown, TXT and Tavern presets into creativeMemory without creating chapters', async t => {
    const s = await setup(t), targetId = s.books[0].id;
    const beforeChapters = Object.keys((await s.store.load()).novels[targetId].chapters);
    const mdFile = {name: 'memory.md', text: '## 叙事视角\n\n    固定第三人称有限视角。\n\n## 第一章\n\n绝不能拆成正文章节。'};
    const mdOpts = {intent: 'creativeMemory', targetId, presetPolicy: 'append'};
    const mdPreview = await s.service.preview({file: mdFile, options: mdOpts});
    assert.equal(mdPreview.valid, true); assert.equal(mdPreview.counts.chapters, 0); assert.equal(mdPreview.counts.presets, 1);
    await s.service.import({file: mdFile, options: mdOpts, proof: mdPreview.proof, requestId: randomUUID()}, actor);
    let loaded = (await s.store.load()).novels[targetId];
    assert.deepEqual(Object.keys(loaded.chapters), beforeChapters);
    assert.match(loaded.creativeMemory, /作品甲原有的文风。[\s\S]*固定第三人称有限视角。[\s\S]*绝不能拆成正文章节。/);

    const tavernPreset = {name: '酒馆文风.json', json: {prompts: [{identifier: 'a', name: '文风', content: '少用形容词。'}, {identifier: 'b', name: '节奏', content: '对话简短。'}], prompt_order: [{character_id: 1, order: [{identifier: 'b', enabled: true}, {identifier: 'a', enabled: true}]}]}};
    const jsonOpts = {intent: 'creativeMemory', targetId, orderId: '1', presetPolicy: 'replace'};
    const jsonPreview = await s.service.preview({file: tavernPreset, options: jsonOpts});
    await s.service.import({file: tavernPreset, options: jsonOpts, proof: jsonPreview.proof, requestId: randomUUID()}, actor);
    loaded = (await s.store.load()).novels[targetId];
    assert.deepEqual(Object.keys(loaded.chapters), beforeChapters);
    assert.ok(loaded.creativeMemory.indexOf('对话简短。') < loaded.creativeMemory.indexOf('少用形容词。'));
  });
}

// preset
{
  const raw={name:'写作',temperature:0.8,prompts:[
    {identifier:'a',name:'文风',role:'system',content:'短句'},
    {identifier:'b',name:'叙事',role:'system',content:'保持人物视角'},
    {identifier:'c',name:'宏',role:'system',content:'{{char}}'},
    {identifier:'d',name:'深度',role:'system',content:'尾部',injection_position:1},
    {identifier:'e',name:'角色模拟',role:'assistant',content:'示例'},
    {identifier:'f',name:'聊天',marker:true},
  ],prompt_order:[{character_id:100001,order:['b','a','c','d','e','f'].map(identifier=>({identifier,enabled:true}))}]};

  test('preset import preserves text and order while ignoring Tavern execution rules',()=>{
    const p=importPreset(raw);assert.equal(p.enabled,false);assert.equal(compilePreset(p),'');
    assert.deepEqual(p.blocks.map(b=>b.identifier),['b','a','c','d','e','f']);
    assert.deepEqual(p.blocks.map(b=>b.enabled),[true,true,true,true,true,false]);
    assert.deepEqual(p.raw,raw);p.enabled=true;assert.equal(compilePreset(p),'保持人物视角\n\n短句\n\n{{char}}\n\n尾部\n\n示例');
    assert.throws(()=>importPreset({temperature:1}),/prompts/);
    assert.throws(()=>importPreset({...raw,prompt_order:[{character_id:1,order:[]},{character_id:2,order:[]}]}),/选择排列/);
  });
}
