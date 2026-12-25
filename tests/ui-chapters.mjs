import {expect} from '@playwright/test';

export const options = {viewport: {width: 1560, height: 900}};

export default async function chapters({context, url, call}) {
  const page = await context.newPage();
  const novelId = (await call('novel.list'))[0].id, seed = (await call('chapter.list', {novelId}))[0];
  const volumes = [];
  for (const title of ['第一卷', '第二卷', '空卷']) volumes.push(await call('volume.create', {novelId, title}));
  const first = await call('chapter.update', {novelId, chapterId: seed.id, expectedRevision: seed.revision, title: '线索 · 开始', volumeId: volumes[0].id});
  const second = await call('chapter.create', {novelId, title: '正文 · 对话', content: '正在编辑的正文。', volumeId: volumes[0].id});
  const third = await call('chapter.create', {novelId, title: '线索 · 转折', content: '第三章正文。', volumeId: volumes[0].id});
  await page.goto(url);
  const row = id => page.locator(`.chapter-item[data-chapter-id="${id}"]`);
  const group = id => page.locator(`[data-chapter-volume="${id || ''}"]`);
  const manuscript = page.getByLabel('正文', {exact: true});
  const order = async volumeId => (await call('chapter.list', {novelId})).filter(chapter => (chapter.volumeId || null) === volumeId).map(chapter => chapter.id);
  const startDrag = async id => {
    await expect(page.locator('.directory-sort-note')).toHaveCount(0);
    await row(id).scrollIntoViewIfNeeded(); const box = await row(id).boundingBox();
    await page.mouse.move(box.x + 32, box.y + box.height / 2); await page.mouse.down();
    await page.mouse.move(box.x + 44, box.y + box.height / 2, {steps: 3});
  };
  const overRow = async (id, after = false) => {
    const box = await row(id).boundingBox();
    await page.mouse.move(box.x + 60, box.y + box.height * (after ? .8 : .2), {steps: 8});
  };
  await row(second.id).click(); await expect(manuscript).toHaveValue('正在编辑的正文。');

  const visibleOrder = volumeId => group(volumeId).locator('.chapter-item').evaluateAll(items => items.map(item => item.dataset.chapterId));
  await expect(page.locator('.directory-order-toggle')).toHaveText('倒序');
  // Reverse display changes pointer placement and Alt+arrows, never the API's
  // canonical meaning of beforeChapterId or the chapter open in the editor.
  await startDrag(first.id);await overRow(third.id);
  await expect(row(third.id)).toHaveClass(/chapter-drop-before/);
  await page.mouse.up();
  await expect.poll(() => order(volumes[0].id)).toEqual([second.id,third.id,first.id]);
  await expect.poll(() => visibleOrder(volumes[0].id)).toEqual([first.id,third.id,second.id]);
  await expect(page.locator('.directory-sort-note')).toHaveCount(0);
  await row(first.id).locator('.chapter-open').focus();await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => order(volumes[0].id)).toEqual([second.id,first.id,third.id]);
  await expect.poll(() => visibleOrder(volumes[0].id)).toEqual([third.id,first.id,second.id]);
  await expect(page.locator('.directory-sort-note')).toHaveCount(0);
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => order(volumes[0].id)).toEqual([second.id,third.id,first.id]);
  await expect(manuscript).toHaveValue('正在编辑的正文。');

  const story = '林照走进雨幕。煤油灯晃了一下。\n\n雨声渐远，雨声又起。';
  await manuscript.fill(story);
  await manuscript.press('Control+s');
  const saved = () => call('chapter.get', {novelId, chapterId:second.id});
  await expect.poll(async () => (await saved()).content).toBe(story);
  await manuscript.press('Control+h');
  const search = page.getByRole('dialog', {name:'正文查找与替换'});
  await search.getByRole('textbox', {name:'正文查找内容'}).fill('雨声');
  await search.getByRole('textbox', {name:'正文替换为'}).fill('风声');
  await expect(search.locator('.manuscript-search-summary')).toContainText('2 处');
  await search.getByRole('button', {name:'全部替换…'}).click();
  await expect(page.getByLabel('正文替换预览')).toBeVisible();
  await search.getByRole('button', {name:'确认替换 2 处'}).click();
  const revised = story.replaceAll('雨声', '风声');
  await expect(manuscript).toHaveValue(revised);
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await manuscript.press('Control+s');
  await expect.poll(async () => (await saved()).content).toBe(revised);
  expect((await call('chapter.get', {novelId, chapterId:third.id})).content).toBe('第三章正文。');

  const revision = (await saved()).revision;
  // Install a quote collector on the page to verify DSH QuoteNode payloads end-to-end.
  await page.evaluate(() => {
    window.__quotes = [];
    window.__onInsertQuote = payload => {
      window.__quotes.push(payload);
      return 'inserted';
    };
  });
  const button = name => page.getByRole('button', {name, exact: true});
  const editor = page.getByRole('textbox', {name: '正文', exact: true});
  const select = async text => editor.evaluate((el, value) => {
    el.focus({preventScroll: true});
    const start = el.value.indexOf(value);
    if (start === -1) throw Error('Missing selection');
    el.setSelectionRange(start, start + value.length);
    el.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
  }, text);

  // Old heavy annotation toggle and right-side margin are gone.
  await expect(page.locator('.notes-toggle')).toHaveCount(0);
  await expect(page.getByRole('complementary', {name: '正文批注'})).toHaveCount(0);

  // Works even with unsaved local edits!
  await editor.fill(revised + '\n他把信折了两下，放回桌上。');
  await select('煤油灯晃了一下');
  await expect(button('引用到对话')).toBeVisible();
  await expect(button('带意见塞入')).toBeVisible();
  await button('带意见塞入').click();
  const commentDialog = page.getByRole('dialog', {name: '带意见塞入对话'});
  await expect(commentDialog).toBeVisible();
  await expect(page.locator('.passage-marks i')).not.toHaveCount(0);
  const commentInput = commentDialog.getByRole('textbox', {name: '修改意见'});
  await commentInput.fill('补一下灯光的颜色，改克制一点');
  await commentInput.press('Enter');
  await expect(commentDialog).toBeHidden();
  await expect(page.locator('.quote-savebar-notice')).toHaveText('已带意见塞进对话');
  // Focus returns cleanly to manuscript for consecutive stacking.
  await expect(editor).toBeFocused();

  // Right-click on selected text opens pill with Copy action; direct quote focuses composer.
  await editor.evaluate((el, value) => {
    el.focus({preventScroll: true});
    const start = el.value.indexOf(value);
    el.setSelectionRange(start, start + value.length);
    const rect = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: rect.left + 80, clientY: rect.top + 40}));
  }, '他把信折了两下');
  await expect(button('复制')).toBeVisible();
  await button('引用到对话').click();
  await expect(page.locator('.quote-savebar-notice')).toHaveText('已引用到对话');

  const pushed = await page.evaluate(() => window.__quotes);
  expect(pushed).toHaveLength(2);
  expect(pushed[0].focusComposer).toBe(false);
  expect(pushed[0].summary.label).toContain('正文 · 对话');
  expect(pushed[0].summary.label).toContain('第1行');
  expect(pushed[0].summary.detail).toContain('煤油灯晃了一下');
  expect(pushed[0].summary.body).toBe('补一下灯光的颜色，改克制一点');
  expect(pushed[0].text).toContain('[正文批注]');
  expect(pushed[0].text).toContain('原文：煤油灯晃了一下');
  expect(pushed[0].text).toContain('修改意见：补一下灯光的颜色，改克制一点');

  expect(pushed[1].focusComposer).toBe(true);
  expect(pushed[1].summary.label).toContain('第4行');
  expect(pushed[1].text).toContain('[正文引用]');
  expect(pushed[1].text).toContain('他把信折了两下');

  // Quoting never silently mutates saved chapter revision.
  expect((await saved()).revision).toBe(revision);
}
