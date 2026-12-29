import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {EventEmitter, once} from 'node:events';
import {ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {createExternalAccess} from '../src/composition/external-reader.ts';
import {READER_MODULES} from '../src/modules/workspace/queries/catalog.ts';
import {registerRpcRoute} from '../src/modules/access/rpc/route.ts';
import {MemoryBridge} from '../src/modules/access/mcp/client.ts';
import {Store} from '../src/composition/store.ts';

// external reader
{
  const actor={kind:'human',sessionId:'main-author'};

  const connectorPath=resolve(process.env.CUIGENGJI_TEST_CONNECTOR||'src/modules/access/mcp/external-server.ts');

  async function bytes(root){const result={};async function visit(dir){for(const entry of await readdir(join(root,dir),{withFileTypes:true})){if(entry.name==='.lock')continue;const path=dir?dir+'/'+entry.name:entry.name;if(entry.isDirectory())await visit(path);else if(entry.isFile())result[path]=createHash('sha256').update(await readFile(join(root,path))).digest('hex');}}await visit('');return result;}

  async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'cg-reader-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const libraries=new LibraryService(join(root,'books'),{persist:async()=>{}});await libraries.current.maintenance.ensureReady();
    const store=libraries.current.store,novel=await store.dispatch('novel.create',{title:'合成作品·雾城来信'},actor),other=await store.dispatch('novel.create',{title:'另一部合成作品'},actor);
    const run=(action,args={})=>store.dispatch(action,{novelId:novel.id,...args},actor);
    await run('binding.set',{novelId:other.id});
    const volume=await run('volume.create',{title:'第二卷·内城',order:1});
    const content='合成测试正文😀。测试设备记录：A-61 已下线。林舟和白露一起走下楼梯。\n'+('这一段用于验证按需续读，不是实际小说。'.repeat(900));
    const chapter=await run('chapter.create',{title:'第61章 合成来信',content,volumeId:volume.id,order:0});
    const next=await run('chapter.create',{title:'第62章 合成草稿',content:'尚未改写的合成正文。',volumeId:volume.id,order:1});
    const person=await run('graph.create',{type:'character_card',name:'林舟',aliases:['小舟'],summary:'看守设备记录的人。',content:'当前人物设定：林舟负责核对设备记录。',status:'active',factType:'fact',sources:[{chapterId:chapter.id,revision:1}]});
    const friend=await run('graph.create',{type:'character_card',name:'白露',summary:'同行者，身份仍待讨论。',content:'这是一份尚未确认的角色资料。',status:'unconfirmed',factType:'unconfirmed',knownBy:[person.id]});
    const edge=await run('edge.create',{from:person.id,to:friend.id,name:'同行',content:'两人在楼梯口碰面。',status:'unconfirmed',factType:'plan'});
    await run('chapter.update',{chapterId:chapter.id,expectedRevision:1,append:'\n合成设备备注：待复核。'});
    const page=await run('planning.page.create',{name:'第二卷·内城',summary:'合成规划，用于查阅验收',requestId:crypto.randomUUID()});
    const plan=await run('planning.apply',{requestId:crypto.randomUUID(),operations:[{op:'node.create',ref:'parent',value:{title:'内城行动',pageId:page.id,summary:'计划中的行动',content:'这是未采用的规划，不是已发生的正文。',status:'idea'}},{op:'node.create',ref:'child',value:{title:'下楼核对设备',summary:'查清 A-61 的记录',pageId:page.id,parentId:'parent',memoryRefs:[person.id,friend.id],status:'selected'}},{op:'edge.create',value:{from:'parent',to:'child'}}]});
    await run('preset.set',{expectedRevision:0,preset:{name:'合成文风',enabled:true,blocks:[{identifier:'style',name:'文风',content:'通过人物行动推进场景。',enabled:true}]}});
    let external=createExternalAccess(libraries,{root:join(root,'external'),connectorPath});
    t.after(async()=>external.close());
    const profile=await external.create({name:'合成写手',modules:[...READER_MODULES]});
    const descriptor=()=>readFile(profile.connectionFile,'utf8').then(JSON.parse);
    const raw=async(path,body)=>{const info=await descriptor();const response=await fetch(info.endpoint+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+info.token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,...await response.json()};};
    const connect=async()=>{
      const client=new Client({name:'independent-writer-test',version:'1.0'},{capabilities:{}}),transport=new StdioClientTransport({command:process.execPath,args:[connectorPath,'--connection',profile.connectionFile],stderr:'pipe'});let stderr='';transport.stderr?.on('data',part=>stderr+=part);await client.connect(transport);t.after(()=>client.close());
      const call=async(name,args={})=>{const response=await client.callTool({name,arguments:args});if(response.isError)throw Object.assign(new Error(response.content[0].text),response.structuredContent.error);return JSON.parse(response.content[0].text);};
      return {client,call,stderr:()=>stderr};
    };
    const restart=async()=>{await external.close();external=createExternalAccess(libraries,{root:join(root,'external'),connectorPath});await external.start();return external;};
    return {root,libraries,store,novel,other,run,chapter,next,person,friend,edge,page,plan,profile,descriptor,raw,connect,restart,get external(){return external;}};
  }

  test('standard stdio MCP allows autonomous lookup and records actual reads; direct writes are denied',async t=>{
    const f=await fixture(t),{client,call,stderr}=await f.connect(),before=await bytes(f.store.root);
    const advertised=await client.listTools();assert(advertised.tools.some(tool=>tool.name==='cuigengji_chapter_get'));assert(!advertised.tools.some(tool=>/delete|update|import|restore/.test(tool.name)));
    const novels=await call('cuigengji_novel_list',{query:'雾城'}),novelId=novels.items[0].id;
    const requested=[{kind:'chapter',id:f.chapter.id,maxChars:7},{kind:'setting',id:f.friend.id},
      {kind:'planning',id:f.plan.mapping.parent},{kind:'setting',id:'missing'},{kind:'chapter',id:f.next.id,expectedRevision:99}];
    const batch=await call('cuigengji_context_readMany',{novelId,items:requested});
    assert.deepEqual(batch.items.map(item=>item.id),requested.map(item=>item.id));
    const [first,setting,plan,missing,stale]=batch.items;
    assert.equal(first.revision,2);assert(first.nextStart>0);
    assert.equal(setting.status,'unconfirmed');assert.equal(setting.content,f.friend.content);
    for (const field of ['aliases','storyTime','sources']) assert.deepEqual(setting[field],f.friend[field]);
    for (const hidden of ['factType','knownBy','dependsOn']) assert.equal(Object.hasOwn(setting,hidden),false);
    const edgeRead=await call('cuigengji_edge_get',{novelId,edgeId:f.edge.id});
    assert.equal(edgeRead.name,'同行');assert.equal(edgeRead.content,f.edge.content);
    for (const hidden of ['summary','status','factType','storyTime','aliases','knownBy','dependsOn','sources']) assert.equal(Object.hasOwn(edgeRead,hidden),false);
    assert.equal(plan.status,'idea');assert(plan.content.includes('未采用'));
    assert.equal(missing.error.code,'NOT_FOUND');assert.equal(stale.error.code,'CONFLICT');
    const more=await call('cuigengji_context_readMany',{novelId,items:[{kind:'chapter',id:f.chapter.id,start:first.nextStart,expectedRevision:2,maxChars:20}]});
    assert.equal(first.content+more.items[0].content,(await f.run('chapter.get',{chapterId:f.chapter.id})).content.slice(0,more.items[0].end));
    await assert.rejects(call('cuigengji_graph_updateMany',{novelId,updates:[]}),{code:'READ_ONLY'});
    const hits=await call('cuigengji_chapter_search',{novelId,query:'设备记录'});
    const chapter=await call('cuigengji_chapter_get',{novelId,chapterId:hits.items[0].chapterId,maxChars:200000});assert(chapter.content.includes('A-61'));assert(chapter.content.includes('一起走下楼梯'));
    const characters=await call('cuigengji_graph_list',{novelId,query:'白露'});assert.equal((await call('cuigengji_graph_get',{novelId,nodeId:characters.items[0].id})).status,'unconfirmed');
    const plans=await call('cuigengji_planning_pages',{novelId,query:'内城'});assert.equal((await call('cuigengji_planning_list',{novelId,pageId:plans[0].id})).items.length,2);
    await assert.rejects(call('cuigengji_chapter_delete',{novelId,chapterId:f.chapter.id}),{code:'READ_ONLY'});
    const session=await call('cuigengji_reader_status');
    for(const action of ['chapter.update','chapter.delete','graph.update','graph.delete','planning.apply','novel.focus','preset.import','preset.update','workspace.import','library.change']){
      const denied=await f.raw('/query',{readerSessionId:session.readerSessionId,action,args:{novelId,chapterId:f.chapter.id,content:'不能写入'}});assert.equal(denied.error.code,'READ_ONLY');
    }
    assert.deepEqual(await bytes(f.store.root),before);
    const records=await f.external.records({id:f.profile.id,limit:100});assert(records.items.some(row=>row.action==='chapter.get'&&row.ok&&row.revision===2&&row.returnedChars===chapter.content.length));assert(records.items.some(row=>row.action==='chapter.delete'&&!row.ok));assert(records.items.every(row=>row.actor==='external-agent'));
    const audit=records.items.find(row=>row.action==='context.readMany'&&row.resources?.length===requested.length);
    assert.deepEqual(audit.resources.map(item=>item.id),requested.map(item=>item.id));
    assert(!JSON.stringify(audit).includes(f.friend.content));
    const secret=(await f.descriptor()).token;assert(!JSON.stringify(await f.external.status()).includes(secret));assert(!JSON.stringify(records).includes(secret));assert(!stderr().includes(secret));
  });

  test('initialize guides the reader through scoped directory, retained history and compact read-only diffs',async t=>{
    const f=await fixture(t),{client,call}=await f.connect(),novelId=f.novel.id;
    const target={novelId,chapterId:f.chapter.id};
    const instructions=client.getInstructions();
    for(const name of ['novel_handoff','creativeMemory_read','context_readMany','chapter_update','context_commitBatch','chapter_history','chapter_diff'])
      assert.ok(instructions.includes('cuigengji_'+name),name);
    assert.match(instructions,/expectedRevision/);assert.match(instructions,/requestId/);
    const tools=new Map((await client.listTools()).tools.map(tool=>[tool.name,tool]));
    for(const name of ['cuigengji_chapter_history','cuigengji_chapter_diff'])assert.equal(tools.get(name).annotations.readOnlyHint,true);
    const first=await f.run('volume.create',{title:'第一卷',order:0});
    await f.run('chapter.create',{title:'序',volumeId:first.id,order:10,content:'合成序章'});
    const loose=await f.run('chapter.create',{title:'尾声',order:-1,content:'合成尾声'});
    const before=await bytes(f.store.root);
    const handoff=await call('cuigengji_novel_handoff',{novelId,chapterLimit:2});
    assert.deepEqual(handoff.volumes.map(v=>v.chapterCount),[1,2]);
    assert.equal(handoff.unassignedChapterCount,1);
    assert.deepEqual(handoff.chapters.map(c=>[c.id,c.volumeTitle]),[[f.next.id,'第二卷·内城'],[loose.id,null]]);
    assert.ok(!JSON.stringify(handoff).includes(f.person.content));
    const list=await call('cuigengji_chapter_list',{novelId,volumeId:f.chapter.volumeId});
    assert.deepEqual(Object.keys(list.items[0]).sort(),['charCount','id','order','revision','textCount','title','volumeId','volumeTitle']);
    assert.equal(list.items[0].volumeTitle,'第二卷·内城');
    const full=await call('cuigengji_chapter_list',{novelId,includeMeta:true,query:'第61章'});
    assert.deepEqual(full.items,[(await f.run('chapter.list')).find(c=>c.id===f.chapter.id)]);
    const search=volumeId=>call('cuigengji_chapter_search',{novelId,query:'合成',volumeId});
    assert.deepEqual((await search(null)).items.map(h=>[h.chapterId,h.volumeTitle]),[[loose.id,null]]);
    assert.deepEqual((await search(first.id)).items.map(h=>h.volumeTitle),['第一卷']);
    assert.equal((await call('cuigengji_chapter_search',{...target,query:'合成',volumeId:first.id})).total,0);
    const history=await call('cuigengji_chapter_history',{...target,limit:1});
    assert.deepEqual([history.total,history.nextOffset,history.items[0].revision],[2,1,1]);
    assert.equal(history.items[0].actor.kind,'human');
    assert.doesNotMatch(JSON.stringify(history),/"content"|sessionId|main-author|A-61/);
    const last=await call('cuigengji_chapter_history',{...target,offset:history.nextOffset});
    assert.deepEqual(last.items.map(v=>v.revision),[2]);assert.equal(last.nextOffset,null);
    const diff=await call('cuigengji_chapter_diff',target);
    assert.deepEqual([diff.fromRevision,diff.toRevision,diff.changed],[1,2,true]);
    assert.deepEqual(diff.hunks,[{index:0,oldLine:3,newLine:3,before:[],after:['合成设备备注：待复核。']}]);
    assert.deepEqual(diff,await f.run('chapter.diff',{chapterId:f.chapter.id}));
    await assert.rejects(call('cuigengji_chapter_history',{...target,includeContent:true}),{code:'INVALID_INPUT'});
    await assert.rejects(call('cuigengji_chapter_diff',{...target,maxChanges:101}),{code:'INVALID_INPUT'});
    await assert.rejects(call('cuigengji_chapter_diff',{...target,toRevision:1}),{code:'NOT_FOUND'});
    assert.deepEqual(await bytes(f.store.root),before);
    await f.run('chapter.delete',{chapterId:f.chapter.id,expectedRevision:2,confirm:true});
    for(const name of ['cuigengji_chapter_history','cuigengji_chapter_diff'])
      await assert.rejects(call(name,target),{code:'NOT_FOUND'});
    await f.external.update({id:f.profile.id,expectedRevision:1,permissions:{manuscript:'none'}});
    assert.ok(!(await client.listTools()).tools.some(tool=>/chapter_(history|diff)$/.test(tool.name)));
    await assert.rejects(call('cuigengji_chapter_diff',target),{code:'CAPABILITY_DENIED'});
  });

  test('book scope and module levels govern discovery, paging, saved writes and retries on the same connection',async t=>{
    const f=await fixture(t),{client,call}=await f.connect(),novelId=f.novel.id;
    const notices=new EventEmitter();
    client.setNotificationHandler(ToolListChangedNotificationSchema,()=>{notices.emit('change')});
    await client.listTools();
    const notice=once(notices,'change',{signal:AbortSignal.timeout(8000)});
    const profile=await f.external.update({id:f.profile.id,expectedRevision:1,novelIds:[novelId],permissions:{manuscript:'write',settings:'read',planning:'none',guidance:'none'}});
    await notice;
    const names=async()=>new Set((await client.listTools()).tools.map(tool=>tool.name));
    assert((await names()).has('cuigengji_chapter_update'));assert(!(await names()).has('cuigengji_graph_create'));
    const list=await call('cuigengji_novel_list',{limit:1});assert.equal(list.total,1);assert.equal(list.items[0].id,novelId);assert.equal(list.nextOffset,null);
    for(const [name,args] of [['cuigengji_novel_get',{}],['cuigengji_chapter_get',{chapterId:f.chapter.id}],['cuigengji_context_readMany',{items:[{kind:'chapter',id:f.chapter.id}]}]]){
      await assert.rejects(call(name,{...args,novelId:f.other.id}),{code:'CAPABILITY_DENIED'});
    }
    const newChapter={title:'外部交稿',content:'保存的正文',novelId,requestId:'one-create'};
    await assert.rejects(call('cuigengji_chapter_create',{...newChapter,novelId:f.other.id}),{code:'CAPABILITY_DENIED'});
    const chapter=await call('cuigengji_chapter_create',newChapter);
    assert.deepEqual(await call('cuigengji_chapter_create',newChapter),chapter);
    const edit={novelId,chapterId:chapter.id,expectedRevision:1,append:'。',requestId:'once'};
    const changed=await call('cuigengji_chapter_update',edit);assert.equal(changed.revision,2);
    assert.deepEqual(await call('cuigengji_chapter_update',edit),changed);
    await assert.rejects(call('cuigengji_chapter_update',{...edit,requestId:'stale'}),{code:'CONFLICT'});
    assert.equal((await f.run('chapter.get',{chapterId:chapter.id})).content,'保存的正文。');
    const patches=[{oldText:'正文',newText:'原稿'},{oldText:'保存的',newText:''}];
    const partial={novelId,chapterId:chapter.id,expectedRevision:2,requestId:'patches',patches};
    for(const invalid of [{patches:[]},{patches:Array(51).fill(patches[0])},{append:'冲突'}])
      await assert.rejects(call('cuigengji_chapter_update',{...partial,...invalid}),{code:'INVALID_INPUT'});
    assert.equal((await call('cuigengji_chapter_update',partial)).revision,3);
    const batchEdit={action:'chapter.update',args:{chapterId:chapter.id,expectedRevision:3,patches:[{oldText:'原稿',newText:'定稿'}]}};
    const edited=await call('cuigengji_context_commitBatch',{novelId,items:[batchEdit],requestId:'batch-patches'});
    assert.equal(edited.items[0].revision,4);
    assert.equal((await f.run('chapter.get',{chapterId:chapter.id})).content,'定稿。');
    await assert.rejects(call('cuigengji_graph_create',{novelId,type:'world_entry',name:'不能写',requestId:'blocked'}),{code:'READ_ONLY'});
    const folder=await f.run('graph.group.create',{name:'山门势力',summary:'外部归类测试'});
    const otherFolder=await f.run('graph.group.create',{name:'城内线索',summary:'第二目录'});
    const planFolder=await f.run('planning.group.create',{name:'第二幕',summary:'规划归类测试',pageId:f.page.id,requestId:crypto.randomUUID()});
    await assert.rejects(call('cuigengji_graph_move',{novelId,requestId:'blocked-move',groupId:folder.id,members:[{id:f.person.id,expectedRevision:f.person.revision}]}),{code:'READ_ONLY'});
    await assert.rejects(call('cuigengji_edge_create',{novelId,requestId:'blocked-edge',from:f.person.id,to:f.friend.id,name:'禁止连线'}),{code:'READ_ONLY'});
    const rights=await f.external.update({id:profile.id,expectedRevision:profile.revision,permissions:{manuscript:'read',settings:'write',planning:'write',guidance:'write'}});
    await assert.rejects(call('cuigengji_chapter_update',{...edit,expectedRevision:2,requestId:'downgraded'}),{code:'READ_ONLY'});
    const toolsAfter=await names();
    for(const expected of ['cuigengji_graph_move','cuigengji_edge_create','cuigengji_edge_update','cuigengji_edge_delete'])assert(toolsAfter.has(expected),expected);
    const card=await call('cuigengji_graph_create',{novelId,type:'world_entry',name:'山门',groupId:folder.id,requestId:'new-card'});
    assert.equal(card.groupId,folder.id);
    const movedOne=await call('cuigengji_graph_update',{novelId,nodeId:card.id,expectedRevision:card.revision,groupId:otherFolder.id,requestId:'refile-card'});
    assert.equal(movedOne.groupId,otherFolder.id);
    const movedBatch=await call('cuigengji_graph_move',{novelId,requestId:'move-card',groupId:folder.id,members:[{id:card.id,expectedRevision:movedOne.revision}]});
    assert.equal(movedBatch[0].groupId,folder.id);
    assert.equal((await call('cuigengji_graph_updateMany',{novelId,requestId:'edit-cards',updates:[{nodeId:card.id,expectedRevision:movedBatch[0].revision,summary:'山路的入口'}]})).items[0].changed,true);
    const link=await call('cuigengji_edge_create',{novelId,requestId:'new-edge',from:f.person.id,to:card.id,name:'守卫',content:'林舟曾驻守山门'});
    assert.equal(link.name,'守卫');
    const updatedLink=await call('cuigengji_edge_update',{novelId,requestId:'edit-edge',edgeId:link.id,expectedRevision:link.revision,content:'林舟三年前驻守山门'});
    assert.equal(updatedLink.content,'林舟三年前驻守山门');
    await assert.rejects(call('cuigengji_edge_delete',{novelId,requestId:'del-edge-no-confirm',edgeId:link.id,expectedRevision:updatedLink.revision,confirm:false}),{code:'INVALID_INPUT'});
    const deletedLink=await call('cuigengji_edge_delete',{novelId,requestId:'del-edge',edgeId:link.id,expectedRevision:updatedLink.revision,confirm:true});
    assert.equal(deletedLink.deleted,true);
    assert.equal((await f.run('graph.get',{nodeId:card.id})).deleted,false);
    const plan=await call('cuigengji_planning_apply',{novelId,requestId:'scene',operations:[
      {op:'node.create',ref:'scene',value:{title:'再访山门',pageId:f.page.id,groupId:planFolder.id}},
      {op:'node.create',ref:'followup',value:{title:'入山查账',pageId:f.page.id,groupId:planFolder.id}},
      {op:'edge.create',value:{from:'scene',to:'followup',type:'next',label:'顺线推进'}},
    ]});
    const sceneDetail=await call('cuigengji_planning_get',{novelId,nodeId:plan.mapping.scene});
    assert.equal(sceneDetail.node.title,'再访山门');
    assert.equal(sceneDetail.node.groupId,planFolder.id);
    assert.equal(sceneDetail.flow.next[0].id,plan.mapping.followup);
    const atomic=await call('cuigengji_context_commitBatch',{novelId,requestId:'atomic-graph-edge',items:[
      {action:'graph.create',ref:'guard',args:{type:'character_card',name:'门卫',groupId:folder.id}},
      {action:'edge.create',ref:'watch',args:{from:{$ref:'guard'},to:card.id,name:'看守'}},
      {action:'graph.move',args:{groupId:otherFolder.id,members:[{id:{$ref:'guard'}}]}},
    ]});
    assert.equal((await f.run('graph.get',{nodeId:atomic.items[0].id})).groupId,otherFolder.id);
    assert.equal((await f.run('edge.get',{edgeId:atomic.items[1].id})).name,'看守');
    await assert.rejects(call('cuigengji_context_commitBatch',{novelId,requestId:'no-delete-in-batch',items:[
      {action:'edge.delete',args:{edgeId:atomic.items[1].id,expectedRevision:1,confirm:true}},
    ]}),{code:'INVALID_INPUT'});
    const memory=await call('cuigengji_creativeMemory_read',{novelId});
    await call('cuigengji_creativeMemory_update',{novelId,requestId:'style',expectedRevision:memory.revision,expectedHash:memory.contentHash,append:'此后用有限视角。'});
    assert.match((await call('cuigengji_creativeMemory_read',{novelId,full:true})).content,/有限视角/);
    assert.equal((await call('cuigengji_guidance_read',{novelId,section:'core'})).mode,'read-write');
    const audit=await f.external.records({id:profile.id});assert(audit.items.some(row=>row.action==='chapter.update'&&row.ok&&row.actor==='external-agent'));
    assert.equal((await f.run('binding.get')).novelId,f.other.id);
    await f.restart();assert((await names()).has('cuigengji_graph_update'));
    await assert.rejects(f.external.update({id:profile.id,expectedRevision:1,novelIds:null}),{code:'CONFLICT'});
    await f.external.update({id:profile.id,expectedRevision:rights.revision,permissions:{manuscript:'none',settings:'none',planning:'none',guidance:'none'}});
    assert(!(await names()).has('cuigengji_novel_list'));await assert.rejects(call('cuigengji_novel_list',{}),{code:'CAPABILITY_DENIED'});
    const create={requestId:'assistant-creation',name:'限定连接',novelIds:[novelId],permissions:{settings:'read'}};
    const issued=await f.external.create(create);assert.equal((await f.external.create(create)).id,issued.id);
    await assert.rejects(f.external.create({...create,novelIds:null}),{code:'REQUEST_ID_REUSED'});
    await f.external.revoke({id:issued.id,expectedRevision:issued.revision});
    await assert.rejects(f.external.create(create),{code:'NOT_FOUND'});
  });

  test('stdio uses live grants for atomic edits and never exposes private comments implicitly',async t=>{
    const f=await fixture(t),{client,call}=await f.connect(),novelId=f.novel.id,chapterId=f.next.id;
    const target={novelId,chapterId},batch='cuigengji_context_commitBatch';
    const names=async()=>new Map((await client.listTools()).tools.map(tool=>[tool.name,tool]));
    const legacy=await f.external.create({name:'普通只读连接'});
    assert.equal(legacy.permissions.annotations,'none');
    const pair=await f.run('annotation.create',{chapterId,chapterRevision:1,start:0,end:4,quote:'尚未改写',content:'去掉草稿提示'});
    const update={action:'chapter.update',args:{chapterId,expectedRevision:1,content:'灯光照着岸边。'}};
    const resolve={action:'annotation.resolve',args:{chapterId,annotationId:pair.id,expectedRevision:1}};
    const args={novelId,requestId:'finish-review',items:[update,resolve]};
    assert(!(await names()).has(batch));
    await assert.rejects(call(batch,args),{code:'READ_ONLY'});
    const change=(revision,permissions)=>f.external.update({id:f.profile.id,expectedRevision:revision,novelIds:[novelId],permissions});
    await change(1,{manuscript:'write',settings:'none',planning:'none',annotations:'none',guidance:'none'});
    const tools=await names();
    assert(tools.has(batch));assert(!tools.has('cuigengji_annotation_list'));
    assert.doesNotMatch(JSON.stringify(tools.get(batch).inputSchema),/annotation\.resolve|graph\.create|planning\.apply/);
    await assert.rejects(call('cuigengji_annotation_list',target),{code:'CAPABILITY_DENIED'});
    await assert.rejects(call(batch,args),{code:'CAPABILITY_DENIED'});
    await assert.rejects(call(batch,{...args,novelId:f.other.id,items:[update]}),{code:'CAPABILITY_DENIED'});
    await assert.rejects(call(batch,{...args,items:[{...update,args:{...update.args,actor:'human'}}]}),{code:'INVALID_INPUT'});
    assert.equal((await f.run('chapter.get',{chapterId})).revision,1);
    await change(2,{annotations:'write'});
    assert((await names()).has('cuigengji_annotation_reply'));
    assert.equal((await call('cuigengji_annotation_list',target)).items[0].content,'去掉草稿提示');
    const result=await call(batch,args);
    assert.deepEqual(await call(batch,args),result);
    assert.equal(result.items[1].resolved,true);
    assert.equal((await f.run('chapter.get',{chapterId})).revision,2);
    assert.equal((await call('cuigengji_annotation_list',{...target,status:'resolved'})).total,1);
    for(const action of ['edge.create','graph.move','edge.delete','chapter.delete','annotation.delete','context.commitBatch'])
      await assert.rejects(call(batch,{...args,items:[{action,args:{}}]}),{code:'CAPABILITY_DENIED'});
    const restricted=await change(3,{manuscript:'none',settings:'write',planning:'write'});
    assert.equal(restricted.permissions.annotations,'none');
    await assert.rejects(call(batch,args),{code:'CAPABILITY_DENIED'});
    const disallowed={action:'graph.create',args:{name:'错位',type:'world_entry',sources:[{chapterId,revision:2}]}};
    await assert.rejects(call(batch,{...args,items:[disallowed]}),{code:'INVALID_INPUT'});
    await assert.rejects(call('cuigengji_graph_create',{novelId,requestId:'source',...disallowed.args}),{code:'INVALID_INPUT'});
    assert.doesNotMatch(JSON.stringify((await names()).get(batch).inputSchema),/chapterRefs|sources|annotation\.create/);
    const audit=await f.external.records({id:f.profile.id});
    assert(audit.items.some(row=>row.action==='context.commitBatch'&&row.ok&&row.actor==='external-agent'));
    assert.doesNotMatch(JSON.stringify(audit),/去掉草稿提示|灯光照着岸边/);
    assert.equal((await f.run('binding.get')).novelId,f.other.id);
  });

  test('author can disable and revoke a connection even when the library needs repair',async t=>{
    const f=await fixture(t);let route;
    registerRpcRoute({connection:{fetch:{register:value=>route=value}}},{dataRoot:f.store.root,external:f.external,maintenance:{ensureReady:async()=>{throw Object.assign(Error('合成库等待检查'),{code:'UPGRADE_REQUIRED'});}}});
    const rpc=async(action,args={})=>(await (await route.fetch(new Request('http://localhost/api/cuigengji/dispatch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',method:'cuigengji/dispatch',rpcId:'author-external-test',payload:{action,args}})}))).json()).result;
    assert.equal((await rpc('external.create',{name:'不能新增'})).error.code,'UPGRADE_REQUIRED');
    assert.equal((await rpc('external.status')).ok,true);
    const disabled=await rpc('external.update',{id:f.profile.id,expectedRevision:1,enabled:false});assert.equal(disabled.ok,true);assert.equal(disabled.value.enabled,false);
    const revoked=await rpc('external.revoke',{id:f.profile.id,expectedRevision:disabled.value.revision});assert.equal(revoked.ok,true);assert.equal(revoked.value.revoked,true);
  });
}

