// node scripts/check-desktop-updates.mjs "<DeepSeek Harness.exe>" [--no-hmr | --restore]
// Two loopback registries, actual Desktop CLI, pluginManager, pnpm, RPC and sidebar.
// Serve the built plugin with synthetic version metadata. Reuse the checkout's
// runtime dependencies outside the profile so the exercise needs no npm downloads.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {create,Header} from 'tar';
import {chromium} from 'playwright';
import {desktopLauncher,openDesktopWorkbench} from './desktop-workbench.mjs';

const exe=resolve(process.argv[2]), hmr=!process.argv.includes('--no-hmr');
const restore=process.argv.includes('--restore');
assert.ok(!restore||hmr,'Restoration requires HMR');
const resources=join(dirname(exe),'resources');
const cli=join(resources,'app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js');
const pnpm=join(resources,'runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs');
const repo=fileURLToPath(new URL('../',import.meta.url));
const pkg=JSON.parse(await readFile(join(repo,'package.json'),'utf8'));
const {name,version:from}=pkg, target=from.split('.').slice(0,2).join('.')+'.9999';
const root=await mkdtemp(join(tmpdir(),'cg-update-'));
const home=join(root,'home'), profile='audit',dir=join(home,'profiles',profile), data=join(root,'library');
const win=process.env.SystemRoot;
const env={SystemRoot:win,ComSpec:process.env.ComSpec,PATH:[join(resources,'runtime/bin'),join(win,'System32'),win].join(';'),
  USERPROFILE:root,HOME:root,LOCALAPPDATA:root,APPDATA:root,TEMP:root,TMP:root,PNPM_HOME:join(root,'pnpm'),
  CI:'true',ELECTRON_RUN_AS_NODE:'1',DSH_DESKTOP_NODE_EXECUTABLE:exe,DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',
  CUIGENGJI_DATA_ROOT:data,CUIGENGJI_USAGE_ROOT:join(root,'usage'),CUIGENGJI_EXTERNAL_ROOT:join(root,'external')};
