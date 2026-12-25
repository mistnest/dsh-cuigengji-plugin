import test from 'node:test';
import assert from 'node:assert/strict';
import {charge} from '../src/modules/usage/pricing/pricing.ts';
import {peakPrice, peakStatus} from '../src/modules/usage/pricing/calendar.ts';
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {UsageService} from '../src/modules/usage/reports/service.ts';
import {UsageStore} from '../src/modules/usage/ledger/store.ts';
import {ProviderReader, parseQuota} from '../src/modules/usage/providers/providers.ts';
import {usageDay} from '../src/modules/usage/pricing/settings.ts';
import {registerUsage} from '../src/modules/access/dsh/usage.ts';
import {Store} from '../src/composition/store.ts';
import {applyVariablePatch} from '../src/modules/workspace/variables/patch.ts';
import {parseVariableUpdates, importVariableSource} from '../src/modules/workspace/variables/tavern.ts';
import {TransferService} from '../src/modules/library/archives/transfer-service.ts';

// usage pricing
{
  const off=Date.parse('2026-11-01T10:00:00+08:00'),peak=Date.parse('2026-11-02T10:00:00+08:00');

  const base={id:'sample',source:'dsh',sessionId:'synthetic',turn:0,step:0,attempt:0,time:off,provider:'deepseek-official',model:'deepseek-flash',tokens:{input:1000,output:100,cacheRead:2000,cacheWrite:0,total:3100},partial:false};

  const custom={id:'custom',provider:'*',model:'other-model',currency:'USD',input:'5',output:'10',cacheRead:'1',revision:1};

  test('Beijing tariff boundaries, weekends, public holidays and countdown use one calendar',()=>{
    for(const [stamp,expected] of [['08:59:59',false],['09:00:00',true],['11:59:59',true],['12:00:00',false],['14:00:00',true],['17:59:59',true],['18:00:00',false]]){
      const time=Date.parse(`2026-11-02T${stamp}+08:00`),status=peakStatus(time);
      assert.equal(peakPrice(time),expected);assert.equal(status.peak,expected);assert.equal(peakPrice(status.nextChangeAt),!expected);
    }
    assert.equal(peakPrice(off),false);assert.equal(peakPrice(Date.parse('2026-10-01T10:00:00+08:00')),false);
    assert.equal(peakStatus(Date.parse('2026-10-01T10:00:00+08:00')).nextChangeAt,Date.parse('2026-10-08T09:00:00+08:00'));
    assert.equal(peakStatus(Date.parse('2026-11-02T08:30:00+08:00')).countdown,'0小时30分后转高峰');
    assert.match(peakStatus(Date.parse('2027-01-04T10:00:00+08:00')).calendarNote,/待更新/);
  });

  test('unknown models, missing usage, contradictory totals and unconfigured cache writes stay unpriced',()=>{
    for(const [patch,reason] of [[{model:'unknown'},'unknown_price'],[{model:null},'missing_model'],[{tokens:null},'missing_usage'],[{tokens:{...base.tokens,total:4000}},'incomplete_usage'],[{tokens:{...base.tokens,cacheWrite:200,total:3300}},'cache_write_price']]){
      const r=charge({...base,...patch},[]);assert.equal(r.cost,null);assert.equal(r.pricingIssue,reason);assert.equal(r.price,null);
    }
    assert.equal(charge({...base,provider:'gateway'},[]).price.referencePrice,true);
    assert.equal(charge({...base,provider:null},[]).cost,'0.001440000');
  });

  test('a frozen call keeps its tariff and custom override after settlement',()=>{
    const first=charge({...base,time:peak},[]);
    const settled=charge({...base,time:peak,tokens:{...base.tokens,output:200,total:3200}},[{...custom,model:base.model,provider:base.provider}],first.price);
    assert.equal(settled.cost,'0.003680000');assert.equal(settled.price.period,'peak');assert.equal(settled.price.revision,first.price.revision);
  });
}

