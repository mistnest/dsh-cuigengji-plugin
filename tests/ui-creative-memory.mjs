import {expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
export const options = {viewport: {width: 1500, height: 960}};

export default async function creativeMemory({call, url, context}) {
  const page = await context.newPage();
  const book=(await call('novel.list'))[0],novelId=book.id;
  const read=()=>call('creativeMemory.read',{novelId,view:'full'});
  await call('novel.update',{novelId,title:'雾港来信',expectedRevision:book.revision});
  page.setDefaultTimeout(9000);
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
  await page.goto(url);
  const open=async()=>{await button('记忆').click();await expect(page.locator('.memo-page')).toBeVisible();};
  await open();
  const rows=page.locator('.memo-section'),outline=page.locator('.memo-outline nav button'),menu=page.getByLabel('创作记忆更多操作');
  const save=button('保存',page.locator('.memo-bar')),status=page.locator('.memo-bar [role=status]');
  const finish=async()=>{await save.click();await expect(status).toContainText('已保存');};
  const title=n=>rows.nth(n).locator('.memo-title'),body=n=>rows.nth(n).locator('.memo-body');
  const format=async(n,name)=>{await rows.nth(n).hover();await rows.nth(n).locator('summary').click();await button(name,rows.nth(n)).click();};
  const toggle=async n=>{await rows.nth(n).hover();await rows.nth(n).locator('.memo-pause').click();};
  await expect(page.getByText('让 AI 记住你的写作习惯')).toBeVisible();
  await button('＋ 开始书写').click();
  await title(0).pressSequentially('# ');await title(0).fill('叙事与视角');
  await expect(rows.first()).toHaveAttribute('data-level','1');
  await title(0).press('Enter');await expect(body(0)).toBeFocused();
  await body(0).pressSequentially('## ');await title(1).fill('叙事视角');
  await title(1).press('Enter');
  await body(1).click();await body(1).fill('始终跟随林舟的视角。她听不见的对话、看不见的动作，留给读者从细节中推断。');
  await page.reload();await open();await expect(body(1)).toHaveText(/始终跟随/);
  expect((await read()).items).toHaveLength(0);
  await body(1).click();await body(1).press('Control+s');await expect(status).toContainText('已保存');
  const md='### 信息的边界\n\n不要让旁白提前解释信封上蓝色邮戳的来历。等林舟把两封信并排放在窗台上，再让她发现日期之间的矛盾。\n\n# 语言与节奏\n\n## 写景与留白\n\n用潮水、雾笛和沿街店铺的动静交代时间。句子长短交替，紧张时收短，安静时留一点余地。\n\n### 人物对白\n\n对白里保留犹豫和停顿。林舟习惯用反问避开往事，白露很少把一句话说满。\n\n## 旧稿的书信体\n\n每章以一封没有寄出的信开头，落款只写日期。';
  await button('＋ 小节').click();
  await title(2).evaluate((el,text)=>{
    const data=new DataTransfer();data.setData('text/plain',text);
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  },md);
  await expect(rows).toHaveCount(7);
  await format(2,'二级标题');await expect(rows.nth(2)).toHaveAttribute('data-level','2');
  await format(2,'三级标题');
  await toggle(6);await expect(rows.last()).toHaveAttribute('data-paused','true');
  await finish();
  const base=await read();
  expect(base.items.map(i=>i.level??2)).toEqual([1,2,3,1,2,3,2]);
  expect(base.content).toContain('# 叙事与视角\n\n## 叙事视角');
  expect(base.content).not.toContain('书信体');
  await expect(outline.nth(2)).toHaveText('信息的边界');
  await expect(page.locator('.memo-title')).toHaveCount(7);
  expect(await page.locator('.memo-title').evaluateAll(els=>els.every(e=>!e.value.includes('#')))).toBe(true);
  await outline.first().click();await expect(body(0)).toBeFocused();
  await page.locator('.memo-bar h2').click();await expect(status).toContainText('已生效',{timeout:6500});

  await body(1).click();await body(1).fill(base.items[1].content+' 不切换全知视角。');
  await title(1).focus();await expect(save).toBeEnabled();
  await expect(rows.nth(1).locator('.memo-tools')).toHaveCSS('opacity','1');

  await call('creativeMemory.update',{novelId,expectedRevision:base.revision,expectedHash:base.contentHash,requestId:crypto.randomUUID(),
    operations:[{op:'update',itemId:base.items[4].id,content:base.items[4].content+' 避免替读者总结感受。'}]});
  await finish();await expect(body(4)).toHaveText(/避免替读者/);
  expect((await read()).items.map(i=>i.id)).toEqual(base.items.map(i=>i.id));
  await menu.click();await button('查看 AI 收到的内容').click();
  const dialog=page.getByRole('dialog');
  await expect(dialog.locator('pre')).toHaveText((await read()).effective.text);
  await expect(dialog).not.toContainText('旧稿的书信体');await expect(dialog.locator('progress')).toBeVisible();
  await button('关闭查看 AI 收到的内容').click();
  await expect(status).toContainText('已生效',{timeout:6500});
  await menu.click();await expect(button('查看 AI 收到的内容')).toBeVisible();

  const down=page.waitForEvent('download');
  await button('导出 Markdown（.md）').click();
  const exported=await readFile(await (await down).path(),'utf8');
  expect(exported).toBe((await read()).content);
  await page.getByLabel('导入创作记忆').setInputFiles({name:'memory.md',mimeType:'text/markdown',buffer:Buffer.from(exported)});
  await expect(dialog).toContainText('共 6 节');await button('确认导入').click();
  await expect(rows).toHaveCount(13);await expect(rows.nth(9)).toHaveAttribute('data-level','3');
  expect((await read()).items).toHaveLength(7);
  await page.reload();await open();await expect(rows).toHaveCount(13);
  await menu.click();await button('放弃修改').click();
  await page.getByRole('dialog').getByRole('button',{name:/确认|确定/}).click();
  await expect(rows).toHaveCount(7);
  await toggle(6);await expect(rows.last()).toHaveAttribute('data-paused','false');await toggle(6);
  await button('＋ 添加小节').click();await title(7).pressSequentially('### ');
  await expect(rows.last()).toHaveAttribute('data-level','3');
  await title(7).press('Backspace');await expect(rows).toHaveCount(7);
  await button('＋ 添加小节').click();await format(7,'转为纯段落');
  await body(7).click();await body(7).fill('不要让旁白提前解释信封上蓝色邮戳的来历。');
  await expect(outline.last()).toHaveText('不要让旁白提前解释信封上蓝色');
  await outline.last().dragTo(outline.nth(6));await expect(body(6)).toHaveText(/蓝色邮戳/);
  await finish();
  await expect(page.locator('.book-switcher-menu')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'AI 查阅记录',exact:true})).toHaveCount(0);
  await page.getByLabel('导入创作记忆').setInputFiles({name:'旧版.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({
    enabled:false,prompts:[{identifier:'voice',name:'旧要求',enabled:true,content:'不得自动启用'}]}))});
  await expect(dialog).toContainText('原已停用');await button('确认导入').click();
  await expect(rows).toHaveCount(9);await finish();expect((await read()).effective.text).not.toContain('不得自动启用');
  await page.getByPlaceholder('搜索记忆').fill('旧要求');await expect(outline).toHaveCount(1);
  await page.getByPlaceholder('搜索记忆').fill('');

  const workspace=await call('transfer.export',{selection:{kind:'workspace'}});
  await page.getByLabel('导入创作记忆').setInputFiles({name:workspace.filename,mimeType:'application/json',buffer:Buffer.from(workspace.content)});
  await expect(dialog).toContainText('共 9 节');
  await expect(dialog.getByText('原已停用')).toHaveCount(2);
  await button('取消',dialog).click();
  await button('收起记忆目录').click();await expect(outline).toHaveCount(0);
  await button('展开记忆目录').click();await expect(outline).toHaveCount(9);
  await rows.last().hover();await button('删除',rows.last()).click();
  await dialog.getByRole('button',{name:/确认|确定/}).click();
  await expect(rows).toHaveCount(8);expect((await read()).items).toHaveLength(9);
  await finish();expect((await read()).items).toHaveLength(8);
  const previous=await read();
  await body(1).click();await body(1).fill('本地的视角。');
  await body(1).dispatchEvent('compositionstart');await body(1).press('Control+s');
  await expect(status).toHaveText('未保存');await body(1).dispatchEvent('compositionend');
  await call('creativeMemory.update',{novelId,expectedRevision:previous.revision,expectedHash:previous.contentHash,requestId:crypto.randomUUID(),
    operations:[{op:'update',itemId:previous.items[1].id,content:'远端的视角。'}]});
  await save.click();await expect(page.locator('.memo-conflict')).toContainText('远端的视角。');
  await button('保留草稿继续编辑').click();await finish();
  expect((await read()).items[1].content).toBe('本地的视角。');
  await body(1).click();await body(1).fill('雾'.repeat(4100));await expect(save).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('4,000');
  await toggle(1);await finish();expect((await read()).items[1].content).toHaveLength(4100);

  // Raise Creative Memory token limit in Settings -> AI与写作 and verify live unlock + unlimited mode.
  await button('设置').click();
  await page.getByRole('button',{name:'AI与写作'}).click();
  const limitSelect=page.getByRole('combobox',{name:'创作记忆 Token 上限'});
  await expect(limitSelect).toHaveValue('4000');
  await limitSelect.selectOption('8000');
  await expect(limitSelect).toHaveValue('8000');
  await page.getByRole('button',{name:'关闭'}).click();
  await toggle(1);await expect(save).toBeEnabled();await finish();
  expect((await read()).effective.tokenLimit).toBe(8000);
  await page.getByLabel('创作记忆更多操作').click();await button('查看 AI 收到的内容').click();
  await expect(dialog).toContainText('/ 8,000 Tokens');
  await page.getByRole('button',{name:'关闭'}).click();

  await button('设置').click();
  await page.getByRole('button',{name:'AI与写作'}).click();
  await limitSelect.selectOption('custom');
  await page.getByRole('spinbutton',{name:'自定义创作记忆 Token 上限'}).fill('10000');
  await page.getByRole('button',{name:'应用',exact:true}).click();
  await expect(page.getByRole('spinbutton',{name:'自定义创作记忆 Token 上限'})).toHaveValue('10000');
  await limitSelect.selectOption('0');
  await expect(limitSelect).toHaveValue('0');
  await page.getByRole('button',{name:'关闭'}).click();
  await page.getByLabel('创作记忆更多操作').click();await button('查看 AI 收到的内容').click();
  await expect(dialog).toContainText('（不限制）');
  await page.getByRole('button',{name:'关闭'}).click();

  await button('设置').click();
  await page.getByRole('button',{name:'AI与写作'}).click();
  await page.getByRole('button',{name:'重置创作记忆 Token 上限'}).click();
  await expect(limitSelect).toHaveValue('4000');
  await page.getByRole('button',{name:'关闭'}).click();

  // Load a saved Markdown document, including a deliberately noncanonical untouched section.
  const principles=[
    '1. **严守人物知情边界**：严格立足当前视点人物的所见所闻。林舟只能看见白露收起了信，不能知道她在信封背面写了什么。',
    '2. **符合人际常识与动机**：每一次隐瞒和让步都要有缘由。人物可以说谎，但要让读者从细节里发现破绽，比如她回答之前看了一眼墙上的挂钟。',
    '3. **干脆利落的动作戏**：先交代位置与距离，再写动作和后果。用短句收紧节奏，把犹豫留在伸手之前。','',
    '- 切换视角时，先用一个具体的动作交代新的观察者。',
    '- 线索第一次出现时只写形状与颜色，第二次再揭示意义。','',
    '> 不必替读者做判断。让那枚被雨水洇开的蓝色邮戳，自己说出时间的矛盾。'
  ].join('\n');
  const source=[
    '# 雾港来信 · 创作约定',
    '故事从一封迟到七年的信开始。写一座被雾笼罩的港城，也写两个终于肯说出真话的人。',
    '## 一、叙述人称','全书使用**第三人称有限视角**，跟随林舟进入旧书铺。每一场戏只保留一个观察者。',
    '## 二、语言与节奏','用具体的名词和动词落笔。少写~~她很紧张~~，多写*她把信沿着旧折痕又折了一次*。',
    '## 三、时间与线索','以  `收信日`  为时间原点。潮汐、渡船时刻和信封上的邮戳需要前后吻合。',
    '## 四、叙事视角（POV）与戏剧逻辑底线',principles
  ].join('\n\n');
  await page.getByLabel('导入创作记忆').setInputFiles({name:'雾港来信.md',mimeType:'text/markdown',buffer:Buffer.from(source)});
  await page.getByRole('combobox',{name:'导入方式'}).selectOption('replace');
  await button('确认导入').click();await finish();
  await page.reload();await open();await expect(rows).toHaveCount(5);
  const rich=body(4),bold=rich.locator('ol li strong').first(),editor=page.locator('.memo-body.ProseMirror');
  const clean=async()=>{
    await expect(page.locator('.memo-page')).not.toContainText(/[*~#\x60]|(?:^|\n)(?:- |>\s)/);
    await expect(rich.locator('ol>li')).toHaveCount(3);
    await expect(rich.locator('ul>li')).toHaveCount(2);
    await expect(rich.locator('blockquote')).toHaveCount(1);
    await expect(body(2).locator('s')).toHaveText('她很紧张');
    await expect(body(2).locator('em')).toHaveCount(1);
    await expect(body(3).locator('code')).toHaveText('收信日');
    await expect(rich.locator('blockquote')).toBeInViewport({ratio:1});
  };
  await expect(editor).toHaveCount(0);await expect(bold).toHaveText('严守人物知情边界');
  await clean();
}