const packages=new Map(), servers=[],hits=[];
let checking=false, applying=false,host,browser,page,log='';
async function fixture(version){
  const manifest={...pkg,version,dependencies:{},devDependencies:{}};
  // Make only the downloaded replacement incompatible. The manager will have
  // removed the old backend before its post-install manifest check catches it.
  const packed=restore&&version===target?{...manifest,engines:{dsh:'>=99'}}:manifest;
  const parts=[];
  for(const path of ['package.json','lib/client.js']){
    const content=Buffer.from(path==='package.json'?JSON.stringify(packed):(await readFile(join(repo,path),'utf8')).replaceAll(from,version));
    const header=new Header({path:'package/'+path,mode:0o644,size:content.length,type:'File'});
    header.encode();
    parts.push(header.block,content,Buffer.alloc((512-content.length%512)%512));
  }
  for await(const chunk of create({cwd:repo,prefix:'package',portable:true},['runtime','skills','cordis.patch.yml',pkg.icon]))parts.push(chunk);
  const bytes=gzipSync(Buffer.concat(parts));
  packages.set(version,{manifest,bytes,integrity:'sha512-'+createHash('sha512').update(bytes).digest('base64')});
}
async function registry(id){
  const server=createServer(async(req,res)=>{
    const path=decodeURIComponent(req.url.split('?')[0]);
    const phase=applying?'apply':checking?'check':'seed';
    hits.push([phase,id,path]);
    if(path==='/compat'){
      res.setHeader('content-type','application/json');
      return res.end(JSON.stringify({'dist-tags':{latest:target},versions:{[target]:{name,version:target,engines:{dsh:'0.3.0-rc.4'}}}}));
    }
    if(path.startsWith('/'+name+'/-/')){
      const entry=packages.get(path.slice(('/'+name+'/-/'+name+'-').length,-4));
      if(entry){res.setHeader('content-type','application/octet-stream');return res.end(entry.bytes)}
    }
    if(path!=='/'+name||id==='A'&&applying){
      res.writeHead(404,{'content-type':'application/json'});return res.end('{"error":"Not found"}');
    }
    if(id==='A'&&checking)await delay(5500);
    const versions={};
    for(const [v,{manifest,integrity}] of packages){
      if(!checking&&v!==from)continue;
      versions[v]={...manifest,dist:{integrity,tarball:url+name+'/-/'+name+'-'+v+'.tgz'}};
    }
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({name,'dist-tags':{latest:checking?target:from},versions,time:{[from]:'2020-01-01T00:00:00Z',[target]:'2021-01-01T00:00:00Z'}}));
  });
  servers.push(server);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const url='http://127.0.0.1:'+server.address().port+'/';
  return url;
}
function launch(...args){
  log='';
  const child=spawn(exe,['--expose-internals',...args],{env,cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{log+=chunk});
  return child;
}
async function waitFor(fn,ms=60000){
  const end=Date.now()+ms;
  do{const value=await fn();if(value)return value;await delay(200)}while(Date.now()<end);
  throw Error('Timed out waiting for '+fn);
}
async function stop(){
  await browser?.close();browser=undefined;
  if(host?.exitCode===null){host.kill();await waitFor(()=>host.exitCode!==null||host.signalCode,10000)}
}
async function boot(){
  host=launch(cli,'--profile',profile,'--host','127.0.0.1','--port','0','--no-open');
  const url=await waitFor(()=>{assert.equal(host.exitCode,null);return log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/)?.[0]});
  browser=await chromium.launch({headless:true,channel:'msedge'});
  page=await browser.newPage({locale:'zh-CN',viewport:{width:1600,height:1000}});
  await page.addInitScript(()=>localStorage.setItem('cuigengji:updates:auto','off'));
  await page.goto(url,{waitUntil:'domcontentloaded'});
  const origin=new URL(url).origin;
  return async(action,args={})=>{
    const res=await page.request.post(origin+'/api/cuigengji/dispatch',{headers:{origin},data:{type:'client-request',method:'cuigengji/dispatch',
      rpcId:crypto.randomUUID(),payload:{action,args,sessionId:'audit'}}});
    if(res.status()===404||res.status()===503)return;
    const {result}=await res.json();
    assert.ok(result?.ok,JSON.stringify(result?.error));
    return result.value;
  };
}
try{
  await mkdir(dir,{recursive:true});
  for(const dep of Object.keys(pkg.dependencies)){
    const link=join(root,'node_modules',dep);
    await mkdir(dirname(link),{recursive:true});await symlink(join(repo,'node_modules',dep),link,'junction');
  }
  await fixture(from);await fixture(target);
  const a=await registry('A'),b=await registry('B');
  await writeFile(join(dir,'package.json'),JSON.stringify({name:'isolated-test',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}));
  const input={initializeProfile:true,context:{profile,dir,home,cwd:root},args:['add',name+'@'+from,'--registry='+b],
    options:{execution:'service',activateNewBundles:true,outputBytes:4000,lockWaitMs:10000,idleTimeoutMs:60000,lookupTimeoutMs:20000}};
  host=launch(join(repo,'scripts/desktop-package-operation.mjs'),JSON.stringify(input));
  await waitFor(()=>host.exitCode!==null);
  assert.equal(host.exitCode,0);
  const result=JSON.parse(log.trim().split(/\r?\n/).at(-1));
  assert.equal(result.runtimeVersion,'0.3.0-rc.4');assert.equal(result.exitCode,0,result.output);
  console.log('Desktop',result.runtimeVersion,{hmr,restore,from,target});
  const probe=join(root,'carrier.mjs');
  await writeFile(probe,[
    "export const inject=['profileContext'];export async function apply(ctx){",
    'ctx.profileContext.packageManager={command:process.execPath,args:["--expose-internals",'+JSON.stringify(pnpm)+'],env:process.env};',
    'for(const event of ["update-state","install-state","install-log"])ctx.on("plugin-manager/"+event,data=>{',
    'if(data.requestId)console.log("AUDIT",event,data.step??data.phase??data.stream)});',
    'console.log("AUDIT carrier",ctx.profileContext.installAnchor);',
    'const {createUpdates}=await import('+JSON.stringify(pathToFileURL(join(dir,'node_modules',name,'runtime/modules/access/dsh/updates.js')).href)+');',
    'const check=createUpdates({profile:ctx.profileContext,fetch:()=>fetch('+JSON.stringify(b+'compat')+')});',
    'console.log("AUDIT compatibility",(await check.dispatch("updates.check")).compatible);}',
  ].join('\n'));
  await writeFile(join(dir,'cordis.patch.yml'),[
    '- id: plugin-manager','  config:','    registry: '+a,'    fallbackRegistries: ['+b+']',
    '- id: hmr','  disabled: '+!hmr,'- insert:','    - id: audit-carrier','      name: '+JSON.stringify(probe),''
  ].join('\n'));
  let rpc=await boot();
  const ready=async v=>waitFor(async()=>{const s=await rpc('maintenance.status');return s?.status==='ready'&&s.pluginVersion===v&&s});
  assert.equal((await ready(from)).dataRoot,data);
  await waitFor(()=>log.includes('AUDIT compatibility true'),5000);
  assert.equal((await rpc('updates.status')).channel,'managed-registry');
  const novel=await rpc('novel.create',{title:'Isolated update proof'});
  const workbench=await openDesktopWorkbench(page,await desktopLauncher(page),from);
  const button=name=>page.getByRole('button',{name,exact:true});
  await workbench.getByRole('button',{name:'设置',exact:true}).click();
  await button('软件更新').click();
  checking=true;
  const start=Date.now();
  await button('检查更新').click();
  await button('立即更新').waitFor({timeout:90000});
  console.log('Check via sidebar',Date.now()-start,'ms',hits);
  applying=true;
  await button('立即更新').click();
  let last='';
  await waitFor(async()=>{
    const status=await rpc('updates.status'),job=status?.job;
    const state=[status?.currentVersion,job?.status,job?.phase].join('/');
    if(last!==state){console.log(state);last=state}
    if(job?.status==='failed'){
      if(!restore)throw Error(JSON.stringify(job));
      assert.equal(job.retained,true);assert.equal(status.currentVersion,from);
      assert.equal(job.reason,'请先升级 DSH');return true;
    }
    return hmr?status?.currentVersion===target&&job?.status==='applied':job?.status==='restart-required';
  },120000);
  assert.ok(hits.some(([p,id])=>p==='apply'&&id==='A'));
  assert.ok(hits.some(([p,id,path])=>p==='apply'&&id==='B'&&path.endsWith(target+'.tgz')));
  const expected=restore?from:target;
  assert.equal(JSON.parse(await readFile(join(dir,'node_modules',name,'package.json'),'utf8')).version,expected);
  assert.match(log,/AUDIT update-state checking/);
  assert.match(log,/AUDIT install-state installing/);
  assert.match(log,/AUDIT install-log/);
  console.log(log.split('\n').filter(line=>line.startsWith('AUDIT')&&!line.includes('install-log')));
  await delay(1500);
  console.log('After manager result',await page.evaluate(()=>({pending:!!sessionStorage.getItem('cuigengji:updates:install'),panel:!!document.querySelector('.software-update'),workbench:!!document.querySelector('.cuigengji')})));
  if(hmr&&!await page.locator('.software-update').isVisible()){
    if(!await workbench.isVisible())await openDesktopWorkbench(page,await desktopLauncher(page),expected);
    await workbench.getByRole('button',{name:'设置',exact:true}).click({timeout:5000});
    await button('软件更新').click();
  }
  if(restore){
    assert.match(log,/AUDIT update-state restoring/);
    await page.getByText(/更新未完成|请先升级 DSH/).first().waitFor({timeout:10000});
  }else if(hmr){
    await page.getByText('已更新至 v'+target,{exact:true}).waitFor({timeout:10000});
  }else{
    await page.getByText(/重启 DSH 后生效/).waitFor({timeout:5000});
    assert.equal((await rpc('maintenance.status')).pluginVersion,from);
    await stop();rpc=await boot();
    await openDesktopWorkbench(page,await desktopLauncher(page),target);
  }
  assert.equal((await ready(expected)).dataRoot,data);
  assert.ok((await rpc('novel.list')).some(book=>book.id===novel.id));
  console.log('Verified running maintenance version',expected,'ready, synthetic novel preserved',hits);
} catch(e){
  console.error(log.replace(/token=[\w-]+/g,'token=[redacted]').slice(-4000),hits);
  console.error((await page?.locator('.software-update').textContent({timeout:500}).catch(()=>''))??'');
  console.error((await page?.locator('body').innerText().catch(()=>''))?.slice(-500));
  throw e;
}finally{
  await stop();
  for(const server of servers){server.closeAllConnections();server.close()}
  assert.equal(dirname(resolve(root)),resolve(tmpdir()));assert.ok(basename(root).startsWith('cg-update-'));
  await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:500});
}
