// Actual bundled DSH Host + browser integration, using only disposable data.
// This test never sends a chat message or calls a model provider.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,expect} from '@playwright/test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {selectSettingsCategory} from '../tests/helpers/navigation.mjs';
import {desktopLauncher,openDesktopWorkbench} from './desktop-workbench.mjs';

const argv=process.argv.slice(2),arg=name=>argv[argv.indexOf(name)+1];
assert.ok((argv.includes('--desktop-exe')!==argv.includes('--cli'))&&argv.includes('--package'),'(--desktop-exe <exe> | --cli <bin.js> --pnpm <pnpm.mjs>) --package <tgz> [--report <json>]');
const cliMode=argv.includes('--cli');
const exe=cliMode?process.execPath:resolve(arg('--desktop-exe')),archive=resolve(arg('--package'));
const hostCli=cliMode?realpathSync(resolve(arg('--cli'))):join(dirname(exe),'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js');
const hostAnchor=cliMode?resolve(dirname(hostCli),'../package.json'):undefined;
if(cliMode)assert.ok(argv.includes('--pnpm'),'CLI acceptance needs an explicit pnpm.mjs from a trusted runtime');
const manifest=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const root=await mkdtemp(join(tmpdir(),'cuigengji-host-compat-')),home=join(root,'home'),profile=join(home,'profiles/compatibility');
const runtime=join(dirname(exe),'resources/runtime'), windows=process.env.SystemRoot||'C:\\Windows';
const env={...process.env,DSH_HOME:home,CUIGENGJI_USAGE_ROOT:join(home,'cuigengji/usage'),CUIGENGJI_EXTERNAL_ROOT:join(home,'cuigengji/external'),CUIGENGJI_DATA_ROOT:join(root,'novel-data'),DSH_DESKTOP_NODE_EXECUTABLE:exe,ELECTRON_RUN_AS_NODE:'1',CI:'true',
  PNPM_HOME:join(root,'pnpm'),PATH:[cliMode?dirname(exe):join(runtime,'bin'),join(windows,'System32'),windows].join(';')};
