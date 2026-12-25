import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {connect,createServer} from 'node:net';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {StandaloneWindowServer} from '../src/modules/author-ui/desktop/standalone-window.ts';
import {ComposerQuoteBridge} from '../src/modules/author-ui/desktop/composer-quote-bridge.ts';
import {buildChapterQuotePayload} from '../src/modules/author-ui/workbench/shared/composer-quote.ts';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {registerRpcRoute} from '../src/modules/access/rpc/route.ts';
import {TOOL_ACTIONS} from '../src/modules/access/catalog/actions.ts';
import {collapseAfterOpen,openStandalone} from '../src/modules/author-ui/workbench/shell/standalone.ts';
import {installAppGestureGuards} from '../src/modules/author-ui/workbench/standalone-gestures.ts';

test('app launches use a dedicated persistent Chromium profile and preserve existing preferences',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-profile-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const profileDir=join(root,'独立 窗口'),prefs=join(profileDir,'Default','Preferences');
  const launches=[];
  const open=async dir=>{
    const server=new StandaloneWindowServer(async()=>({ok:true}),{
      profileDir:dir,launcher:async(url,args)=>{launches.push({url,args});await login(url);},
    });
    try {await server.open('author');} finally {await server.close();}
  };
  await open(profileDir);
  const {url,args}=launches[0];
  assert.deepEqual(args,[
    '--app='+url,'--user-data-dir='+profileDir,'--window-size=1280,860',
    '--no-first-run','--no-default-browser-check','--disable-extensions','--disable-sync',
    '--disable-features=OverscrollHistoryNavigation,msEdgeMouseGestureSupported,msEdgeMouseGesture,msEdgeMiniMenu,msEdgeSuperDragDrop',
  ]);
  assert.deepEqual(JSON.parse(await readFile(prefs,'utf8')),{
    edge_mouse_gesture:{enabled:false},edge_quick_search:{show_mini_menu:false},edge_super_drag_drop:{enabled:false},
  });
  const existing='{"profile":{"name":"保留已有配置"}}\n';
  await writeFile(prefs,existing);
  await open(profileDir);
  assert.equal(await readFile(prefs,'utf8'),existing);
  assert.deepEqual(launches[1].args.slice(1),args.slice(1));
  await open(undefined);
  assert.ok(launches[2].args.includes('--user-data-dir='+join(process.env.DSH_HOME||join(homedir(),'.dsh'),'cuigengji','standalone-profile')));
});

