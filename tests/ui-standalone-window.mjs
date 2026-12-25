// Real sidebar registration and standalone bundle, with a disposable library and no OS launcher.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {expect} from '@playwright/test';
import {LibraryService} from '../src/composition/library-runtime.ts';
import {createHumanDispatcher} from '../src/modules/access/rpc/human-actions.ts';
import {StandaloneWindowServer} from '../src/modules/author-ui/desktop/standalone-window.ts';
import {ComposerQuoteBridge} from '../src/modules/author-ui/desktop/composer-quote-bridge.ts';
import {submitInline} from './helpers/inline-create.mjs';
const sessionId='production-preview',title='雾港来信',first='第一章 灯塔';
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const editor=page=>page.getByRole('textbox',{name:'正文',exact:true});
const chapter=(page,name)=>page.locator('.chapter-item').getByText(name,{exact:true});
const colors=page=>page.locator('.cuigengji').evaluate(el=>{
  const style=getComputedStyle(el);
  return [document.body.dataset.theme,style.backgroundColor,style.color,style.getPropertyValue('--dsw-alias-state-business-primary').trim()];
});

async function checkGestures(page) {
  await page.evaluate(()=>{
    window.menuEvents=[];
    window.addEventListener('contextmenu',event=>window.menuEvents.push(event.defaultPrevented));
    window.addEventListener('wheel',event=>{
      if(event.ctrlKey)window.ctrlWheelPrevented=event.defaultPrevented;
    });
  });
  for(const selector of ['html','body','#root','.cuigengji'])
    await expect(page.locator(selector)).toHaveCSS('overscroll-behavior','none');
  const menuEvents=()=>page.evaluate(()=>window.menuEvents);
  const header=button(page,'作品首页');
  await header.click({button:'right'});
  await expect.poll(menuEvents).toEqual([true]);
  const viewport=()=>page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale]);
  const initial=await viewport();
  await header.hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0,-120);
  await page.keyboard.up('Control');
  await expect.poll(()=>page.evaluate(()=>window.ctrlWheelPrevented)).toBe(true);
  assert.deepEqual(await viewport(),initial);

  await chapter(page,first).click();
  await editor(page).click({button:'right'});
  await expect.poll(menuEvents).toEqual([true,false]);
  await page.keyboard.press('Escape');
  await button(page,'规划').click();
  const canvas=page.locator('.planning-canvas-scroll');
  await expect(canvas.locator('.planning-card')).toHaveCount(1);
  const menu=page.getByRole('menu',{name:'画布操作'});
  const camera=()=>canvas.locator('.planning-canvas').evaluate(el=>{
    const matrix=new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return {x:matrix.e,y:matrix.f,zoom:matrix.a};
  });
  const box=await canvas.boundingBox();
  const x=Math.floor(box.x+box.width-60),y=Math.floor(box.y+box.height-100);
  for(const mouseButton of ['right','middle']){
    const before=await camera();
    await page.mouse.move(x,y);
    await page.mouse.down({button:mouseButton});
    await page.mouse.move(x-120,y-40,{steps:6});
    await page.mouse.up({button:mouseButton});
    await expect.poll(async()=>{
      const after=await camera();
      return [Math.round(after.x-before.x),Math.round(after.y-before.y),after.zoom];
    }).toEqual([-120,-40,before.zoom]);
    await expect(menu).toHaveCount(0);
  }
  const count=(await menuEvents()).length;
  await page.mouse.click(x,y,{button:'right'});
  await expect(menu.getByRole('menuitem',{name:'新建情节'})).toBeVisible();
  await expect.poll(async()=>(await menuEvents()).slice(count)).toEqual([true]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  const before=await camera();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0,120);
  await page.keyboard.up('Control');
  await expect.poll(async()=>(await camera()).zoom).toBeLessThan(before.zoom);
  assert.deepEqual(await viewport(),initial);
}
export default async function standalone({root, context, bundle}) {
let server,launchUrl,failLaunch=true,composerQuotes;
const errors=[];
try {
  const libraries=new LibraryService(root),{store,maintenance}=libraries.current;
  await maintenance.ensureReady();
  composerQuotes=new ComposerQuoteBridge();
  const dispatch=createHumanDispatcher({},{
    dataRoot:root,libraries,maintenance,dispatch:store.dispatch.bind(store),workbenchView:store.workbenchView.bind(store),
    openStandalone:(id,args,signal)=>server.open(id,args,signal),
    composerQuotes,
  });
  const profileDir=join(root,'browser-profile');
  server=new StandaloneWindowServer(dispatch,{profileDir,timeoutMs:2500,version:()=>libraries.windowVersion(),launcher:(url,args)=>{
    assert.ok(args.includes('--user-data-dir='+profileDir));
    assert.ok(args.includes('--app='+url));
    if(failLaunch)throw Error('fixture launcher unavailable');
    launchUrl=url;
  }});
  const actor={kind:'human',sessionId,workbench:true};
  const call=(action,args)=>store.dispatch(action,args,actor);
  const {id:novelId}=await call('novel.create',{title});
  await call('binding.set',{novelId});
  const {id:chapterId}=await call('chapter.create',{novelId,title:first,content:'港口起雾了。'});
  await call('planning.apply',{novelId,requestId:crypto.randomUUID(),operations:[
    {op:'node.create',value:{title:'旧港',position:{x:80,y:80}}},
  ]});
  const saved=async()=>(await call('chapter.get',{novelId,chapterId})).content;

  context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
  const host=await context.newPage(),panel=host.locator('.sidebar-fixture-panel');
  let libraryReads=0,directoryReads=0,requestedChapter;
  await host.exposeFunction('hostDispatch',payload=>{
    if(payload.action==='workbench.view'&&payload.args.view==='library')libraryReads++;
    if(payload.action==='workbench.view'&&payload.args.view==='chapters')directoryReads++;
    if(payload.action==='standalone.open')requestedChapter=payload.args.chapterId;
    return dispatch(payload,new AbortController().signal);
  });
  await host.route('https://sidebar.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div id="root"></div>'}));
  await host.goto('https://sidebar.test/');
  await host.addScriptTag({content:bundle});
  await chapter(host,first).click();
  await expect(editor(host)).toHaveValue('港口起雾了。');
  // Sidebar inline quick-comment drops directly into DSH composer as a removable chip.
  await editor(host).evaluate(el=>{
    el.focus({preventScroll:true});
    el.setSelectionRange(0,5);
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  await button(host,'带意见塞入').click();
  const hostComment=host.getByRole('dialog',{name:'带意见塞入对话'}).getByRole('textbox',{name:'修改意见'});
  await hostComment.fill('开篇加一点海腥味');
  await hostComment.press('Enter');
  const hostQuotes=host.locator('[data-testid="fixture-quotes"] .sidebar-fixture-quote');
  await expect(hostQuotes).toHaveCount(1);
  await expect(hostQuotes.first()).toContainText('开篇加一点海腥味');
  await hostQuotes.first().getByRole('button',{name:'移除引用'}).click();
  await expect(hostQuotes).toHaveCount(0);
  await button(host,'独立窗口').click();
  await expect(host.getByRole('alert')).toContainText('未能启动浏览器');
  await expect(panel).toBeVisible();
  await expect(host.locator('.window-notice')).toHaveCount(0);
  failLaunch=false;
  const loading=host.locator('.navigation-actions button[aria-busy=true]').filter({hasText:'正在打开…'});
  await button(host,'独立窗口').click();
  await expect(loading).toBeDisabled();
  await expect(loading.locator('span')).toBeVisible();
  await expect(host.getByRole('alert')).toContainText('接管超时');
  await expect(panel).toBeVisible();
  await expect(button(host,'独立窗口')).toBeEnabled();
  assert.equal((await fetch(launchUrl,{redirect:'manual'})).status,403);

  async function reopen() {
    const before=libraryReads;
    await button(host,'展开试用侧栏').click();
    await expect.poll(()=>libraryReads).toBeGreaterThan(before);
    await expect(host.locator('.window-notice span')).toHaveText('已在独立窗口打开工作台');
    await expect(host.getByRole('alert')).toHaveCount(0);
  }
  async function openWindow(theme,action) {
    await host.evaluate(theme=>{
      const dark=theme==='dark',body=document.body;
      body.dataset.theme=theme;
      body.toggleAttribute('data-ds-dark-theme',dark);
      body.toggleAttribute('data-ds-light-theme',!dark);
      body.style.setProperty('--dsw-alias-bg-base',dark?'#191b22':'#fffef8');
      body.style.setProperty('--dsw-alias-label-primary',dark?'#e4edf5':'#212331');
      body.style.setProperty('--dsw-alias-state-business-primary',dark?'#afcaff':'#305ebb');
    },theme);
    const expected=await colors(host);
    launchUrl=undefined;
    const feedback=await button(host,action).evaluate(el=>new Promise(resolve=>{
      el.click();
      requestAnimationFrame(()=>resolve(document.querySelector('.navigation-actions [aria-busy=true]')?.textContent));
    }));
    assert.equal(feedback,'正在打开…');
    await expect.poll(()=>launchUrl).toBeTruthy();
    await expect(panel).toBeVisible();
    await expect(loading).toBeDisabled();
    assert.equal(requestedChapter,chapterId);
    assert.match(launchUrl,/^http:\/\/127\.0\.0\.1:\d+\/open\?ticket=[a-f0-9]{64}$/);
    const page=await context.newPage();
    let chapterReads=0;
    page.on('request',r=>{
      if(r.url().endsWith('/dispatch')&&r.postDataJSON().action==='chapter.get')chapterReads++;
    });
    const script=Promise.withResolvers();
    await page.route('**/standalone.js',async route=>{
      await script.promise;
      await route.continue();
    });
    const response=await page.goto(launchUrl,{waitUntil:'commit'});
    try {
      await expect(panel).toBeHidden();
      await expect(page.getByRole('status')).toHaveText('催更姬 · 正在打开工作台…');
      await expect(page.locator('html')).toHaveCSS('background-color',theme==='dark'?'rgb(25, 27, 34)':'rgb(255, 254, 248)');
    } finally {script.resolve();}
    await expect(editor(page)).toHaveValue('港口起雾了。');
    assert.equal(chapterReads,1);
    const redirect=await response.request().redirectedFrom().response();
    assert.equal(redirect.status(),302);
    assert.equal(redirect.headers().location,'/');
    assert.equal(page.url(),new URL('/',launchUrl).href);
    await expect(page).toHaveTitle('催更姬 · '+title);
    await expect(button(page,'独立窗口')).toHaveCount(0);
    assert.deepEqual(await colors(page),expected);
    return page;
  }
  const light=await openWindow('light','独立窗口');
  const hiddenReads=directoryReads,hiddenSince=Date.now();
  await checkGestures(light);
  await button(light,'作品首页').click();
  await expect(light).toHaveTitle('催更姬');
  await button(light,'打开作品 '+title).click();
  await expect(light).toHaveTitle('催更姬 · '+title);
  // Span a full production polling interval while the original React tree is still mounted.
  await new Promise(done=>setTimeout(done,Math.max(0,5300-(Date.now()-hiddenSince))));
  assert.equal(directoryReads-hiddenReads,0);
  console.log('Hidden sidebar chapter directory requests over 5.3s:',directoryReads-hiddenReads);
  await light.close();
  await reopen();
  const secondary=await openWindow('dark','再开一次');
  await chapter(secondary,first).click();
  await expect(editor(secondary)).toHaveValue('港口起雾了。');
  // Standalone window (with DSH right sidebar hidden!) pushes quote live into DSH chat box.
  await editor(secondary).evaluate(el=>{
    el.focus({preventScroll:true});
    el.setSelectionRange(0,5);
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  await button(secondary,'带意见塞入').click();
  const secComment=secondary.getByRole('dialog',{name:'带意见塞入对话'}).getByRole('textbox',{name:'修改意见'});
  await secComment.fill('副屏跨窗改稿意见');
  await secComment.press('Enter');
  await expect(secondary.locator('.quote-savebar-notice')).toHaveText('已带意见塞进对话');
  await expect(hostQuotes).toHaveCount(1);
  await expect(hostQuotes.first()).toContainText('副屏跨窗改稿意见');
  await hostQuotes.first().getByRole('button',{name:'移除引用'}).click();
  await expect(hostQuotes).toHaveCount(0);
  const fromWindow='副屏写下的来信。\n\n潮水渐涨。';
  await editor(secondary).fill(fromWindow);
  await editor(secondary).press('Control+s');
  await expect.poll(saved).toBe(fromWindow);
  await button(secondary,'＋ 章节').click();
  await submitInline(secondary,'章节名称','第二章 雾笛');
  await chapter(secondary,first).click();
  await reopen();
  await expect(editor(host)).toHaveValue(fromWindow);
  await host.locator('.directory-back').click();
  await expect(chapter(host,'第二章 雾笛')).toBeVisible();
  await chapter(host,first).click();
  await button(host,'关闭').click();
  await expect(host.locator('.window-notice')).toHaveCount(0);

  const fromHost='主屏回信。\n灯塔在远处闪烁。';
  await editor(host).fill(fromHost);
  await button(host,'立即保存').click();
  await expect.poll(saved).toBe(fromHost);
  const refreshed=secondary.waitForRequest(request=>{
    if(!request.url().endsWith('/dispatch'))return false;
    const {action,args}=request.postDataJSON();
    return action==='workbench.view'&&args.view==='library';
  });
  await secondary.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await refreshed;
  await expect(editor(secondary)).toHaveValue(fromHost);
  const live='第二封信，无需切换焦点。';
  await editor(secondary).fill(live);
  await button(secondary,'立即保存').click();
  await expect.poll(saved).toBe(live);
  await expect(editor(host)).toHaveValue(live,{timeout:12000});

  const draft='　　未保存的第一段。\n\n'+('雾里传来汽笛声。🌊\n'.repeat(80))+'　　末尾仍在。';
  await editor(secondary).fill(draft);
  const cached=()=>secondary.evaluate(id=>{
    const key=Object.keys(localStorage).find(k=>k.startsWith('cuigengji:draft:v2:')&&k.endsWith(':chapter:'+id));
    return key&&JSON.parse(localStorage.getItem(key)).value.content;
  },chapterId);
  await expect.poll(cached).toBe(draft);
  await server.close();
  await expect(secondary.locator('.window-notice')).toContainText('与 DSH 连接已断开',{timeout:12000});
  await expect(editor(secondary)).toHaveValue(draft);
  assert.equal(await cached(),draft);
  assert.equal(await saved(),live);
  assert.deepEqual(errors,[]);
} finally {
  composerQuotes?.close();
  await server?.close();
}

}
