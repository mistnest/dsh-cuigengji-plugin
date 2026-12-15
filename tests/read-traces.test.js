import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ReadTraceRecorder,readTraces} from '../src/modules/library/records/read-traces.ts';
import {Store} from '../src/composition/store.ts';
import {createSessionPolicy} from '../src/modules/access/dsh/session-policy.ts';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'cuigengji-read-trace-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('recorder defers inspection, clusters by source and session and persists metadata only',async t=>{
  const path=join(await fixture(t),'runtime','read-traces.json');
  const recorder=new ReadTraceRecorder(path,60_000);
  let visited=0;
  recorder.record('chapter.get','book','DSH 对话','session',{
    id:'chapter',title:'灯下',revision:2,get content(){visited++;return '未写完';},nextStart:3,
  },1000);
  assert.equal(visited,0);
  await assert.rejects(stat(path),{code:'ENOENT'});
  recorder.record('chapter.get','book','DSH 对话','session',{id:'chapter',title:'灯下',revision:2,content:'这次写完了'},2000);
  recorder.record('graph.get','book','外部 MCP · 校读','reader',{id:'setting',name:'沈阿渡',revision:3,content:'摆渡人'},2300);
  recorder.record('context.readMany','book','DSH 对话','session',{items:[
    {id:'plan',title:'东栈',kind:'planning',revision:1,content:'去东栈',nextStart:3},
    {id:'missing',kind:'chapter',ok:false},
  ]},3000);
  recorder.record('creativeMemory.read','book','DSH 对话','session',{content:'保留限知视角'},124000);
  recorder.record('chapter.get','book','外部 MCP · 校读','reader',{id:'partial',revision:3,content:'甲乙丙',start:0,nextStart:3,totalLength:8},2400);
  recorder.record('chapter.get','book','外部 MCP · 校读','reader',{id:'partial',revision:3,content:'丙丁戊',start:2,nextStart:5,totalLength:8},2500);
  await recorder.flush();
  const rounds=await new ReadTraceRecorder(path).read('book',20);
  assert.equal(rounds.length,3);
  const dsh=rounds.find(round=>round.startedAt===1000);
  assert.deepEqual(dsh.items.map(item=>[item.kind,item.chars,item.truncated]),[['chapter',5,false],['planning',3,true]]);
  assert.ok(rounds.some(round=>round.source==='外部 MCP · 校读'&&round.items[0].title==='沈阿渡'));
  const partial=rounds.flatMap(round=>round.items).find(item=>item.entityId==='partial');
  assert.equal(partial.chars,5);
  assert.equal(partial.truncated,true);
  assert.doesNotMatch(await readFile(path,'utf8'),/未写完|保留限知视角/);
  assert.deepEqual(await recorder.read('other-book',20),[]);
  for(let i=0;i<24;i++)recorder.record('chapter.get','book','DSH 对话','new-'+i,{id:'chapter',content:'合成正文'},140000+i);
  assert.equal((await recorder.read('book',20)).length,20);
  assert.equal((await recorder.read('book',1))[0].startedAt,140023);
  await recorder.flush();
});

test('DSH dispatch records successful agent reads, coverage stays readable while the main lock is held',async t=>{
  const root=await fixture(t),store=new Store(root);
  const human={kind:'human',sessionId:'author'},agent={kind:'agent',sessionId:'writer'};
  const {id:novelId}=await store.dispatch('novel.create',{title:'潮汛簿'},human);
  const create=name=>store.dispatch('graph.create',{novelId,type:'character_card',name,content:'拿着铜铃'},human);
  const a=await create('林清砚'),b=await create('沈阿渡');
  const policy=createSessionPolicy({store});
  await policy.dispatch('chapter.list',{novelId},agent);
  await policy.dispatch('graph.list',{novelId},agent);
  assert.deepEqual((await store.dispatch('context.readTrace',{novelId},human)).rounds,[]);
  await policy.dispatch('graph.get',{novelId,nodeId:a.id},agent);
  await policy.dispatch('graph.get',{novelId,nodeId:b.id},human);
  await assert.rejects(policy.dispatch('graph.get',{novelId,nodeId:'missing'},agent),{code:'NOT_FOUND'});
  await store.withLock(async()=>{
    const original=store.withLock;
    store.withLock=()=>{throw new Error('读取追踪申请了主库写锁');};
    t.after(()=>{store.withLock=original;});
    const trace=await store.dispatch('context.readTrace',{novelId},human);
    assert.equal(trace.activeSettings,2);
    assert.equal(trace.rounds[0].settingsRead,1);
    assert.deepEqual(trace.rounds[0].items.map(item=>item.entityId),[a.id]);
    assert.deepEqual(trace.rounds[0].unreadSettings,[{id:b.id,name:b.name}]);
    await readTraces(root).flush();
  });
  await assert.rejects(store.dispatch('context.readTrace',{novelId},agent),{code:'HUMAN_REQUIRED'});
});

