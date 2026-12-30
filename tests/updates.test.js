import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {evaluatePluginCompatibility} from '@deepseek-ai/dsh-app-boot';
import {satisfies} from 'semver';
import {createHash} from 'node:crypto';
import {sha256, verifyRegistry, REPOSITORY, PACKAGE, REGISTRY, assetName, packEntry} from '../scripts/release-support.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {createUpdates, releaseSection} from '../src/modules/access/dsh/updates.ts';
import {HUMAN_ACTIONS, TOOL_ACTIONS} from '../src/modules/access/catalog/actions.ts';
import {createHumanDispatcher} from '../src/modules/access/rpc/human-actions.ts';

// host compatibility
{
  test('package managers accept the actual DSH SDK peers including prereleases',async()=>{
    const {devDependencies,peerDependencies}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
    // The DSH compatibility check includes prereleases. npm and pnpm normally do not.
    for(const [name,range] of Object.entries(peerDependencies)){
      assert.ok(satisfies(devDependencies[name],range),`${name}@${devDependencies[name]} must satisfy ${range}`);
      if(name.startsWith('@deepseek-ai/dsh-')){
        assert.equal(devDependencies[name],devDependencies['@deepseek-ai/dsh']);
        for(const version of ['0.2.0-rc.2','0.2.2-rc.5','0.2.3-alpha.2','0.3.0-rc.1','0.3.0-rc.2','0.3.0-rc.3','0.3.0-rc.4','0.3.0-rc.5','0.4.0-rc.1','0.4.0-rc.2'])
          assert.ok(satisfies(version,range),`${name}@${version} must satisfy ${range}`);
        assert.equal(satisfies('0.2.0-rc.1',range),false);
      }
    }
  });

  test('DSH accepts the minimum host and later stable or prerelease hosts without exemptions',async()=>{
    const manifest=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
    // Later versions exercise declaration semantics, not an actual future-host certification.
    for(const version of ['0.2.0-rc.2','0.2.0-rc.3','0.2.0','0.2.1-rc.2','0.2.1','0.2.2-rc.1','0.2.2-rc.5','0.2.3-alpha.2','0.3.0-alpha.1','0.3.0-rc.1','0.3.0-rc.2','0.3.0-rc.3','0.3.0-rc.4','0.3.0-rc.5','0.3.0','0.4.0-alpha.1','0.4.0-rc.1','0.4.0-rc.2','0.4.0','1.0.0']) {
      assert.equal(evaluatePluginCompatibility(manifest,{},version),undefined);
      // The older host decides by dsh peers instead of engines.dsh.
      const {engines,...legacy}=manifest;
      assert.equal(evaluatePluginCompatibility(legacy,{},version),undefined);
    }
    for(const version of ['0.1.9','0.2.0-rc.1']) {
      assert.deepEqual(evaluatePluginCompatibility(manifest,{},version).requirements,{'engines.dsh':'>=0.2.0-rc.2'});
      const {engines,...legacy}=manifest;
      assert.deepEqual(evaluatePluginCompatibility(legacy,{},version).requirements,{
        '@deepseek-ai/dsh-atomic-write':manifest.peerDependencies['@deepseek-ai/dsh-atomic-write'],
        '@deepseek-ai/dsh-tools':manifest.peerDependencies['@deepseek-ai/dsh-tools'],
      });
    }
    const original={...manifest,version:'0.4.3',engines:{dsh:'0.2.0-rc.2'}};
    assert.deepEqual(evaluatePluginCompatibility(original,{},'0.2.1-rc.2').requirements,{'engines.dsh':'0.2.0-rc.2'});
  });
}