// usage
{
  const time=Date.parse('2026-10-31T14:00:00+08:00'),day=usageDay(time);

  const event=(seq,type,data={},stamp=time)=>({seq,type,data,time:stamp});

  const sample={inputTokens:1000,outputTokens:100,cacheReadTokens:2000,cacheWriteTokens:0,totalTokens:3100};

  const route={provider:'deepseek',model:'deepseek-flash'};

  async function fixture(t){const root=await mkdtemp(join(tmpdir(),'cuigengji-usage-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}

  test('replacement, packed streams, failed retries, multi-step, replay and inherited logs produce one durable ledger',async t=>{
    const root=await fixture(t),service=new UsageService(root);const events=[event(0,'turn/start',{turn:1}),event(1,'step/start',{turn:1,step:1}),event(2,'assistant/attempt',{turn:1,step:1,stream:[{type:'chunk',time,chunk:{type:'usage',usage:sample}}]}),event(3,'assistant/message',{turn:1,step:1,usage:sample,message:{source:route}}),event(4,'llm/retry-started',{turn:1,step:1}),event(5,'assistant/attempt',{turn:1,step:1,usage:{...sample,outputTokens:50,totalTokens:3050}}),event(6,'step/end',{turn:1,step:1}),event(7,'step/start',{turn:1,step:2}),event(8,'assistant/message',{turn:1,step:2,usage:sample,message:{source:route}})];
    await service.ingest('chat',events);await new UsageService(root).ingest('chat',events);await service.ingest('child',events,'dsh',events.length);const report=await service.report({from:day,to:day,details:true});assert.equal(report.total.calls,3);assert.equal(report.total.tokens,9250);assert.equal(report.records.find(r=>r.step===1&&r.attempt===1).model,null);assert.equal(report.total.unpriced,1);assert.equal(report.total.costs.CNY,'0.002880000');assert.equal(report.total.cacheRead,6000);
  });

  test('journal recovery completes pages and cursors together after an interrupted commit',async t=>{
    const root=await fixture(t),store=new UsageStore(root);await store.run(m=>{m.cursors.x={seq:8,turn:1,step:1,attempt:0};m.pending={pages:[{day,records:{a:{id:'a',tokens:null}}}]};},false);
    const initial=await new UsageService(root).configuration();assert.ok(initial.settings);
    const file=join(root,'store.json'),meta=JSON.parse(await readFile(file,'utf8').catch(()=>'null'))||{version:1,revision:0,days:[],cursors:{}};meta.pending={pages:[{day,records:{a:{id:'a',tokens:null}}}]};meta.cursors.x={seq:8};await writeFile(file,JSON.stringify(meta));
    await store.run(async(m,load)=>{assert.equal(m.cursors.x.seq,8);assert.equal((await load(day)).records.a.id,'a');});assert.deepEqual(JSON.parse(await readFile(file,'utf8')).pending,meta.pending);
    await store.run((_m,_load,controls)=>controls.cancelWrite(),true);assert.equal(JSON.parse(await readFile(file,'utf8')).pending,undefined);
  });

  test('provider credentials stay on the host; quota selectors and missing fields retain their meaning',async()=>{
    let options;const reader=new ProviderReader({get:n=>n==='credentials'?{resolve:async()=>({value:'synthetic-key'})}:undefined},async(url,o)=>{options=o;return Response.json({balance_infos:[{currency:'CNY',total_balance:'12.34'}]});});
    const b=await reader.read({id:'d',template:'deepseek',keyRef:'KEY',currency:'CNY'});assert.equal(b.balance,12.34);assert.equal(options.headers.Authorization,'Bearer synthetic-key');assert.equal(JSON.stringify(b).includes('synthetic-key'),false);
    assert.equal(parseQuota({data:{limits:[{type:'TIME_LIMIT',percentage:1,unit:3},{type:'TOKENS_LIMIT',percentage:57,unit:3}]}},{windows:[{pick:{list:'data.limits',types:['TOKENS_LIMIT'],unit:3},percent:'percentage'}]})[0].percent,57);
    await assert.rejects(new ProviderReader({get:()=>({resolve:async()=>({value:'x'})})},async()=>Response.json({})).read({id:'d',template:'deepseek',keyRef:'KEY',currency:'CNY'}),e=>e.code==='PROVIDER_FAILED');
  });

  test('a published usage journal serves the post-image during page EIO and retry retains the initialized session',async t=>{
    const root=await fixture(t),service=new UsageService(root,{}, {fetch:async()=>{throw Error('offline');}});
    await service.initialize();
    const entered=Promise.withResolvers(),resume=Promise.withResolvers(),warning=Promise.withResolvers();
    let first=true,opens=0,dispose;
    const page=service.store.page.bind(service.store);
    service.store.page=day=>{
      const target=page(day),save=target.save.bind(target);
      target.save=async value=>{
        if(first){first=false;entered.resolve();await resume.promise;throw Object.assign(Error('injected page write error'),{code:'EIO'});}
        return save(value);
      };
      return target;
    };
    const handlers={};
    registerUsage({on:(name,fn)=>handlers[name]=fn,
      get:name=>name==='sessionPersistence'?{root,open:async()=>{opens++;return {read:async()=>({events:[]}),close:async()=>{}};},list:async()=>[]}:undefined,
      effect:fn=>{dispose=fn();},logger:{warn:()=>warning.resolve()}},service);
    t.after(async()=>{resume.resolve();await dispose();});
    const session={id:'page-fail'};
    handlers['session/event'](session,event(0,'assistant/message',{turn:1,step:0,message:{source:route},usage:sample}));
    await handlers['session/flush'](session);
    await entered.promise;
    try {
      const reopened=new UsageService(root);
      for(const reader of [service,reopened]){
        const report=await reader.report({from:day,to:day,details:true});
        assert.equal(report.total.tokens,3100);assert.equal(report.records.length,1);
      }
      assert.ok(JSON.parse(await readFile(join(root,'store.json'),'utf8')).pending);
    } finally {resume.resolve();}
    await warning.promise;
    await service.drain(session.id);
    assert.equal(opens,1);
    assert.equal(JSON.parse(await readFile(join(root,'store.json'),'utf8')).pending,undefined);
    const report=await new UsageService(root).report({from:day,to:day,details:true});
    assert.equal(report.total.calls,1);assert.equal(report.records.length,1);
  });
}

// variables
{
  async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'cg-variables-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),actor={kind:'human',sessionId:'author'},novel=await store.dispatch('novel.create',{title:'变量合成作品'},actor);
    const run=(action,args={},who=actor)=>store.dispatch(action,{novelId:novel.id,...args},who);
    const config=await run('variables.configure',{baseRevision:0,enabled:true});
    const patch=async(operations,options={},who=actor)=>run('variables.patch',{baseRevision:(await run('variables.config')).revision,anchor:{kind:'initial'},operations,requestId:crypto.randomUUID(),...options},who);
    return {root,store,actor,novel,run,patch,config};
  }

  test('optional variables persist, retry increments once and travel with a full novel backup',async t=>{
    const {root,run,patch,novel,actor}=await fixture(t);
    await patch([{op:'set',path:'/主角',value:{等级:1,背包:['药']}}]);
    const args={anchor:{kind:'initial'},baseRevision:2,operations:[{op:'inc',path:'/主角/等级',value:2}],requestId:'once'};
    const first=await run('variables.patch',args);assert.deepEqual(await run('variables.patch',args),first);
    const restarted=new Store(root);assert.equal((await restarted.dispatch('variables.read',{novelId:novel.id,path:'/主角/等级'},actor)).value,3);
    const backup=await run('novel.export');assert.equal(backup.novel.variables.commits.length,2);
    const targetRoot=await mkdtemp(join(tmpdir(),'cg-variables-copy-'));t.after(()=>rm(targetRoot,{recursive:true,force:true}));
    const copy=new Store(targetRoot);await copy.dispatch('novel.import',{backup},actor);
    assert.deepEqual((await copy.dispatch('variables.read',{novelId:novel.id},actor)).data,(await run('variables.read')).data);
    const library=JSON.parse(await readFile(join(root,'library.json'),'utf8'));assert.ok(library);
  });

  test('concurrent disjoint edits merge; overlapping paths and array index shifts conflict',async t=>{
    const {run,patch}=await fixture(t);await patch([{op:'set',path:'',value:{hp:10,gold:0,bag:['a','b']}}]);
    const baseRevision=(await run('variables.read')).revision;
    await patch([{op:'inc',path:'/hp',value:1}]);
    await patch([{op:'inc',path:'/gold',value:1}],{baseRevision});
    await assert.rejects(patch([{op:'set',path:'/hp',value:20}],{baseRevision}),{code:'CONFLICT'});
    const old=(await run('variables.read')).revision;await patch([{op:'add',path:'/bag/0',value:'x'}]);
    await assert.rejects(patch([{op:'set',path:'/bag/1',value:'z'}],{baseRevision:old}),{code:'CONFLICT'});
    assert.deepEqual((await run('variables.read')).data,{hp:11,gold:1,bag:['x','a','b']});
  });

  test('pure render, preview, safe MVU parsing, schema checking and initialization import keep source data intact',async t=>{
    const {run,patch}=await fixture(t);await patch([{op:'set',path:'',value:{stat_data:{等级:1},保留:'原值'}}]);
    const before=await run('novel.export');await run('variables.preview',{baseRevision:2,anchor:{kind:'initial'},operations:[{op:'inc',path:'/stat_data/等级',value:1}]});
    const rendered=await run('variables.render',{text:'等级{{var::stat_data.等级}} {{setvar::x::2}} <% throw 1 %>'});assert.match(rendered.content,/等级1/);assert.ok(rendered.warnings.length);
    assert.deepEqual((await run('novel.export')).novel.variables,before.novel.variables);
    const operations=parseVariableUpdates("_.set('stat_data.等级', 1, 2); _.insert('stat_data.背包', '药');").operations;
    assert.equal(operations[0].op,'test');assert.deepEqual(applyVariablePatch({stat_data:{等级:1,背包:[]}},operations),{stat_data:{等级:2,背包:['药']}});
    assert.throws(()=>parseVariableUpdates("_.set('x', process.exit())"),/字面量/);
    assert.throws(()=>applyVariablePatch({},[{op:'set',path:'/__proto__/polluted',value:true}]),/保留/);
    assert.deepEqual(applyVariablePatch({a:[1,2]},[{op:'copy',from:'/a/0',path:'/a/1'}]),{a:[1,1,2]});
    assert.throws(()=>applyVariablePatch({hp:1},[{op:'set',path:'/hp',value:11}],[{path:'/hp',name:'体力',type:'number',schema:{maximum:10}}]),/范围/);
    const input={entries:[{name:'[InitVar]',content:'等级: 5\n背包:\n  - 丹药'},{name:'macro',content:'{{setglobalvar::天气::晴}} {{setvar::name::作者}}'}]};
    const preview=await run('variables.importPreview',{input});assert.equal(preview.story.stat_data.等级,5);
    await assert.rejects(run('variables.import',{baseRevision:2,input,digest:preview.digest}),/确认/);
    await run('variables.import',{baseRevision:2,input,digest:preview.digest,globalScope:'story'});
    const after=await run('variables.read');assert.equal(after.data.保留,'原值');assert.equal(after.data.stat_data.等级,5);
    const repeated=await run('variables.import',{baseRevision:after.revision,input,digest:preview.digest,globalScope:'story'});assert.equal(repeated.duplicate,true);
    assert.equal((await run('variables.render',{text:'{{getglobalvar::天气}} {{getvar::name}}'})).content,'晴 作者');
    assert.equal(importVariableSource(input).digest,preview.digest);
  });

  test('whole-work copies remap variable chapters and resources, while partial packages contain no book state',async t=>{
    const {root,store,run,novel,patch,actor}=await fixture(t);
    const card=await run('graph.create',{name:'甲',type:'character_card',content:'等级 {{var::等级}}'}),chapter=await run('chapter.create',{title:'相遇',content:'正文'});
    await run('variables.configure',{baseRevision:1,definitions:[{name:'等级',path:'/等级',type:'number',resourceId:card.id}]});
    await patch([{op:'set',path:'/等级',value:1}]);
    await patch([{op:'inc',path:'/等级',value:1}],{anchor:{kind:'chapter',chapterId:chapter.id,chapterRevision:chapter.revision,position:'end'}});
    assert.equal((await run('graph.get',{nodeId:card.id})).renderedContent,undefined);
    assert.equal((await run('graph.get',{nodeId:card.id},{kind:'agent',sessionId:'writer'})).renderedContent,'等级 2');
    assert.equal((await run('graph.get',{nodeId:card.id,chapterId:chapter.id,position:'start'},{kind:'agent',sessionId:'writer'})).renderedContent,'等级 1');
    assert.equal((await run('graph.get',{nodeId:card.id})).content,'等级 {{var::等级}}');
    const from=new TransferService(store),target=new Store(join(root,'target')),to=new TransferService(target);
    const partial=await from.export({selection:{kind:'memory',novelId:novel.id,nodeIds:[card.id]}});
    assert.equal(partial.content.includes('"variables"'),false);
    const full=await from.export({selection:{kind:'works',novelIds:[novel.id]}}),file={name:full.filename,text:full.content},options={mode:'copy'};
    const preview=await to.preview({file,options});assert.equal(preview.valid,true,JSON.stringify(preview.conflicts));
    const result=await to.import({file,options,proof:preview.proof,requestId:crypto.randomUUID()},actor);
    const book=(await target.dispatch('novel.export',{novelId:result.novelIds[0]},actor)).novel;
    assert.equal(book.variables.enabled,false);assert.equal(book.variables.commits.length,2);
    assert.notEqual(book.variables.definitions[0].resourceId,card.id);assert.ok(book.nodes[book.variables.definitions[0].resourceId]);
    const snap=book.variables.commits[1];assert.ok(book.chapters[snap.anchor.chapterId]);assert.notEqual(snap.anchor.chapterId,chapter.id);assert.equal(snap.parentId,book.variables.commits[0].id);
    assert.deepEqual(snap.data,{等级:2});assert.equal(snap.actor.sessionId,undefined);
  });
}