// mcp
{
  function fixture(options = {}) {
    const bindings = new Map([['session-a', 'novel-a'], ['session-b', 'novel-b']]);
    const calls = [];
    const store = {
      async dispatch(action, args, actor) {
        if (action === 'binding.get') return { novelId: bindings.get(actor.sessionId) };
        calls.push({ action, args, actor });
        return { action, args, actor };
      },
    };
    return { bridge: new MemoryBridge(store, options), calls, bindings };
  }

  test('SDK stdio roundtrip pins actor and novel to the host session', async t => {
    const { bridge, calls } = fixture();
    t.after(() => bridge.close());
    const result = await bridge.call('session-a', 'graph.create', {
      name: '许宁', content: '人物正文', actor: { kind: 'human' }, sessionId: 'session-b',
    });
    assert.equal(result.args.novelId, 'novel-a');
    assert.equal(result.args.content, '人物正文');
    assert.deepEqual(result.actor, { kind: 'agent', sessionId: 'session-a' });
    assert.equal(result.args.actor, undefined);
    assert.equal(result.args.sessionId, undefined);
    assert.equal(calls.length, 1);
    await assert.rejects(bridge.call('session-a', 'graph.list', { novelId: 'novel-b' }), /其他小说/);
    await assert.rejects(bridge.call('session-a', 'chapter.update', {}), /不允许/);
    await assert.rejects(bridge.call('unbound', 'graph.list', {}), /尚未绑定/);
  });

  test('bridge rejects unscoped HTTP calls and cancellation; disposal revokes connections', async () => {
    const { bridge } = fixture();
    await bridge.start();
    const unauthorized = await fetch(bridge.endpoint, { method: 'POST', body: '{}' });
    assert.equal(unauthorized.status, 401);
    const controller = new AbortController();
    controller.abort(new Error('停止写作'));
    await assert.rejects(bridge.call('session-a', 'graph.list', {}, { signal: controller.signal }), /停止写作/);
    await bridge.close();
    assert.equal(bridge.tokens.size, 0);
    await assert.rejects(bridge.call('session-a', 'graph.list'), /已关闭/);
  });

  test('real persistent store CRUD over MCP preserves revision conflicts and delete confirmation', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'cuigengji-mcp-'));
    const store = new Store(directory);
    const bridge = new MemoryBridge(store);
    t.after(async () => { await bridge.close(); await rm(directory, { recursive: true, force: true }); });
    const actor = { kind: 'human', sessionId: 'real-session' };
    const novel = await store.dispatch('novel.create', { title: '都市夜谈' }, actor);
    await store.dispatch('binding.set', { novelId: novel.id }, actor);
    const node = await bridge.call('real-session', 'graph.create', {
      type: 'character_card', name: '许宁', summary: '深夜归人', content: '正文设定',
    });
    const updated = await bridge.call('real-session', 'graph.update', {
      nodeId: node.id, expectedRevision: node.revision, summary: '发现都市传说的人',
    });
    assert.equal(updated.revision, node.revision + 1);
    const versions=await bridge.call('real-session','graph.history',{nodeId:node.id});
    assert.deepEqual(versions.map(v=>v.revision),[1,2]);
    assert.ok(versions.every(v=>!('content' in v)));
    await assert.rejects(bridge.call('real-session','graph.history',{nodeId:node.id,includeContent:true}),/revision/);
    assert.deepEqual((await bridge.call('real-session','graph.history',{nodeId:node.id,revision:1,includeContent:true})).map(v=>v.content),['正文设定']);
    const edge = await bridge.call('real-session', 'edge.create', {
      from: node.id, to: node.id, name: '自省',
    });
    assert.deepEqual(await bridge.call('real-session', 'edge.get', { edgeId: edge.id }), edge);
    await assert.rejects(bridge.call('real-session', 'graph.update', {
      nodeId: node.id, expectedRevision: node.revision, content: '不应覆盖',
    }), /版本已变化/);
    await assert.rejects(bridge.call('real-session', 'graph.delete', {
      nodeId: node.id, expectedRevision: updated.revision,
    }), /confirm/);
    const deleted = await bridge.call('real-session', 'graph.delete', {
      nodeId: node.id, expectedRevision: updated.revision, confirm: true,
    });
    assert.equal(deleted.deleted, true);
    assert.deepEqual(await bridge.call('real-session', 'graph.list'), []);
    assert.equal((await bridge.call('real-session', 'graph.get', { nodeId: node.id })).content, '正文设定');
  });
}