// release
{
  const version='0.4.3';

  const pkg={name:PACKAGE,version,repository:{url:`git+https://github.com/${REPOSITORY}.git`}};

  test('package audit accepts npm 11 and npm 12 lists but rejects errors and multiple archives',()=>{
    const entry={name:PACKAGE,version,files:[{path:'runtime/index.js'}]};
    assert.deepEqual(packEntry([entry]),entry);
    assert.deepEqual(packEntry({[PACKAGE]:entry}),entry);
    for (const input of [[],[entry,entry],{error:{code:'EPACK'}},{wrongName:entry},{a:entry,b:entry},null,{[PACKAGE]:{name:PACKAGE,version}}]) {
      assert.throws(()=>packEntry(input));
    }
  });

  function registryFixture({missing=false,bytes=Buffer.from('archive'),tag=version,host='registry.npmjs.org',badIntegrity=false}={}) {
    const expected=Buffer.from('archive');
    const tarball=`https://${host}/${PACKAGE}/-/${assetName(version)}`;
    const manifest={...pkg,dist:{tarball,integrity:`sha512-${createHash('sha512').update(badIntegrity?'other':bytes).digest('base64')}`}};
    const fetcher=async url=>{
      if (url===`${REGISTRY}/${PACKAGE}/${version}`) return missing?new Response('',{status:404}):Response.json(manifest);
      if (url===`${REGISTRY}/${PACKAGE}`) return Response.json({'dist-tags':{latest:tag}});
      if (url===tarball) return new Response(bytes);
      throw new Error(`Unexpected URL ${url}`);
    };
    return {version,expectedHash:sha256(expected),fetcher};
  }

  test('an exact public version, matching bytes, integrity and dist-tag establishes npm success',async()=>{
    const result=await verifyRegistry(registryFixture()); assert.equal(result.published,true); assert.equal(result.tag,'latest');
  });

  test('registry tampering, wrong archive origin and stale tags cannot pass publication',async()=>{
    await assert.rejects(verifyRegistry(registryFixture({bytes:Buffer.from('changed')})),/archives differ/);
    await assert.rejects(verifyRegistry(registryFixture({host:'example.invalid'})),/host/);
    await assert.rejects(verifyRegistry(registryFixture({badIntegrity:true})),/integrity/);
    await assert.rejects(verifyRegistry(registryFixture({tag:'0.4.2'})),/tag/);
  });
}