test('directory responses are ignored and only content reads extend an external MCP round',async t=>{
  const path=join(await fixture(t),'runtime','read-traces.json');
  const recorder=new ReadTraceRecorder(path,60_000);
  const record=(action,result,time)=>recorder.record(action,'book','外部 MCP · 校读','reader',result,time);
  const sample={id:'index-item',title:'只读目录',summary:'摘要'};
  for(const action of ['chapter.list','graph.list','planning.list','planning.overview'])
    record(action,{items:[sample]},1000);
  record('creativeMemory.read',{headings:[{title:'写作偏好'}]},1500);
  record('context.readMany',{items:[{...sample,kind:'setting'}]},1600);
  assert.deepEqual(await recorder.read('book',20),[]);
  record('chapter.search',[{chapterId:'chapter',title:'渡口',excerpt:'铜铃响了'}],2000);
  for(let i=0;i<130;i++)record('creativeMemory.read',{headings:[{title:'写作偏好'}]},2100+i);
  record('planning.page.get',{nodes:[sample,{id:'plan',title:'东栈',content:'夜半再入港'}]},47000);
  record('graph.list',{items:[sample]},150000);
  record('creativeMemory.read',{content:'维持限知视角'},167001);
  const [next,first]=await recorder.read('book',20);
  assert.equal(next.startedAt,167001);
  assert.deepEqual(next.items.map(item=>item.kind),['memory']);
  assert.equal(first.updatedAt,47000);
  assert.deepEqual(first.items.map(item=>item.entityId),['chapter','plan']);
  await recorder.flush();
});

test('DSH running and end bound trace rounds, including reads that return after the next run starts',async t=>{
  const root=await fixture(t), hooks=new Map();
  const agent={kind:'agent',sessionId:'writer'};
  let unpause, pause;
  const waiting=new Promise(resolve=>{pause=resolve;});
  const store={
    root,
    dispatch:async(action,args)=>{
      if(action==='binding.get')return {novelId:'book'};
      if(args.chapterId==='late'){
        await new Promise(resolve=>{unpause=resolve;pause();});
      }
      return {id:args.chapterId,title:'合成章节',content:'实读正文'};
    },
  };
  const policy=createSessionPolicy({store});
  policy.register({on:(event,callback)=>hooks.set(event,callback)}, {disconnect:async()=>{}});
  const status=value=>hooks.get('agent/status')({agent:{id:agent.sessionId},status:value});
  const read=id=>policy.dispatch('chapter.get',{novelId:'book',chapterId:id},agent);
  status('running');
  await read('first');
  status('running');
  await read('second');
  const late=read('late');
  await waiting;
  await status('idle');
  status('running');
  await read('third');
  unpause();
  await late;
  await status('idle');
  const recorder=readTraces(root);
  const rounds=await recorder.read('book',20);
  assert.equal(rounds.length,2);
  assert.ok(rounds.some(round=>round.items.map(item=>item.entityId).join(',')==='first,second,late'));
  assert.ok(rounds.some(round=>round.items.map(item=>item.entityId).join(',')==='third'));
  assert.ok(rounds.every(round=>!Object.hasOwn(round,'roundKey')));
  await recorder.flush();
});

test('the same DSH run key survives a pause beyond the idle window',async t=>{
  const path=join(await fixture(t),'runtime','read-traces.json');
  const recorder=new ReadTraceRecorder(path,60_000);
  for(const [time,roundKey,id] of [[1,'run-a','first'],[180001,'run-a','second'],[181001,'run-b','third']])
    recorder.record('chapter.get','book','DSH 对话','writer',{id,content:'正文'},time,roundKey);
  await recorder.flush();
  const rounds=await new ReadTraceRecorder(path).read('book',20);
  assert.deepEqual(rounds.map(round=>round.items.map(item=>item.entityId)),[['third'],['first','second']]);
});
