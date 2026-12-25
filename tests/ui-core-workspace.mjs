import {expect} from '@playwright/test';
import {submitInline} from './helpers/inline-create.mjs';
import {selectSettingsCategory} from './helpers/navigation.mjs';
export const options = {viewport: {width: 1440, height: 960}};

export default async function coreWorkspace({context, url, call, updates}) {
  const page = await context.newPage();
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
  const inline=page.locator('.directory-inline-input input');
  const proseInput=page.getByRole('textbox',{name:'正文',exact:true});
  const initial = await call('binding.get');
  // The home page only offers search once the six recent slots overflow.
  for (let i = 1; i <= 6; i++) await call('novel.create', {title:'其他故事 ' + i});
  await page.goto(url);
  await button('作品首页').click();
  const search = page.getByLabel('查找作品', {exact:true});
  await search.fill('不存在的标题');
  await expect(button('打开作品 催更姬 · 试用作品')).toHaveCount(0);
  await search.fill('试用');
  await expect(button('打开作品 催更姬 · 试用作品')).toBeVisible();
  await button('＋ 新建作品').click();
  await page.getByLabel('输入值', {exact:true}).fill('新故事');
  await button('确定').click();
  await expect(page.getByRole('heading', {name:'选择一章，继续写作'})).toBeVisible();
  const novelId = (await call('novel.list')).find(n => n.title === '新故事').id;
  expect(await call('binding.get')).toEqual(initial);

  await button('新建卷').click();await submitInline(page,'新卷名称','第二卷');
  const volumeMenu=name=>page.locator('.volume-group summary[aria-label="'+name+'设置"]');
  await volumeMenu('第二卷').click();
  await page.keyboard.press('Escape');await expect(page.locator('.volume-group .menu[open]')).toHaveCount(0);
  await volumeMenu('第二卷').click();await button('改名').click();
  expect(await inline.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd))).toBe('第二卷');
  await submitInline(page,'卷名称','第二卷 · 重返雾港');
  const renamed = volumeMenu('第二卷 · 重返雾港');
  await renamed.click();
  await button('新建章节', renamed.locator('..')).click();
  await inline.fill('第四章 重逢');
  await inline.dispatchEvent('keydown',{key:'Enter',isComposing:true});await expect(inline).toBeFocused();
  await inline.press('Enter');await expect(proseInput).toBeFocused();
  await page.keyboard.type('Hello');await expect(proseInput).toHaveValue('Hello');
  const [chapter] = await call('chapter.list', {novelId});
  expect(chapter.title).toBe('第四章 重逢');
  expect(chapter.volumeId).toBeTruthy();
  // Wait for the delayed save to reach disk before reloading the active work.
  const saved = async () => (await call('chapter.get', {novelId, chapterId:chapter.id})).content;
  await expect.poll(saved).toBe('Hello');
  await page.reload();
  await expect(proseInput).toHaveValue('Hello');
  await button('＋ 章节').click();
  await expect(inline).toBeFocused();
  await inline.press('Escape');
  await expect(inline).toHaveCount(0);
  expect(await call('chapter.list', {novelId})).toHaveLength(1);

  await button('设置').click();
  await selectSettingsCategory(page, '数据与存储');
  const mode = page.getByLabel('正文自动保存', {exact:true});
  const delay = page.getByLabel('停顿保存延迟', {exact:true});
  await expect(mode).toHaveValue('delay');
  await expect(delay).toHaveValue('1500');
  await mode.selectOption('manual');
  await expect(delay).toHaveCount(0);
  await selectSettingsCategory(page, '软件更新');
  const checks = () => updates.filter(action => action === 'updates.check').length;
  const before = checks();
  await button('检查更新').click();
  await expect.poll(checks).toBeGreaterThan(before);
  await expect(page.locator('.software-update')).toContainText('已是最新版本');
  expect(updates).not.toContain('updates.apply');
  await button('关闭设置').click();
  await button('作品首页').click();
  await search.fill('试用');
  await button('打开作品 催更姬 · 试用作品').click();
  await page.locator('.chapter-open').filter({hasText:'雨夜来信'}).click();
  await expect(proseInput).toHaveValue(/雨停以后/);
  expect(await call('binding.get')).toEqual(initial);
}