// updates
{
  const name='dsh-cuigengji-plugin',mirror='https://registry.npmmirror.com',npm='https://registry.npmjs.org';

  const targetVersion='9.8.0',args={targetVersion};

  const listed=(registry=mirror,v={})=>({status:'listed',registry,versions:[{version:targetVersion,bundle:true,tags:['latest'],...v}]});

  const network={result:{application:'failed',failedAt:'registry',packageResult:{kind:'network'}}};

  const json=v=>new Response(JSON.stringify(v));

  function fixture(overrides={},options={}){
    const events=[];
    const manager={listBundles:async()=>[{name,update:'registry'}],registries:async()=>({registry:mirror}),
      listVersions:async()=>listed(),updateBundle:async()=>({result:{application:'applied'}}),...overrides};
    const api=createUpdates({manager,fetch:async()=>{throw Error('offline')},release:async()=>{events.push('closed')},
      resume:async()=>{events.push('resumed')},isWriting:()=>false,...options});
    const call=(key,params=args)=>api.dispatch('updates.'+key,params);
    const done=async()=>{
      for(let i=0;i<150;i++){
        const {job}=await call('status');
        if(job&&job.status!=='running')return job;
        await delay(4);
      }
      assert.fail('job did not settle');
    };
    return {api,manager,events,call,done};
  }

  test('panel-only check bypasses library admission, never installs, rejects injected target',async()=>{
    const {api,events,call}=fixture();
    const rpc=createHumanDispatcher({}, {updates:api,libraries:{use:()=>{throw Error('library lock')}}});
    assert.ok(HUMAN_ACTIONS.includes('updates.apply'));assert.ok(!Object.values(TOOL_ACTIONS).flat().includes('updates.apply'));
    const {value}=await rpc({action:'updates.check'},AbortSignal.timeout(5000));
    assert.equal(value.targetVersion,targetVersion);assert.equal(value.compatible,true);
    await assert.rejects(call('apply',{targetVersion:'9.9.9'}));
    assert.deepEqual(events,[]);assert.equal((await call('status')).job,null);
  });

  test('host fallback, notes fallback, install fallback, deduplication and restart',async()=>{
    const registries=[],installs=[],urls=[];
    const {call,events,done}=fixture({
      listVersions:async(n,opt)=>{registries.push(opt?.registry);return opt?listed(npm):{status:'refused',problem:'network'}},
      updateBundle:async(n,v,opt)=>{assert.equal(n,name);assert.equal(v,targetVersion);assert.equal(events[0],'closed');
        installs.push(opt);return installs.length===1?network:{result:{application:'restart-required'}}}
    },{fetch:async url=>{urls.push(url);return urls.length===1?new Response('',{status:404}):new Response('## v'+targetVersion+'\n新增分组\n## v0.7.3\n旧版')}});
    assert.equal((await call('check')).source,npm);assert.deepEqual(registries,[undefined,npm]);
    assert.equal((await call('notes')).notes,'新增分组');assert.equal(urls.length,2);
    const [a,b]=await Promise.all([call('apply'),call('apply')]);assert.equal(a.requestId,b.requestId);
    const job=await done();assert.equal(job.status,'restart-required');
    assert.deepEqual(installs.map(v=>v.registry),[npm,mirror]);assert.equal(job.attempts.length,2);
    assert.deepEqual(events,['closed','resumed']);
  });

  test('non-managed installs check via HTTP and never overwrite Git or local packages',async()=>{
    for(const update of ['git',undefined,'absent']){
      const {call}=fixture({listBundles:async()=>[{name,update}]},{...(update==='absent'?{manager:undefined}:{}),
        runtimeVersion:'0.3.0',fetch:async()=>json({'dist-tags':{latest:targetVersion},versions:{[targetVersion]:{engines:{dsh:'>=0.2.0'}}}})});
      const result=await call('check');assert.equal(result.channel,update==='git'?'git':'local-or-unmanaged');
      assert.equal(result.targetVersion,targetVersion);await assert.rejects(call('apply'));
    }
  });

  test('incompatible, not latest, prerelease, downgrade and active writing are blocked',async()=>{
    for(const v of [{incompatible:{requirements:{dsh:'>=1.0.0'}}},{tags:['next']},{version:'0.9.0-beta.1'},{version:'0.7.3'},{version:'0.7.2'}]){
      const {call}=fixture({listVersions:async()=>listed(mirror,v)});
      const r=await call('check');assert.ok(!r.compatible);await assert.rejects(call('apply'));
    }
    const {call,events}=fixture({},{isWriting:()=>true});await call('check');
    await assert.rejects(call('apply'),/AI 正在写入/);assert.deepEqual(events,[]);
  });

  test('only network failures retry, restore failure is never presented as retained',async()=>{
    for(const kind of ['network','disk-full','permission','build-blocked','incompatible-version','restore']){
      const {call,done}=fixture({updateBundle:async()=>({result:{application:'failed',failedAt:'registry',packageResult:{kind}},restore:{application:kind==='restore'?'failed':'applied'}})});
      await call('check');await call('apply');const job=await done();
      assert.equal(job.status,'failed');assert.equal(job.attempts.length,kind==='network'?2:1);assert.equal(job.retained,kind!=='restore');
    }
  });

  test('GitHub notes and applied update, version section never leaks older notes',async()=>{
    const {call,done}=fixture({},{fetch:async url=>url.includes('github')?json({body:'发布说明'}):new Response('not found')});
    await call('check');assert.equal((await call('notes')).notes,'发布说明');await call('apply');assert.equal((await done()).status,'applied');
    assert.equal(releaseSection('## [0.8.0]\n新功能\n## [0.7.3]\n旧功能','0.8.0'),'新功能');
  });

  test('late manager lookup, replacement and HMR handoff preserve request-scoped progress',async()=>{
    const profile={dir:crypto.randomUUID()};
    const {manager}=fixture();
    let mounted,complete;
    const options={profile,get manager(){return mounted},isWriting:()=>false,release:async()=>{}};
    const before=createUpdates(options);
    assert.equal((await before.dispatch('updates.status')).channel,'local-or-unmanaged');
    mounted=manager;
    assert.equal((await before.dispatch('updates.check')).channel,'managed-registry');
    mounted={...manager,updateBundle:()=>new Promise(resolve=>{complete=resolve})};
    const job=await before.dispatch('updates.apply',args);
    await delay(10);
    const after=createUpdates(options);
    after.event('update-state',{requestId:job.requestId,step:'removing'});
    after.event('install-state',{requestId:job.requestId,phase:'installing'});
    after.event('install-log',{requestId:'unrelated',text:'unrelated'});
    after.event('install-log',{requestId:job.requestId,text:'downloading https://private.invalid/token'});
    const progress=(await after.dispatch('updates.status')).job;
    assert.equal(progress.phase,'installing');assert.equal(progress.logs.at(-1),'downloading …');
    assert.ok(!progress.logs.includes('unrelated'));
    assert.equal((await after.dispatch('updates.apply',args)).started,false);
    complete({step:'install',result:{application:'failed',packageResult:{kind:'permission'}},restore:{application:'applied'}});
    await delay(5);
    assert.equal((await after.dispatch('updates.status')).job.status,'failed');
    assert.equal((await createUpdates({...options,profile:{dir:'other'}}).dispatch('updates.status')).job,null);
  });

  test('HTTP compatibility agrees with rc.4 app-boot for engine precedence, peers and workspace ranges',async()=>{
    const runtimeVersion='0.3.0-rc.4';
    for(const fields of [
      {engines:{dsh:'>=0.2.0-rc.2'},peerDependencies:{'@deepseek-ai/dsh-tools':'^9'}},
      {engines:{dsh:'>=0.3.0'}},{engines:{dsh:''}},{engines:{dsh:'workspace:*'}},
      {peerDependencies:{'@deepseek-ai/dsh-new':'^0.3.0-rc.1','@deepseek-ai/cordis':'^99'}},
      {peerDependencies:{'@deepseek-ai/dsh':'workspace:^','@deepseek-ai/dsh-tools':'workspace:~','@deepseek-ai/dsh-new':'workspace:*'}},
      {peerDependencies:{'@deepseek-ai/dsh':'^9'},peerDependenciesMeta:{'@deepseek-ai/dsh':{optional:true}}},
      {peerDependencies:{'@deepseek-ai/dsh-tools':'>=0.2.0-rc.2'}},
    ]){
      const manifest={name,version:targetVersion,...fields};
      const {call}=fixture({},{manager:undefined,runtimeVersion,fetch:async()=>json({'dist-tags':{latest:targetVersion},versions:{[targetVersion]:manifest}})});
      assert.equal((await call('check')).compatible,!evaluatePluginCompatibility(manifest,{},runtimeVersion),JSON.stringify(fields));
    }
  });

  test('GitHub requires a matching pinned manifest and docs notes use the release heading',async()=>{
    for(const [manifest,expected] of [[null,null],[{name,version:'1.0.0'},null],
      [{name,version:targetVersion,engines:{dsh:'>=0.2.0-rc.2'}},true],[{name,version:targetVersion,engines:{dsh:'>=9'}},false]]){
      const {call}=fixture({listVersions:async()=>({status:'refused',problem:'network'})},{fetch:async(url,init)=>{
        assert.ok(init.headers['user-agent']);assert.equal(init.redirect,'error');
        if(url.endsWith('/latest'))return json({tag_name:'v'+targetVersion});
        if(url.endsWith('@'+targetVersion+'/package.json'))return json(manifest);
        if(url.endsWith('/docs/CHANGELOG.md'))return new Response('## '+targetVersion+' 正式版\n本次更新\n## 0.7.3\n旧版');
        return new Response('',{status:403});
      }});
      const result=await call('check');
      assert.equal(result.source,'github');assert.equal(result.compatible,expected);
      if(!expected)await assert.rejects(call('apply'));
      assert.equal((await call('notes')).notes,'本次更新');
    }
  });

  test('stale mirror or missing manifest cannot hide a newer official tag',async()=>{
    for(const latest of ['0.7.2',targetVersion]){
      const {call}=fixture({},{manager:undefined,fetch:async url=>url.startsWith(mirror)?json({'dist-tags':{latest}}):
        json({'dist-tags':{latest:targetVersion},versions:{[targetVersion]:{engines:{dsh:'>=0.2.0-rc.2'}}}})});
      const result=await call('check');
      assert.equal(result.source,npm);assert.equal(result.compatible,true);
    }
  });

  test('rc.4 owns view timeouts and receives the exact private registry without leaking it in RPC',async()=>{
    const privateUrl='http://127.0.0.1:3210/',calls=[];
    const {call,done}=fixture({registries:async()=>({registry:'http://127.0.0.1:3211/'}),
      listVersions:async(n,opt,signal)=>{assert.equal(signal,undefined);return listed(privateUrl)},
      updateBundle:async(n,v,opt)=>{
        calls.push(opt.registry);
        if(calls.length===1)return {step:'check',result:{application:'failed',changed:false,error:{code:'operation-error',diagnostic:'pnpm view timed out after 20000ms'}}};
        return {step:'install',to:v,result:{application:'restart-required',version:v}};
      }});
    const info=await call('check');assert.equal(info.source,'host');assert.ok(!JSON.stringify(info).includes(privateUrl));
    await call('apply');assert.equal((await done()).status,'restart-required');
    assert.deepEqual(calls,[privateUrl,mirror]);
  });

  test('rc.4 incompatible reasons, mismatched result and not-running cancellation are handled',async()=>{
    const refused=fixture({listVersions:async()=>listed(mirror,{incompatible:{requirements:{'engines.dsh':'>=9'}}})});
    assert.equal((await refused.call('check')).requirement,'>=9');
    const {call,done}=fixture({cancelInstall:async()=>({status:'not-running'}),
      updateBundle:async()=>({to:'0.1.1',result:{application:'applied'}})});
    await call('check');const task=await call('apply');
    assert.equal((await call('cancel',task)).cancelPending,false);
    const job=await done();assert.equal(job.status,'failed');assert.equal(job.retained,false);
  });
}