test('standalone gesture guards preserve editing and selection while cancelling browser defaults',()=>{
  const host=new EventTarget();
  let selection='',target='';
  host.getSelection=()=>selection;
  host.closest=selectors=>selectors.split(',').includes(target);
  const remove=installAppGestureGuards(host);
  const prevented=(type,props={},element='')=>{
    target=element;
    const event=Object.assign(new Event(type,{cancelable:true}),props);
    host.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(prevented('contextmenu'),true);
  for(const element of ['input','textarea','[contenteditable="true"]','.ProseMirror'])
    assert.equal(prevented('contextmenu',{},element),false);
  selection='选中的正文';
  assert.equal(prevented('contextmenu'),false);
  assert.equal(prevented('dragstart'),false);
  assert.equal(prevented('dragstart',{},'img'),true);
  selection='  ';
  assert.equal(prevented('contextmenu'),true);
  assert.equal(prevented('dragstart'),true);
  assert.equal(prevented('dragstart',{},'[draggable="true"]'),false);
  assert.equal(prevented('mousedown',{button:1}),true);
  assert.equal(prevented('mousedown',{button:1},'a[href]'),false);
  for(const type of ['mousedown','mouseup','auxclick']){
    for(const button of [3,4])assert.equal(prevented(type,{button}),true);
    for(const button of [0,2])assert.equal(prevented(type,{button}),false);
  }
  for(const key of ['ArrowLeft','ArrowRight'])assert.equal(prevented('keydown',{altKey:true,key}),true);
  for(const mod of ['ctrlKey','metaKey']){
    for(const key of ['p','S','=','+','-','0'])assert.equal(prevented('keydown',{[mod]:true,key}),true);
    for(const key of ['c','v','z','ArrowLeft'])assert.equal(prevented('keydown',{[mod]:true,key},'textarea'),false);
    assert.equal(prevented('wheel',{[mod]:true}),true);
  }
  assert.equal(prevented('wheel'),false);
  remove();
  assert.equal(prevented('contextmenu'),false);
  assert.equal(prevented('keydown',{ctrlKey:true,key:'s'}),false);
});

test('only a completed standalone.open hides the originating tab in the same session',async()=>{
  const hidden=[];
  let current='author';
  const sidebar={mounted:{getSnapshot:()=>current},hide:id=>hidden.push(id),
    isExpanded:()=>true,toggleExpanded:()=>hidden.push('unexpected toggle')};
  const collapse=collapseAfterOpen(sidebar,'author','tab-42');
  const pending=Promise.withResolvers();
  const opening=openStandalone((action,args)=>{
    assert.equal(action,'standalone.open');
    assert.deepEqual(args,{tab:'chapters'});
    return pending.promise;
  },{tab:'chapters'},collapse);
  assert.deepEqual(hidden,[]);
  pending.resolve({opened:true});
  await opening;
  assert.deepEqual(hidden,['tab-42']);
  await assert.rejects(openStandalone(async()=>{throw Error('启动失败');},{},collapse),/启动失败/);
  const switching=openStandalone(async()=>({opened:true}),{},collapse);
  current='other';
  await switching;
  assert.deepEqual(hidden,['tab-42']);
});

test('older sidebars collapse only when expanded and host errors never turn launch into failure',async()=>{
  let expanded=true,toggles=0;
  const fallback=collapseAfterOpen({isExpanded:()=>expanded,toggleExpanded:()=>{expanded=!expanded;toggles++;}},'author','tab');
  const success=async()=>({opened:true});
  await openStandalone(success,{},fallback);
  await openStandalone(success,{},fallback);
  assert.equal(toggles,1);
  assert.equal(collapseAfterOpen({},'author','tab'),undefined);
  await openStandalone(success,{},collapseAfterOpen({hide(){throw Error('tab disposed');}},'author','tab'));
});

const host='127.0.0.1';
function send(url,headers={},body) {
  return new Promise((resolve,reject)=>{
    const req=request(url,{headers,method:body===undefined?'GET':'POST',agent:false},res=>{
      const data=[];
      res.on('data',chunk=>data.push(chunk));
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text:Buffer.concat(data).toString()}));
    });
    req.on('error',reject);
    req.end(body===undefined?undefined:JSON.stringify(body));
  });
}
async function login(url) {
  const result=await send(url);
  assert.equal(result.status,302);
  assert.equal(result.headers.location,'/');
  const [cookie]=result.headers['set-cookie'];
  assert.match(cookie,/^[^=]+=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
  return cookie.split(';')[0];
}
const postHeaders=(origin,cookie)=>({origin,cookie,'x-cuigengji-standalone':'1','content-type':'application/json; charset=utf-8'});

test('only a human open loads the server, and the real route and window share a library and session',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cg-standalone-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const libraries=new LibraryService(root),{store,maintenance}=libraries.current;
  await maintenance.ensureReady();
  let instance,route,url;
  const launched=Promise.withResolvers();
  const dispatch=registerRpcRoute({connection:{fetch:{register:r=>route=r}}},{
    dataRoot:root,libraries,maintenance,dispatch:store.dispatch.bind(store),
    openStandalone:(id,args)=>{
      instance??=new StandaloneWindowServer(dispatch,{launcher:value=>{url=value;launched.resolve();}});
      return instance.open(id,args);
    },
  });
  t.after(()=>instance?.close());
  const call=async(action,args={},sessionId='author')=>{
    const result=await route.fetch(new Request('http://localhost/api/cuigengji/dispatch',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',method:'cuigengji/dispatch',rpcId:'test',payload:{action,args,sessionId}})}));
    return (await result.json()).result;
  };
  assert.equal((await call('settings.get')).value.standaloneAvailable,true);
  assert.ok(!Object.values(TOOL_ACTIONS).flat().includes('standalone.open'));
  assert.equal((await call('standalone.open',{},'')).ok,false);
  assert.equal(instance,undefined);
  const {id:novelId}=(await call('novel.create',{title:'合成作品'})).value;
  const opened=call('standalone.open',{novelId,theme:'dark',tab:'plan',preferences:{fontSize:20}});
  await launched.promise;
  assert.equal(libraries.readers,0,'a pending browser must not hold the library lease');
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/open\?ticket=[0-9a-f]{64}$/);
  const {origin,port}=new URL(url);
  assert.equal((await send(url,{host:'localhost:'+port})).status,403);
  const cookie=await login(url);
  assert.deepEqual(await opened,{ok:true,value:{opened:true}});
  assert.equal((await send(url)).status,403);
  const page=await send(origin,{cookie});
  assert.match(page.text,/"sessionId":"author"/);
  assert.match(page.text,/催更姬 · 正在打开工作台…/);
  assert.match(page.text,/<script defer src="\/standalone\.js">/);
  assert.match(page.text,/"tab":"plan"/);
  assert.match(page.text,/"fontSize":20/);
  assert.ok(!page.text.includes(new URL(url).searchParams.get('ticket')));
  assert.doesNotMatch((await send(origin,{cookie})).text,/"preferences"/);
  const post=async(action,args)=>JSON.parse((await send(origin+'/dispatch',postHeaders(origin,cookie),{action,args,sessionId:'forged'})).text);
  assert.equal((await post('binding.set',{novelId})).ok,true);
  assert.equal((await call('binding.get')).value.novelId,novelId);
  assert.equal((await call('binding.get',{},'forged')).value,null);
  const {value:chapter}=await post('chapter.create',{novelId,title:'第一章',content:'来自副屏'});
  assert.equal((await call('chapter.get',{novelId,chapterId:chapter.id})).value.content,'来自副屏');
  await call('chapter.update',{novelId,chapterId:chapter.id,expectedRevision:chapter.revision,content:'来自主屏'});
  assert.equal((await post('chapter.get',{novelId,chapterId:chapter.id})).value.content,'来自主屏');
  const socket=connect(Number(port),host);
  await once(socket,'connect');
  socket.write('POST /dispatch HTTP/1.1\r\nHost: '+host+':'+port+'\r\n');
  socket.on('error',()=>{});
  const closed=new Promise(done=>socket.once('close',done));
  await instance.close();
  await closed;
  const probe=createServer().listen(Number(port),host);
  await once(probe,'listening');
  probe.close();
});

test('all resources are protected and dispatch enforces each browser boundary independently',async t=>{
  const urls=[],calls=[],launched=Promise.withResolvers();
  const server=new StandaloneWindowServer(async payload=>{calls.push(payload);return {ok:true};},{launcher:url=>{urls.push(url);if(urls.length===2)launched.resolve();}});
  t.after(()=>server.close());
  const opening=Promise.all([server.open('first',{novelId:'</script><script>alert(1)</script>'}),server.open('second')]);
  await launched.promise;
  const {origin}=new URL(urls[0]);
  assert.equal(new URL(urls[1]).origin,origin);
  const cookie=await login(urls[0]);
  for(const path of ['/','/standalone.js','/icon.png','/avatar.png','/haoye.png','/health']){
    const denied=await send(origin+path);
    assert.equal(denied.status,403);
    assert.equal(denied.headers['cache-control'],'no-store');
    assert.equal(denied.headers['x-frame-options'],'DENY');
    assert.equal(denied.headers['x-content-type-options'],'nosniff');
    assert.match(denied.headers['content-security-policy'],/script-src 'self'/);
    assert.equal((await send(origin+path,{cookie,host:'invalid'})).status,403);
    const response=await send(origin+path,{cookie});
    assert.equal(response.status,200);
    assert.doesNotMatch(response.text,/<script>alert\(1\)/);
  }
  const headers=postHeaders(origin,cookie),post=(h,action='novel.list')=>send(origin+'/dispatch',h,{action,sessionId:'forged'});
  for(const name of ['origin','cookie','x-cuigengji-standalone','content-type']){
    const partial={...headers};delete partial[name];
    assert.equal((await post(partial)).status,403,name);
  }
  for(const wrong of [{host:'localhost'},{origin:'null'},{origin:origin+'.invalid'},{cookie:'bad=1'},{'x-cuigengji-standalone':'0'},{'content-type':'application/jsonp'}]){
    assert.equal((await post({...headers,...wrong})).status,403);
  }
  assert.equal((await post(headers,'standalone.open')).status,403);
  assert.equal(calls.length,0);
  const other=await login(urls[1]);
  await opening;
  for(const path of ['/avatar.png?extra','/assets/avatar.png','/package.json','/constructor','/standalone.js.map'])
    assert.equal((await send(origin+path,{cookie})).status,404);
  const both={...headers,cookie:cookie+'; '+other};
  for(const key of [cookie,other])assert.equal((await post({...both,'x-cuigengji-window':key.split('=')[0].split('_').at(-1)})).status,200);
  assert.deepEqual(calls.map(p=>p.sessionId),['first','second']);
});

test('unredeemed tickets expire at 60 seconds, and failed launches revoke the ticket',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  let url,fail=false;
  const launched=Promise.withResolvers();
  const server=new StandaloneWindowServer(async()=>({ok:true}),{launcher:value=>{url=value;if(fail)throw Error('missing');launched.resolve();}});
  t.after(()=>server.close());
  const rejected=assert.rejects(server.open('author'),/过期/);
  await launched.promise;
  t.mock.timers.tick(60_000);
  assert.equal((await send(url)).status,403);
  await rejected;
  fail=true;
  await assert.rejects(server.open('author'),/浏览器/);
  assert.equal((await send(url)).status,403);
});