for(const key of ['NODE_OPTIONS','DEEPSEEK_API_KEY','OPENAI_API_KEY','DSH_URL','DSH_TOKEN'])delete env[key];
const report={ok:false,pluginVersion:manifest.version,hostKind:cliMode?'npm-web':'desktop-bundled-web',modelCalls:0,checks:[]};
let child,browser,page,log='';
try {
  await mkdir(profile,{recursive:true});
  await writeFile(join(profile,'package.json'),JSON.stringify({name:'isolated-host-compatibility',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}));
  const installed=spawnSync(exe,['--expose-internals',fileURLToPath(new URL('./desktop-package-operation.mjs',import.meta.url)),JSON.stringify({
    initializeProfile:true,
    context:{profile:'compatibility',dir:profile,cwd:root,home},args:['add',archive,...(argv.includes('--registry')?['--registry='+arg('--registry')]:[])],options:{execution:'service',outputBytes:5000,activateNewBundles:true,idleTimeoutMs:120000,lookupTimeoutMs:20000,lockWaitMs:10000},
    ...(cliMode?{runtime:{anchor:hostAnchor,pnpm:resolve(arg('--pnpm'))}}:{}),
  })],{env,encoding:'utf8',windowsHide:true,timeout:240000});
  assert.equal(installed.status,0,installed.stderr||installed.stdout||installed.error?.message);
  const installation=JSON.parse(installed.stdout.trim().split(/\r?\n/).at(-1));
  assert.equal(installation.exitCode,0,installation.output);report.dshVersion=installation.runtimeVersion;
  const metadata=spawnSync(exe,['--expose-internals',fileURLToPath(new URL('./check-installed-metadata.mjs',import.meta.url)),profile,...(hostAnchor?[hostAnchor]:[])],{env,encoding:'utf8',windowsHide:true,timeout:30000});
  assert.equal(metadata.status,0,metadata.stderr||metadata.stdout);report.metadata=JSON.parse(metadata.stdout.trim());
  assert.equal(report.metadata.version,manifest.version,'The workbench must load the release candidate');
  if(!cliMode){
    const entry=join(profile,'node_modules',manifest.name,'runtime/adapters/dsh/rename-installation.js');
    const before=await readFile(join(profile,'package.json'),'utf8');
    const preview=spawnSync(exe,['--expose-internals',entry,'--profile',profile,'--home',home],
      {env,encoding:'utf8',windowsHide:true,timeout:60000});
    assert.equal(preview.status,0,preview.stderr||preview.stdout||preview.error?.message);
    const rename=JSON.parse(preview.stdout);
    assert.equal(rename.mode,'preview');
    assert.equal(rename.installedVersion,manifest.version);
    assert.deepEqual(rename.changedFiles,[]);
    assert.equal(await readFile(join(profile,'package.json'),'utf8'),before);
    report.checks.push('offline migration preview loads the desktop lock helper in a default profile without changing settings');
  }
  const probe=join(root,'probe.mjs');
  await mkdir(join(root,'writing-workspace'));
  await writeFile(probe,`export const inject=['connection','cuigengji','tools','skills','workspaceRegistry'];
export function apply(ctx){ctx.connection.fetch.register({path:'/api/isolated-cuigengji-probe',methods:['POST'],requestBody:'buffered',fetch:async request=>{
  const {sessionId,name,action,args}=await request.json();
  if(name==='fixture-workspace')return Response.json({id:(await ctx.workspaceRegistry.create(args.path,'兼容验收')).id});
  const tools=['cuigengji_project','cuigengji_plan','cuigengji_memory','cuigengji_context','cuigengji_guidance','cuigengji_maintenance','cuigengji_variables'];
  for(const tool of tools)if(!ctx.tools.get(tool))throw new Error('Missing tool '+tool);
  const skills=(await ctx.skills.list()).filter(skill=>skill.name.startsWith('cuigengji-')).map(skill=>skill.name);
  const result=await ctx.tools.get(name).execute(name==='cuigengji_guidance'?{section:action,args}:{action,args},{agent:{id:sessionId},callId:crypto.randomUUID(),signal:request.signal});
  return Response.json({tools,skills,result:JSON.parse(result)});
}});}`);
  const patch=join(root,'probe.patch.yml');await writeFile(patch,`- insert:\n    - id: isolated-compatibility-probe\n      name: ${JSON.stringify(probe)}\n`);
  child=spawn(exe,['--expose-internals',hostCli,'--profile','compatibility','--patch',patch,'--host','127.0.0.1','--port','0','--no-open'],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  const url=await new Promise((done,reject)=>{
    // Cold alpha Hosts load a larger first-run plugin tree on Windows.
    const timer=setTimeout(()=>reject(new Error('Host startup timed out')),120000);
    const receive=bytes=>{log+=bytes;const match=log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/);if(match){clearTimeout(timer);done(match[0]);}};
    child.stdout.on('data',receive);child.stderr.on('data',receive);child.once('exit',code=>{clearTimeout(timer);reject(new Error('Host exited '+code));});child.once('error',reject);
  });
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||undefined});page=await browser.newPage({locale:'zh-CN',viewport:{width:1600,height:1000}});
  const errors=[],failedRpc=[];let sessionId;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(request.url().endsWith('/api/cuigengji/dispatch')){const payload=request.postDataJSON()?.payload;if(payload?.sessionId)sessionId=payload.sessionId;}});
  page.on('response',response=>{if(response.url().endsWith('/api/cuigengji/dispatch')&&response.status()!==200)failedRpc.push(response.status());});
  await page.goto(url);
  const launcher=await desktopLauncher(page);
  const seeded=await page.request.post(new URL('/api/isolated-cuigengji-probe',url).href,{headers:{origin:new URL(url).origin},data:{name:'fixture-workspace',args:{path:join(root,'writing-workspace')}}});
  assert.equal(seeded.status(),200);await expect(page.getByRole('treeitem',{name:'兼容验收',exact:true})).toBeVisible();
  const workbench=await openDesktopWorkbench(page,launcher,manifest.version);
  report.checks.push('visible workbench version agrees with the installed manifest');
  await workbench.getByRole('button',{name:'＋ 新建作品',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'作品名称',exact:true});await dialog.getByLabel('输入值').fill('雾港 · 新宿主兼容验收');await dialog.getByRole('button',{name:/^(确定|Confirm)$/}).click();
  await expect(workbench.getByRole('button',{name:'规划',exact:true})).toBeVisible();assert.ok(sessionId);
  const rpc=async(action,args={})=>{
    const result=await page.evaluate(async({action,args,sessionId})=>{
      const response=await fetch('/api/cuigengji/dispatch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:crypto.randomUUID(),method:'cuigengji/dispatch',payload:{action,args,sessionId}})});
      return {status:response.status,result:(await response.json()).result};
    },{action,args,sessionId});assert.equal(result.status,200);assert.equal(result.result.ok,true,JSON.stringify(result));return result.result.value;
  };
  if(!cliMode){
    assert.equal((await rpc('settings.get')).standaloneAvailable,true);
    await expect(workbench.locator('.workbench-header').getByRole('button',{name:'独立窗口',exact:true})).toBeVisible();
    report.checks.push('desktop sidebar offers the standalone window without launching an external browser');
  }
  assert.equal(await rpc('binding.get'),null,'browsing and creating a work must not bind the conversation');
  const novelId=(await rpc('novel.list')).find(book=>book.title==='雾港 · 新宿主兼容验收').id;
  const chapter=await rpc('chapter.create',{novelId,title:'第一章 兼容验收',content:'　　雨停以后，灯还亮着。'});
  await rpc('graph.create',{novelId,type:'character_card',name:'林岚',summary:'雾港守夜人',content:'她在雨夜寻找失踪的信使。'});
  await rpc('graph.create',{novelId,type:'world_entry',name:'雾港街区',summary:'逐行编辑验收',content:''});
  await rpc('planning.apply',{novelId,requestId:crypto.randomUUID(),operations:[{op:'node.create',value:{title:'灯塔来信',summary:'在码头发现新线索',content:'两条行动线索在灯塔会合。',position:{x:200,y:200}}}]});
  await workbench.getByRole('complementary',{name:'章节目录',exact:true}).getByText('第一章 兼容验收',{exact:true}).click();const prose=workbench.getByRole('textbox',{name:'正文',exact:true});await expect(prose).toHaveValue('　　雨停以后，灯还亮着。');
  const probeTool=async(name,action,args={})=>{
    const response=await page.request.post(new URL('/api/isolated-cuigengji-probe',url).href,{headers:{origin:new URL(url).origin},data:{sessionId,name,action,args}});assert.equal(response.status(),200);return response.json();
  };
  let edited='　　雨停以后，灯还亮着。\n\n　　门外传来**脚步声**。';await prose.fill(edited);await expect.poll(async()=>(await rpc('chapter.get',{novelId,chapterId:chapter.id})).content).toBe(edited);
  await expect(workbench.getByRole('button',{name:'页内预览',exact:true})).toHaveCount(0);
  await workbench.getByLabel('章节设置',{exact:true}).click();
  await expect(workbench.getByRole('button',{name:'阅读预览',exact:true})).toHaveCount(0);
  await workbench.getByRole('button',{name:'改动对比',exact:true}).click();
  const compare=workbench.getByRole('region',{name:'修改前后对比',exact:true});
  await expect(compare).toBeVisible();
  await compare.getByRole('button',{name:'返回正文',exact:true}).click();
  await expect(prose).toHaveValue(edited);
  report.checks.push('sidebar entry, first work, manuscript read/edit/autosave');
  await prose.evaluate(el=>{el.focus();const at=el.value.indexOf('脚步声');el.setSelectionRange(at,at+3);});
  await prose.press('Control+Alt+m');
  const commentDialog=workbench.getByRole('dialog',{name:'带意见塞入对话'});
  await expect(commentDialog).toBeVisible();
  const commentInput=commentDialog.getByRole('textbox',{name:'修改意见'});
  await commentInput.fill('点明是谁走近。');
  await commentInput.press('Enter');
  await expect(commentDialog).toBeHidden();
  await expect(workbench.locator('.quote-savebar-notice')).toHaveText('已带意见塞进对话');
  const dshQuote=page.locator('[data-quote-preview]').last();
  await expect(dshQuote).toBeVisible({timeout:10000});
  await expect(dshQuote).toContainText('点明是谁走近');
  // Remove the quote chip natively inside DSH composer to verify the full Claude Code-style loop.
  await dshQuote.locator('button').click({force:true});
  await expect(page.locator('[data-quote-preview]')).toHaveCount(0);
  // Keep verifying backend atomic chapter revision & tool replay on the installed host.
  const target={novelId,chapterId:chapter.id};
  const note=await rpc('annotation.create',{...target,chapterRevision:chapter.revision+1,start:edited.indexOf('脚步声'),end:edited.indexOf('脚步声')+3,quote:'脚步声',content:'点明是谁走近。'});
  const listed=(await probeTool('cuigengji_project','annotation.list',target)).result.items;
  assert.equal(listed[0].quote,'脚步声');assert.equal(listed[0].author,'human');
  const revision={novelId,requestId:crypto.randomUUID(),items:[
    {action:'chapter.update',args:{chapterId:chapter.id,expectedRevision:listed[0].chapterRevision,patch:{oldText:listed[0].quote,newText:'守夜人的脚步声'}}},
    {action:'annotation.resolve',args:{chapterId:chapter.id,annotationId:note.id,expectedRevision:listed[0].revision}},
  ]};
  const applied=await probeTool('cuigengji_context','context.commitBatch',revision);
  assert.equal(applied.result.items[1].resolved,true);
  assert.deepEqual((await probeTool('cuigengji_context','context.commitBatch',revision)).result,applied.result);
  edited=edited.replace('脚步声','守夜人的脚步声');
  await expect(prose).toHaveValue(edited,{timeout:15000});
  report.checks.push('author inline-commented selection into native DSH QuoteNode chip and removed it; atomic revision and editor sync verified');
  await workbench.getByRole('button',{name:'规划',exact:true}).click();await expect(workbench.getByRole('button',{name:'灯塔来信',exact:true})).toBeVisible();
  const scene=(await rpc('planning.list',{novelId})).items.find(node=>node.title==='灯塔来信');
  await rpc('planning.apply',{novelId,requestId:crypto.randomUUID(),operations:[{op:'node.update',id:scene.id,expectedRevision:scene.revision,value:{content:'修订后的灯塔来信规划。'}}]});
  const cleanup={novelId,scope:'planning-history',entityId:scene.id,filter:{mode:'selected',revisions:[1]}};
  const preview=await rpc('cleanup.preview',cleanup);
  await rpc('cleanup.apply',{...cleanup,token:preview.token,confirm:true,requestId:crypto.randomUUID()});
  await workbench.getByLabel('规划更多操作',{exact:true}).click();await workbench.getByRole('button',{name:/修改记录$/}).click();
  const history=workbench.locator('.planning-history');await expect(history).toBeVisible();
  await expect(history.locator('pre').filter({hasText:'版本 1 已清理'})).toHaveCount(2);
  await expect(workbench.getByRole('alert',{name:'催更姬界面异常'})).toHaveCount(0);
  await history.getByRole('button',{name:'关闭记录',exact:true}).click();
  report.checks.push('installed planning history remains usable after permanent cleanup of old card snapshots');
  await workbench.getByRole('button',{name:'设定',exact:true}).click();await expect(workbench.getByRole('button',{name:'林岚',exact:true})).toBeVisible();
  for(const name of ['林岚','雾港街区']) {
    // The resizable directory can cover a card's canvas position; open the
    // visible explorer entry as a user would, without bypassing hit testing.
    const showDirectory=workbench.getByRole('button',{name:'显示组织侧栏',exact:true});
    if(await showDirectory.isVisible())await showDirectory.click();
    await workbench.getByRole('button',{name:`选中 ${name}`,exact:true}).dblclick();
    await workbench.getByRole('button',{name:'编辑',exact:true}).click();
    const editor=workbench.getByRole('textbox',{name:'全文',exact:true});await editor.fill('');await editor.click();
    let body='',previousTop=0;
    for(let line=1;line<=65;line++) {
      const text=`第${String(line).padStart(2,'0')}行记录`;
      await page.keyboard.insertText(text);await page.keyboard.press('Enter');body+=text+'\n';
      if(line===20)await page.waitForTimeout(5200); // Polling must not disturb a live draft.
      const position=await editor.evaluate(element=>({start:element.selectionStart,end:element.selectionEnd,innerTop:element.scrollTop,top:element.closest('.detail-scroll').scrollTop,clipped:element.scrollHeight-element.clientHeight}));
      assert.equal(position.start,body.length,`${name} line ${line}: caret`);assert.equal(position.end,body.length);
      assert.ok(position.clipped<=1,`${name} line ${line}: clipped text`);assert.equal(position.innerTop,0);
      assert.ok(position.top>=previousTop-1,`${name} line ${line}: upward scroll jump`);previousTop=position.top;
    }
    await expect(editor).toHaveValue(body);await workbench.getByRole('button',{name:'保存设定',exact:true}).click();
    await expect(workbench.getByRole('button',{name:'编辑',exact:true})).toBeVisible();
    const node=(await rpc('graph.list',{novelId})).find(node=>node.name===name);assert.equal((await rpc('graph.get',{novelId,nodeId:node.id})).content,body);
    await workbench.getByRole('button',{name:'‹ 返回设定',exact:true}).click();
  }
  report.checks.push('real DSH character/world editors: 65 Enter lines, background polling, caret/scroll and saved content');
  await workbench.getByRole('button',{name:'设置',exact:true}).click();await selectSettingsCategory(page,'数据与存储');
  await expect(page.getByLabel('正文自动保存',{exact:true})).toBeVisible();
  await selectSettingsCategory(page,'编辑与外观');
  await expect(page.getByLabel('正文自动保存',{exact:true})).toHaveCount(0);
  await selectSettingsCategory(page,'AI与写作');await page.getByRole('button',{name:'创作记忆',exact:true}).click();
  const creativeTitle='第一卷视角',creativeBody='1. **严守人物知情边界**：读者跟着徒弟一起作判断。';
  const memoryPage=workbench.getByRole('region',{name:'创作记忆',exact:true});
  await memoryPage.getByRole('button',{name:'＋ 开始书写',exact:true}).click();
  await memoryPage.getByLabel('第 1 节标题').fill(creativeTitle);
  await memoryPage.getByLabel('第 1 节标题').press('Enter');
  const rich=memoryPage.locator('.memo-body');
  await rich.evaluate((el,text)=>{
    const data=new DataTransfer();data.setData('text/plain',text);
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  },creativeBody);
  await expect(rich.locator('ol li strong')).toHaveText('严守人物知情边界');
  await expect(rich).not.toContainText('**');
  const saveDocument=memoryPage.getByRole('button',{name:'保存',exact:true});
  await saveDocument.click();
  await expect(saveDocument).toBeDisabled();
  await expect(memoryPage.locator('.memo-bar [role=status]')).toContainText('已保存');
  await expect(memoryPage.locator('.memo-section')).toHaveAttribute('data-paused','false');
  const savedMemory=await rpc('creativeMemory.read',{novelId,view:'full'});
  assert.equal(savedMemory.items.length,1);
  const [savedItem]=savedMemory.items;
  assert.ok(savedItem.id);
  assert.deepEqual([savedItem.title,savedItem.content,savedItem.enabled],[creativeTitle,creativeBody,true]);
  assert.equal(savedMemory.effective.text,'【'+creativeTitle+'】\n'+creativeBody);
  assert.equal((await rpc('creativeMemory.read',{novelId,full:true})).content,'## '+creativeTitle+'\n\n'+creativeBody);
  await expect(memoryPage.locator('.ProseMirror')).toHaveCount(0);
  await expect(rich.locator('ol li strong')).toHaveText('严守人物知情边界');
  await expect(rich).not.toContainText('**');
  await rich.locator('strong').click();
  await expect(memoryPage.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.insertText('的');
  await expect(rich).not.toContainText('**');
  await expect(rich.locator('strong')).toHaveText('严守人物的知情边界');
  await saveDocument.click();
  await expect(memoryPage.locator('.memo-bar [role=status]')).toContainText('已保存');
  await expect(saveDocument).toBeDisabled();
  const editedMemory=await rpc('creativeMemory.read',{novelId,view:'full'});
  const editedBody=creativeBody.replace('人物知情','人物的知情');
  assert.equal(editedMemory.items[0].content,editedBody);
  await memoryPage.getByLabel('创作记忆更多操作').click();
  await memoryPage.getByRole('button',{name:'查看 AI 收到的内容',exact:true}).click();
  const memoryPreview=page.getByRole('dialog',{name:'查看 AI 收到的内容',exact:true});
  await expect(memoryPreview.locator('pre')).toHaveText(editedMemory.effective.text);
  await memoryPreview.getByRole('button',{name:'关闭查看 AI 收到的内容',exact:true}).click();
  report.checks.push('data settings, document creative memory creation, enabled state, saved projection and effective AI preview');
  await page.getByRole('button',{name:'作品首页',exact:true}).click();await workbench.getByRole('button',{name:'导出《雾港 · 新宿主兼容验收》',exact:true}).click();await expect(workbench.getByRole('heading',{name:'导入 / 导出',exact:true})).toBeVisible();await expect(workbench.getByRole('button',{name:'下载文件',exact:true})).toBeEnabled();
  report.checks.push('planning canvas, character/world settings, presets, transfer');
  await probeTool('cuigengji_project','novel.focus',{novelId});
  const handoff=await probeTool('cuigengji_project','novel.handoff');assert.equal(handoff.result.novel.id,novelId);assert.equal(handoff.skills.length,7);assert.ok(handoff.skills.includes('cuigengji-variables'));
  assert.equal(handoff.result.creativeMemory.headings[0].title,creativeTitle);
  const readMemory=async args=>(await probeTool('cuigengji_context','creativeMemory.read',args)).result;
  const creative=await readMemory({view:'item',itemId:savedItem.id});
  assert.equal(creative.content,editedBody);
  assert.equal(creative.contentHash,editedMemory.contentHash);
  const nextTitle='开篇视角',nextText='【'+nextTitle+'】\n'+editedBody;
  const updatedMemory=(await probeTool('cuigengji_context','creativeMemory.update',{
    expectedRevision:creative.revision,expectedHash:creative.contentHash,requestId:crypto.randomUUID(),
    reason:'作者要求将第一卷视角改名为开篇视角',operations:[{op:'update',itemId:savedItem.id,title:nextTitle}],
  })).result;
  assert.equal(updatedMemory.changed,true);
  assert.equal(updatedMemory.revision,creative.revision+1);
  const effective=await readMemory({view:'effective'});
  assert.equal(effective.text,nextText);
  assert.equal(effective.included[0].id,savedItem.id);
  assert.equal(effective.effectiveHash,updatedMemory.effectiveHash);
  assert.equal((await probeTool('cuigengji_project','novel.handoff')).result.creativeMemory.headings[0].title,nextTitle);
  report.checks.push('DSH handoff and versioned single-memory rename preserve identity and update effective content');
  const memory=await probeTool('cuigengji_memory','graph.list');assert.ok(memory.result.some(node=>node.name==='林岚'));
  const planning=await probeTool('cuigengji_plan','planning.list');assert.equal(planning.result.items[0].title,'灯塔来信');
  const cards=memory.result.slice(0,2);
  assert.equal(cards.length,2);
  const materials=[{kind:'chapter',id:chapter.id},...cards.map(card=>({kind:'setting',id:card.id})),{kind:'planning',id:scene.id}];
  const readMaterials=(await probeTool('cuigengji_context','context.readMany',{novelId,items:materials})).result.items;
  assert.deepEqual(readMaterials.map(item=>[item.ok,item.kind,item.id]),materials.map(item=>[true,item.kind,item.id]));
  assert.equal(readMaterials[0].content,edited);
  const batchEdits={novelId,requestId:crypto.randomUUID(),reason:'合成作品核对故事时间',
    updates:readMaterials.filter(item=>item.kind==='setting').map(({id,revision})=>({nodeId:id,expectedRevision:revision,storyTime:'灯塔来信前夜'}))};
  const savedEdits=(await probeTool('cuigengji_memory','graph.updateMany',batchEdits)).result;
  assert.deepEqual(savedEdits.items.map(item=>[item.id,item.revision,item.changed]),batchEdits.updates.map(item=>[item.nodeId,item.expectedRevision+1,true]));
  assert.deepEqual((await probeTool('cuigengji_memory','graph.updateMany',batchEdits)).result,savedEdits);
  report.checks.push('installed DSH reads chapters, settings and planning together, updates two cards and replays the saved receipt');
  const maintenance=await probeTool('cuigengji_maintenance','verify',{expectedVersion:manifest.version,expectedNovelIds:[novelId]});assert.equal(maintenance.result.verified,true);
  report.checks.push('real host tool and Skill registries, handoff, MCP, planning, integrity');
  const configuredPreset=await rpc('preset.get',{novelId});
  await rpc('preset.set',{novelId,expectedRevision:configuredPreset?.revision||0,preset:{name:'只读接入验收',enabled:true,blocks:[{identifier:'external-test-style',name:'文风',enabled:true,content:'通过人物行动推进情节。'}]}});
  const readerProfile=await rpc('external.create',{name:'独立查阅验收',modules:['manuscript','settings','planning','guidance']});
  const listGrants=async()=>(await probeTool('cuigengji_connections','external.status')).result.profiles;
  const grant=await probeTool('cuigengji_connections','external.create',{name:'桌面管理验收',novelIds:[novelId],permissions:{manuscript:'read',settings:'write'}});
  assert.deepEqual((await rpc('external.status')).profiles.find(p=>p.id===grant.result.id).permissions,grant.result.permissions);
  const authored=await rpc('external.update',{id:grant.result.id,expectedRevision:grant.result.revision,permissions:{manuscript:'write',settings:'none'}});
  const reread=(await listGrants()).find(p=>p.id===grant.result.id);
  assert.equal(reread.revision,authored.revision);assert.equal(reread.permissions.manuscript,'write');assert.equal(reread.permissions.settings,'none');
  await probeTool('cuigengji_connections','external.revoke',{id:reread.id,expectedRevision:reread.revision});
  assert(!(await rpc('external.status')).profiles.some(p=>p.id===reread.id));
  report.checks.push('installed DSH agent and author RPC share versioned novel scopes and three-level module grants');
  const readerClient=new Client({name:'installed-package-reader',version:'1.0'},{capabilities:{}});
  try{
    const spec=readerProfile.clientConfig.mcpServers[readerProfile.serverName];
    await readerClient.connect(new StdioClientTransport({...spec,stderr:'pipe'}));
    const query=async(name,args={})=>{const result=await readerClient.callTool({name,arguments:args});assert.ok(!result.isError,result.content[0]?.text);return JSON.parse(result.content[0].text);};
    assert.ok((await readerClient.listTools()).tools.some(tool=>tool.name==='cuigengji_chapter_get'));
    assert.equal((await query('cuigengji_novel_list',{query:'雾港'})).items[0].id,novelId);
    assert.equal((await query('cuigengji_chapter_get',{novelId,chapterId:chapter.id})).content,edited);
    assert.ok((await query('cuigengji_graph_list',{novelId,query:'林岚'})).items.length);
    assert.equal((await query('cuigengji_planning_get',{novelId,nodeId:scene.id})).node.id,scene.id);
    const externalBatch=(await query('cuigengji_context_readMany',{novelId,items:materials})).items;
    assert.deepEqual(externalBatch.map(item=>[item.ok,item.kind,item.id]),materials.map(item=>[true,item.kind,item.id]));
    assert.equal(externalBatch[0].content,edited);
    assert.deepEqual(externalBatch.filter(item=>item.kind==='setting').map(item=>item.revision),savedEdits.items.map(item=>item.revision));
    assert.equal((await readerClient.callTool({name:'cuigengji_graph_updateMany',arguments:batchEdits})).structuredContent.error.code,'READ_ONLY');
    const allGuidance=await query('cuigengji_guidance_read',{novelId,section:'all'});
    assert.equal(allGuidance.preset.enabled,false);
    const externalSection=await query('cuigengji_creativeMemory_read',{novelId,section:0});
    assert.equal(externalSection.title,nextTitle);
    assert.equal(externalSection.content,'## '+nextTitle+'\n\n'+editedBody);
    for(const received of [
      await query('cuigengji_creativeMemory_read',{novelId,view:'effective'}),
      (await query('cuigengji_guidance_read',{novelId,section:'creativeMemory'})).effectiveMemory,
      (await query('cuigengji_novel_handoff',{novelId})).effectiveMemory,
      allGuidance.effectiveMemory,
    ]){
      assert.equal(received.text,nextText);
      assert.equal(received.effectiveHash,effective.effectiveHash);
      assert.equal(received.included[0].id,savedItem.id);
    }
    report.checks.push('external MCP memory, guidance and handoff agree after rename and override the enabled legacy preset');
    assert.equal((await readerClient.callTool({name:'cuigengji_creativeMemory_update',arguments:{novelId,content:''}})).structuredContent.error.code,'READ_ONLY');
    const denied=await readerClient.callTool({name:'cuigengji_chapter_delete',arguments:{novelId,chapterId:chapter.id,confirm:true}});
    assert.equal(denied.structuredContent.error.code,'READ_ONLY');
    const records=await rpc('external.records',{id:readerProfile.id});assert.ok(records.items.some(row=>row.action==='chapter.get'&&row.ok));
    const writable=(await probeTool('cuigengji_connections','external.update',{id:readerProfile.id,expectedRevision:readerProfile.revision,novelIds:[novelId],permissions:{settings:'write'}})).result;
    const card=savedEdits.items[0];
    const fromClient=await query('cuigengji_graph_update',{novelId,nodeId:card.id,expectedRevision:card.revision,storyTime:'潮落以后',requestId:'desktop-external-write'});
    assert.equal(fromClient.revision,card.revision+1);assert.equal((await rpc('graph.get',{novelId,nodeId:card.id})).storyTime,'潮落以后');
    const narrowed=await rpc('external.update',{id:readerProfile.id,expectedRevision:writable.revision,permissions:{settings:'read'}});
    assert.equal((await readerClient.callTool({name:'cuigengji_graph_update',arguments:{novelId,nodeId:card.id,expectedRevision:fromClient.revision,summary:'收回权限后',requestId:'desktop-blocked-write'}})).structuredContent.error.code,'READ_ONLY');
    await rpc('external.revoke',{id:readerProfile.id,expectedRevision:narrowed.revision});
    assert.equal((await readerClient.callTool({name:'cuigengji_novel_list',arguments:{}})).structuredContent.error.code,'CONNECTION_UNAVAILABLE');
    report.checks.push('external stdio MCP from installed runtime using desktop executable, real saved prose/settings/planning/presets, readonly rejection, audit and revocation');
  }finally{await readerClient.close();}
  const writerProfile=await rpc('external.create',{name:'直接写手验收',novelIds:[novelId],permissions:{manuscript:'write'}});
  const writerClient=new Client({name:'installed-direct-writer',version:'1'},{capabilities:{}});
  const submitted=edited+'\n\n雾散了一点，灯还亮着。';
  try{
    await writerClient.connect(new StdioClientTransport({...writerProfile.clientConfig.mcpServers[writerProfile.serverName],stderr:'pipe'}));
    const call=async(name,args={})=>{
      const result=await writerClient.callTool({name,arguments:args});
      assert.ok(!result.isError,result.content[0]?.text);return JSON.parse(result.content[0]?.text);
    };
    const beforeChapter=await call('cuigengji_chapter_get',{novelId,chapterId:chapter.id});
    assert.equal(beforeChapter.content,edited);
    const updatedChapter=await call('cuigengji_chapter_update',{novelId,chapterId:chapter.id,expectedRevision:beforeChapter.revision,append:'\n\n雾散了一点，灯还亮着。',requestId:'direct-writer-append'});
    assert.equal(updatedChapter.revision,beforeChapter.revision+1);
    assert.equal((await rpc('chapter.get',{novelId,chapterId:chapter.id})).content,submitted);
    await workbench.getByRole('button',{name:'设置',exact:true}).click();await selectSettingsCategory(page,'AI与写作');
    await expect(page.getByRole('button',{name:'任务与交稿',exact:true})).toHaveCount(0);
    await page.getByRole('button',{name:'关闭设置',exact:true}).click();
    await rpc('external.revoke',{id:writerProfile.id,expectedRevision:writerProfile.revision});
    assert.equal((await writerClient.callTool({name:'cuigengji_chapter_get',arguments:{novelId,chapterId:chapter.id}})).structuredContent.error.code,'CONNECTION_UNAVAILABLE');
    report.checks.push('scoped direct MCP writer updates chapter prose directly with version history and no staged submission UI');
  }finally{await writerClient.close();}
  const cfg=await rpc('usage.config');assert.ok(resolve(cfg.root).startsWith(resolve(home)));assert.equal(cfg.templates.length,34);
  const usage=await rpc('usage.report');assert.equal(usage.total.calls,0);
  assert.ok((await rpc('usage.presentation')).lines.length>0);
  await rpc('variables.configure',{novelId,baseRevision:0,enabled:true});
  const vars=await probeTool('cuigengji_variables','variables.read',{novelId});
  await probeTool('cuigengji_variables','variables.patch',{novelId,baseRevision:vars.result.revision,anchor:{kind:'chapter',chapterId:chapter.id,chapterRevision:(await rpc('chapter.get',{novelId,chapterId:chapter.id})).revision,position:'end'},operations:[{op:'set',path:'/等级',value:1}],reason:'临时兼容验收'});
  assert.equal((await probeTool('cuigengji_variables','variables.read',{novelId})).result.data.等级,1);
  const rules=await probeTool('cuigengji_guidance','variables',{novelId});assert.equal(rules.result.modules[0].id,'variables');
  report.checks.push('isolated usage service, built-in companion payload, variable tool writes and on-demand variable guidance');
  // Exercise both deletion buttons in installed UI after tools have advanced
  // the displayed revision. No model/provider request is involved.
  const disposable=await rpc('novel.create',{title:'删除流程验收'});
  await page.getByRole('button',{name:'作品首页',exact:true}).click();
  await workbench.getByRole('button',{name:'刷新当前页面',exact:true}).click();
  const card=workbench.getByRole('article',{name:'作品 删除流程验收',exact:true});await expect(card).toBeVisible();
  await probeTool('cuigengji_project','chapter.create',{novelId:disposable.id,title:'工具新建正文',content:'首页加载以后才写入的正文。',requestId:crypto.randomUUID()});
  await card.getByRole('button',{name:'将《删除流程验收》移入回收站',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'确定',exact:true}).click();
  await expect(card).toHaveCount(0);await expect(workbench.locator('.notice.error')).toHaveCount(0);
  await workbench.getByRole('button',{name:/^作品回收站/}).click();
  await workbench.getByRole('button',{name:'永久删除《删除流程验收》',exact:true}).click();
  const cleanupDialog=page.getByRole('dialog',{name:'永久删除回收站内容',exact:true});
  await expect(cleanupDialog.getByRole('button',{name:'永久删除 1 项',exact:true})).toBeEnabled();
  await probeTool('cuigengji_project','chapter.create',{novelId,title:'并行写作验收',content:'删除回收作品时，另一部作品的正常编辑不能使确认失效。',requestId:crypto.randomUUID()});
  await cleanupDialog.getByRole('button',{name:'永久删除 1 项',exact:true}).click();
  await expect(cleanupDialog.getByRole('status')).toContainText('已删除 1');await cleanupDialog.getByRole('button',{name:'完成',exact:true}).click();
  assert.equal((await rpc('novel.list',{includeArchived:true})).some(book=>book.id===disposable.id),false);
  assert.equal((await probeTool('cuigengji_maintenance','verify')).result.verified,true);
  report.checks.push('installed home recycle after tool edits, permanent deletion during unrelated writing, and verification after removal');
  assert.deepEqual(errors,[]);assert.deepEqual(failedRpc,[]);report.ok=true;
  if(argv.includes('--report')){const target=resolve(arg('--report'));await mkdir(dirname(target),{recursive:true});await page.screenshot({path:target.replace(/\.json$/,'.png')});await writeFile(target,JSON.stringify(report,null,2));}
  console.log(JSON.stringify(report));
}catch(error){
  if(argv.includes('--report')){
    const target=resolve(arg('--report'));await mkdir(dirname(target),{recursive:true});
    await writeFile(target,JSON.stringify({...report,error:error.message,...(argv.includes('--keep-on-failure')?{testRoot:root}:{})},null,2));
  }
  if(page&&argv.includes('--report')){
    const target=resolve(arg('--report'));await mkdir(dirname(target),{recursive:true});
    await page.screenshot({path:target.replace(/\.json$/,'.error.png')}).catch(()=>{});
    await writeFile(target.replace(/\.json$/,'.error.txt'),(await page.locator('body').innerText()).slice(0,12000)).catch(()=>{});
  }
  const safeLog=log.replace(/([?&]token=)[^\s]+/g,'$1[redacted]');
  throw new Error(`${error.message}\n${safeLog.slice(-5000)}`,{cause:error});
}finally{
  await browser?.close();
  if(child&&child.exitCode===null){const closed=new Promise(done=>child.once('exit',done));child.kill();await closed;}
  assert.ok(resolve(root).startsWith(resolve(tmpdir())));
  if(report.ok||!argv.includes('--keep-on-failure'))await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