test('buildChapterQuotePayload formats compact DSH QuoteSummary and clean AI blockquotes',()=>{
  const commented=buildChapterQuotePayload({
    novelTitle:'雾港来信',
    chapterTitle:'第3章 雨夜来信',
    quote:'我心里其实一直都很痛苦。\r\n每天晚上都睡不着觉。',
    comment:'这里太水，改克制一点',
    startLine:4,
    endLine:5,
  });
  assert.equal(commented.focusComposer,false);
  assert.equal(commented.summary.label,'第3章 雨夜来信 · 第4–5行');
  assert.equal(commented.summary.title,'《雾港来信》 / 第3章 雨夜来信（第4–5行）');
  assert.match(commented.summary.detail,/原文：「我心里其实一直都很痛苦。 每天晚上都睡不着觉。」/);
  assert.equal(commented.summary.body,'这里太水，改克制一点');
  assert.match(commented.text,/^\[正文批注\] 《雾港来信》 \/ 第3章 雨夜来信（第4–5行）\n原文：/);
  assert.match(commented.text,/\n修改意见：这里太水，改克制一点$/);

  const direct=buildChapterQuotePayload({
    chapterTitle:'第一章',
    quote:'灯苗晃了一下。',
    startLine:12,
    endLine:12,
  });
  assert.equal(direct.focusComposer,true);
  assert.equal(direct.summary.label,'第一章 · 第12行');
  assert.equal(direct.summary.detail,undefined);
  assert.equal(direct.summary.body,'「灯苗晃了一下。」');
  assert.equal(direct.text,'[正文引用] 第一章（第12行）\n灯苗晃了一下。');
});

test('ComposerQuoteBridge wakes waiting DSH listeners immediately and rejects offline sessions cleanly',async()=>{
  const bridge=new ComposerQuoteBridge();
  assert.deepEqual(bridge.push('sess-1',{text:'hello'}),{delivered:false,queued:0});

  const waiting=bridge.pull('sess-1',5000);
  const pushed=bridge.push('sess-1',{
    text:'[正文批注] 第3章\n原文：雨停了\n修改意见：再短一点',
    summary:{label:'第3章 · 第2行',title:'第3章（第2行）',detail:'原文：「雨停了」',body:'再短一点'},
    focusComposer:false,
  });
  assert.deepEqual(pushed,{delivered:true,queued:1});
  const drained=await waiting;
  assert.equal(drained.items.length,1);
  assert.equal(drained.items[0].summary.body,'再短一点');
  assert.equal(drained.items[0].focusComposer,false);

  const controller=new AbortController();
  const abortedPull=bridge.pull('sess-1',5000,controller.signal);
  controller.abort();
  await assert.rejects(abortedPull,{name:'AbortError'});
  bridge.close();
});
