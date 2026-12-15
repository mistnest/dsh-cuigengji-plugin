// Click-through regression suite for the 2026-12 frontend button/copy audit fixes.
import {spawn} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {chromium, expect} from '@playwright/test';
import {selectSettingsCategory, showOrganization} from './helpers/navigation.mjs';

const root = resolve(import.meta.dirname, '..');
const shots = join(root, 'test-results', 'audit-fixes');
await mkdir(shots, {recursive: true});

const host = spawn(process.execPath, ['scripts/preview-workbench.mjs'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser, page;
const checks = [];

try {
  const {url} = await new Promise((done, reject) => {
    let stdout = '', stderr = '';
    const timer = setTimeout(() => reject(new Error(stderr || 'Preview timeout')), 25000);
    host.stderr.on('data', chunk => {stderr += chunk;});
    host.once('exit', code => {clearTimeout(timer); reject(new Error(`Preview exited ${code}: ${stderr}`));});
    host.stdout.on('data', chunk => {
      stdout += chunk;
      const line = stdout.split('\n').find(row => row.startsWith('{'));
      if (line) {clearTimeout(timer); done(JSON.parse(line));}
    });
  });

  const call = async (action, args = {}) => {
    const response = await fetch(new URL('/dispatch', url), {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({action, args}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `${action} failed`);
    return result;
  };

  const novelId = (await call('novel.list'))[0].id;
  const second = await call('novel.create', {title: '青崖纪事 · 第二书'});
  await call('chapter.create', {novelId: second.id, title: '第一章 山路', content: '青崖清晨有雾。'});
  const chapter = (await call('chapter.list', {novelId}))[0];

  // Seed planning folder/node + setting referencing chapter 1 + stale setting.
  const planTx = await call('planning.apply', {
    novelId,
    requestId: crypto.randomUUID(),
    operations: [
      {op: 'group.create', ref: 'folder', value: {name: '雨夜卷'}},
      {op: 'node.create', ref: 'scene', value: {title: '旧街会面', summary: '雨夜初遇', content: '第一段情节正文。\n\n第二段情节正文。', groupId: 'folder', position: {x: 160, y: 160}}},
    ],
  });
  const citedSetting = await call('graph.create', {
    novelId,
    type: 'character_card',
    name: '林岚',
    summary: '守夜人',
    content: '第一行正文内容：她在雨夜里守着旧灯塔。\n\n第二行正文内容：用来检查悬停提示不遮挡正文首行。',
    factType: 'fact',
    sources: [{chapterId: chapter.id, revision: chapter.revision}],
  });
  // Create another chapter, cite it, then modify it to produce a genuinely stale card.
  const staleChapter = await call('chapter.create', {novelId, title: '第二章 潮声', content: '旧版潮声正文。'});
  const staleSetting = await call('graph.create', {
    novelId,
    type: 'world_entry',
    name: '旧潮汐律',
    summary: '待核对规则',
    content: '潮水每逢初一退至石阶下。',
    factType: 'fact',
    sources: [{chapterId: staleChapter.id, revision: staleChapter.revision}],
  });
  await call('chapter.update', {
    novelId,
    chapterId: staleChapter.id,
    expectedRevision: staleChapter.revision,
    content: '修订后的潮声正文。',
  });
  expect((await call('graph.get', {novelId, nodeId: staleSetting.id})).status).toBe('stale');

  browser = await chromium.launch({headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined});
  page = await browser.newPage({viewport: {width: 1400, height: 960}, reducedMotion: 'reduce'});
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(url);

  // 1. P0-1..P0-4 + P1-22..P1-24: UsageSettings (comma/decimal fields, codex probe hidden, disabled refresh, scoped reset)
  await page.getByRole('button', {name: '设置', exact: true}).click();
  await selectSettingsCategory(page, '桌宠与记录');
  const settingsDialog = page.getByRole('dialog', {name: '设置', exact: true});
  await settingsDialog.getByRole('button', {name: /用量、费用与气泡/}).click();
  const usage = page.getByRole('dialog', {name: '桌宠用量与气泡', exact: true});
  await usage.getByLabel('每日模型预算（0 不提醒）', {exact: true}).fill('25');

  await usage.getByRole('button', {name: '数据来源', exact: true}).click();
  await usage.getByLabel('来源模板', {exact: true}).selectOption('codex');
  await usage.getByRole('button', {name: '添加来源', exact: true}).click();
  const codexCard = usage.locator('.companion-section').last();
  await expect(codexCard.getByRole('button', {name: '测试连通性', exact: true})).toHaveCount(0);
  await codexCard.getByLabel('启用此来源', {exact: true}).uncheck();
  await expect(codexCard.getByRole('button', {name: '扫描本地会话', exact: true})).toBeDisabled();

  await usage.getByLabel('来源模板', {exact: true}).selectOption('openai');
  await usage.getByRole('button', {name: '添加来源', exact: true}).click();
  const openaiCard = usage.locator('.companion-section').last();
  const modelField = openaiCard.getByLabel('匹配模型（逗号分隔，留空匹配厂商）', {exact: true});
  await modelField.click();
  await modelField.pressSequentially('gpt-4o, gpt-4.1-mini');
  await expect(modelField).toHaveValue('gpt-4o, gpt-4.1-mini');

  await usage.getByRole('button', {name: '气泡内容', exact: true}).click();
  await usage.getByRole('button', {name: '添加气泡', exact: true}).click();
  const bubbleCard = usage.locator('.companion-section').last();
  await bubbleCard.getByLabel('气泡名称', {exact: true}).fill('第二条自定义气泡');
  await bubbleCard.getByLabel('内容类型', {exact: true}).selectOption('randomText');
  await bubbleCard.getByLabel('随机文字（每行一句）', {exact: true}).fill('句一\n句二');
  const weightField = bubbleCard.getByLabel('随机内容权重（按顺序，逗号分隔）', {exact: true});
  await weightField.click();
  await weightField.pressSequentially('1.5, 2.5');
  await expect(weightField).toHaveValue('1.5, 2.5');

  await usage.getByRole('button', {name: '保存配置', exact: true}).click();
  await expect(usage.getByRole('button', {name: '保存配置', exact: true})).toBeDisabled();
  const savedCfg = await call('usage.config');
  const savedOpenai = savedCfg.sources.find(s => s.template === 'openai');
  expect(savedOpenai.models).toEqual(['gpt-4o', 'gpt-4.1-mini']);
  const savedBubble = savedCfg.settings.bubbles.find(b => b.name === '第二条自定义气泡');
  expect(savedBubble.lines[0][0].choiceWeights).toEqual([1.5, 2.5]);
  // P0-4: adding 2nd bubble enables custom presentation even when index=0 is default.
  const pres0 = await call('usage.presentation', {index: 0});
  const pres1 = await call('usage.presentation', {index: 1});
  expect(pres0.customContent).toBe(true);
  expect(pres1.customContent).toBe(true);
  expect(pres1.bubbleName).toBe('第二条自定义气泡');

  await usage.screenshot({path: join(shots, '01-usage-settings.png')});
  await usage.getByRole('button', {name: '恢复默认外观与提醒', exact: true}).click();
  await expect(usage.getByRole('status')).toContainText('已恢复默认外观与提醒');
  await usage.getByRole('button', {name: '保存配置', exact: true}).click();
  await expect(usage.getByRole('button', {name: '保存配置', exact: true})).toBeDisabled();
  const afterReset = await call('usage.config');
  expect(afterReset.settings.dailyBudget).toBe('25');
  expect(afterReset.settings.bubbles.some(b => b.name === '第二条自定义气泡')).toBe(true);
  await usage.getByRole('button', {name: '关闭桌宠用量与气泡', exact: true}).click();
  checks.push('UsageSettings: comma/decimal inputs, codex probe hidden, disabled refresh, custom 2nd bubble, scoped appearance reset');

  // 2. P0-5 + P2-10/P2-11: LibraryDirectory manual browse notice & Settings search keywords
  await selectSettingsCategory(page, '数据与存储');
  const libRegion = page.getByRole('region', {name: '作品库目录管理', exact: true});
  await libRegion.getByRole('button', {name: /^打开已有作品库/}).click();
  await libRegion.getByRole('button', {name: '浏览…', exact: true}).click();
  await expect(libRegion.getByRole('status')).toContainText('系统目录选择框');
  await expect(libRegion.getByLabel('目标作品库目录', {exact: true})).toBeFocused();
  await libRegion.getByRole('button', {name: '取消', exact: true}).click();

  const settingsSearch = settingsDialog.getByLabel('搜索设置', {exact: true});
  await settingsSearch.fill('触控板');
  await expect(settingsDialog).toContainText('画布滚轮动作');
  await settingsSearch.fill('段落');
  await expect(settingsDialog).toContainText('正文排版');
  await settingsSearch.fill('动效');
  await expect(settingsDialog).toContainText('动效');
  await settingsSearch.fill('');
  await settingsDialog.getByRole('button', {name: '关闭设置', exact: true}).click();
  checks.push('LibraryDirectory manual pick notice + focus; Settings search keywords & synced wheel title');

  // 3. P0-6 + P1-15 + P2-6: Multi-book copy import distinct titles + import copy + unsupported file extension
  await page.getByRole('button', {name: '设置', exact: true}).click();
  await selectSettingsCategory(page, '数据与存储');
  await settingsDialog.getByRole('button', {name: '数据管理', exact: false}).click();
  await page.getByRole('group', {name: '导入导出切换'}).getByRole('button', {name: '导出', exact: true}).click();
  await page.getByRole('group', {name: '内容类型'}).getByRole('button', {name: '作品', exact: true}).click();
  await page.getByRole('checkbox', {name: /青崖纪事/}).check();
  await expect(page.getByRole('button', {name: '下载文件', exact: true})).toBeEnabled();
  const dlEvent = page.waitForEvent('download');
  await page.getByRole('button', {name: '下载文件', exact: true}).click();
  const exportedPath = await (await dlEvent).path();
  const exportedBytes = await readFile(exportedPath);

  await page.getByRole('group', {name: '导入导出切换'}).getByRole('button', {name: '导入', exact: true}).click();
  await page.getByLabel('导入文件', {exact: true}).setInputFiles({
    name: 'bad.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\n'),
  });
  await expect(page.getByRole('alert')).toContainText('不支持的文件格式');

  await page.getByLabel('导入文件', {exact: true}).setInputFiles({
    name: 'two-books.json',
    mimeType: 'application/json',
    buffer: exportedBytes,
  });
  await page.getByLabel('导入方式', {exact: true}).selectOption('copy');
  await expect(page.getByRole('button', {name: '确认导入', exact: true})).toBeEnabled();
  await page.getByRole('button', {name: '确认导入', exact: true}).click();
  await expect(page.getByRole('heading', {name: '导入完成', exact: true})).toBeVisible();
  const titlesAfterImport = (await call('novel.list')).map(b => b.title);
  expect(titlesAfterImport.filter(t => t.includes('催更姬 · 试用作品')).length).toBeGreaterThanOrEqual(2);
  expect(titlesAfterImport.filter(t => t.includes('青崖纪事 · 第二书')).length).toBeGreaterThanOrEqual(2);
  await page.getByRole('button', {name: '‹ 返回设置', exact: true}).click();
  await settingsDialog.getByRole('button', {name: '关闭设置', exact: true}).click();
  checks.push('TransferPage: rejects .pdf cleanly, shows import-mode copy, multi-book copy preserves distinct titles');

  // 4. P1-6: Chapter milestone does not stale citing settings + shows saved notice
  await page.getByRole('button', {name: '正文', exact: true}).click();
  await page.locator('.chapter-open').filter({hasText: chapter.title}).click();
  await page.getByLabel('章节设置', {exact: true}).click();
  await page.getByRole('button', {name: '留存当前为里程碑', exact: true}).click();
  await expect(page.getByRole('status').filter({hasText: /已留存里程碑/})).toBeVisible();
  expect((await call('graph.get', {novelId, nodeId: citedSetting.id})).status).toBe('active');
  checks.push('Chapters: milestone save shows feedback notice and does not mark citing settings stale');

  // 5. P0-7 + P0-8 + P2-5: Z-index layering (book switcher over planning history; tree menu over detail)
  await page.getByRole('button', {name: '规划', exact: true}).click();
  await showOrganization(page);
  await page.getByLabel('规划更多操作', {exact: true}).click();
  await page.getByRole('button', {name: /修改记录$/}).click();
  await expect(page.locator('.planning-history')).toBeVisible();
  await page.locator('.book-switcher-trigger').click();
  const switcherPanel = page.locator('.book-switcher-panel');
  await expect(switcherPanel).toBeVisible();
  await page.screenshot({path: join(shots, '02-header-over-history.png')});
  const switcherTopHit = await switcherPanel.evaluate(el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(24, r.height / 2));
    return Boolean(hit && el.contains(hit));
  });
  expect(switcherTopHit).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('.planning-history').getByRole('button', {name: '关闭记录', exact: true}).click();

  await page.locator(`.planning-card[data-node-id="${planTx.mapping.scene}"]`).dblclick();
  await expect(page.locator('.workspace-detail')).toBeVisible();
  const folderRow = page.locator(`.tree-folder[data-tree-id="${planTx.mapping.folder}"] > .tree-folder-row`);
  await folderRow.locator('summary').click();
  const treePanel = folderRow.locator('.menu-panel');
  await expect(treePanel).toBeVisible();
  await expect(treePanel.getByRole('button', {name: '解散文件夹', exact: true})).toBeVisible();
  await page.screenshot({path: join(shots, '03-tree-menu-over-detail.png')});
  const treeMenuTopHit = await treePanel.evaluate(el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(20, r.height / 2));
    return Boolean(hit && el.contains(hit));
  });
  expect(treeMenuTopHit).toBe(true);
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name: '‹ 返回规划', exact: true}).click();
  checks.push('Z-index layering: book switcher above planning history; tree menu above detail pane with 解散文件夹 copy');

  // 6. P1-8 + P1-9 + P1-19 + P1-20: Memory prose edit hint non-overlap, root export copy, stale factType + verify button
  await page.getByRole('button', {name: '设定', exact: true}).click();
  await showOrganization(page);
  await page.getByLabel('设定更多操作', {exact: true}).click();
  await expect(page.getByRole('button', {name: '导出全部设定', exact: true})).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', {name: '选中 林岚', exact: true}).dblclick();
  await expect(page.locator('.memory-detail')).toBeVisible();
  await page.locator('.detail-prose-editable').hover();
  await page.screenshot({path: join(shots, '04-detail-prose-hint.png')});
  const hintOverlap = await page.evaluate(() => {
    const hint = document.querySelector('.detail-prose-edit-hint')?.getBoundingClientRect();
    const para = document.querySelector('.detail-prose-editable .document-body p')?.getBoundingClientRect();
    if (!hint || !para) return null;
    const xOverlap = Math.min(hint.right, para.right) - Math.max(hint.left, para.left);
    const yOverlap = Math.min(hint.bottom, para.bottom) - Math.max(hint.top, para.top);
    return {xOverlap, yOverlap, hintBottom: hint.bottom, paraTop: para.top};
  });
  expect(hintOverlap).not.toBeNull();
  expect(hintOverlap.yOverlap).toBeLessThanOrEqual(2);
  await page.getByRole('button', {name: '‹ 返回设定', exact: true}).click();

  await page.getByRole('button', {name: '选中 旧潮汐律', exact: true}).dblclick();
  await expect(page.getByRole('button', {name: '已核对，更新依据并恢复有效', exact: true})).toBeVisible();
  await page.getByRole('button', {name: '编辑', exact: true}).click();
  await page.locator('.memory-detail summary', {hasText: '属性与分组'}).click();
  await page.getByLabel('设定性质', {exact: true}).selectOption('plan');
  await page.getByRole('button', {name: '保存设定', exact: true}).click();
  await expect(page.getByRole('button', {name: '编辑', exact: true})).toBeVisible();
  expect((await call('graph.get', {novelId, nodeId: staleSetting.id})).status).toBe('stale');
  await page.getByRole('button', {name: '已核对，更新依据并恢复有效', exact: true}).click();
  await expect.poll(async () => (await call('graph.get', {novelId, nodeId: staleSetting.id})).status).toBe('active');
  await page.getByRole('button', {name: '‹ 返回设定', exact: true}).click();
  checks.push('Memory detail: prose edit hint does not overlap text, root export copy updated, stale factType save & verify button work');

  // 7. P1-10..P1-13: CreativeMemory 1-click block switch, Preset takeover banner + return to tab, narrow alert visible
  await page.getByRole('button', {name: '记忆', exact: true}).click();
  await page.getByRole('button', {name: '全文编辑', exact: true}).click();
  await page.getByRole('textbox', {name: '创作记忆正文'}).fill('## 第一节 视角\n\n保持第三人称有限视角。\n\n## 第二节 节奏\n\n动作优先于解释。');
  await page.getByRole('button', {name: '保存记忆', exact: true}).click();
  await expect.poll(async () => (await call('creativeMemory.read', {novelId, full: true})).content || '').toContain('第一节 视角');
  await expect(page.getByRole('button', {name: '保存记忆', exact: true})).toBeDisabled();
  await page.getByRole('button', {name: '完成编辑', exact: true}).click();
  await page.getByRole('heading', {name: '第一节 视角', level: 2}).click();
  await expect(page.getByRole('textbox', {name: '创作记忆正文'})).toHaveValue(/第一节 视角/);
  // 1-click switch directly to second block.
  await page.getByRole('heading', {name: '第二节 节奏', level: 2}).click();
  await expect(page.getByRole('textbox', {name: '创作记忆正文'})).toHaveValue(/第二节 节奏/);
  await page.getByRole('button', {name: '完成', exact: true}).click();

  await page.getByLabel('创作记忆更多操作', {exact: true}).click();
  await page.getByRole('button', {name: '旧版预设', exact: true}).click();
  await expect(page.getByText(/本书已启用「创作记忆」，这里的旧版预设不再注入 AI 会话/)).toBeVisible();
  await page.getByRole('button', {name: '‹ 返回创作记忆', exact: true}).click();
  await expect(page.getByRole('navigation', {name: '小说功能'})).toBeVisible();
  await expect(page.getByRole('button', {name: '记忆', exact: true})).toHaveAttribute('aria-pressed', 'true');

  // Narrow creative memory error visibility.
  await page.setViewportSize({width: 400, height: 850});
  await page.getByLabel('导入创作记忆', {exact: true}).setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{bad'),
  });
  await expect(page.getByRole('alert')).toBeVisible();
  const barOverlap = await page.evaluate(() => {
    const toc = document.querySelector('.cm-toc-popover')?.getBoundingClientRect();
    const add = document.querySelector('.cm-add-btn')?.getBoundingClientRect();
    if (!toc || !add) return false;
    return Math.min(toc.right, add.right) - Math.max(toc.left, add.left) > 1 && Math.min(toc.bottom, add.bottom) - Math.max(toc.top, add.top) > 1;
  });
  expect(barOverlap).toBe(false);
  await page.screenshot({path: join(shots, '05-creative-memory-narrow.png')});
  checks.push('CreativeMemory & Preset: 1-click block switch, takeover banner + top-tab return, narrow alert visibility');

  // 8. Directory vertical scrollbar vs horizontal resize hitbox collision
  await page.setViewportSize({width: 1280, height: 760});
  for (let i = 1; i <= 22; i++) {
    await call('graph.create', {novelId, name: `滚动检验条目 ${String(i).padStart(2, '0')}`, type: 'world_entry', summary: `用于验证目录纵向滚动条不被横向拖柄遮挡 ${i}`});
  }
  await page.getByRole('button', {name: '设定', exact: true}).click();
  await showOrganization(page);
  await expect(page.locator('.workspace-sidebar-scroll [data-entry-id]').first()).toBeVisible();
  await expect.poll(() => page.locator('.workspace-sidebar-scroll').evaluate(el => el.scrollHeight > el.clientHeight + 80)).toBe(true);
  await page.screenshot({path: join(shots, '06-directory-scrollbar-grip.png')});

  const normalHitbox = await page.evaluate(() => {
    const scroll = document.querySelector('.workspace-sidebar-scroll');
    const grip = document.querySelector('.workspace-panel-grip.grip-directory');
    const s = scroll.getBoundingClientRect();
    const g = grip.getBoundingClientRect();
    const scrollEdgeHit = document.elementFromPoint(s.right - 4, s.top + 80);
    const gripCenterHit = document.elementFromPoint(g.left + g.width / 2, g.top + g.height / 2);
    return {
      overlapPx: s.right - g.left,
      scrollEdgeHitsGrip: Boolean(scrollEdgeHit?.closest('.workspace-panel-grip')),
      scrollEdgeInScroll: Boolean(scrollEdgeHit && scroll.contains(scrollEdgeHit)),
      gripCenterHitsGrip: Boolean(gripCenterHit?.closest('.workspace-panel-grip.grip-directory')),
      sidebarWidth: document.querySelector('.workspace-sidebar').getBoundingClientRect().width,
    };
  });
  expect(normalHitbox.overlapPx).toBeLessThanOrEqual(0.5);
  expect(normalHitbox.scrollEdgeHitsGrip).toBe(false);
  expect(normalHitbox.scrollEdgeInScroll).toBe(true);
  expect(normalHitbox.gripCenterHitsGrip).toBe(true);

  // Horizontal drag on outer grip resizes sidebar smoothly.
  const gripBox = await page.locator('.workspace-panel-grip.grip-directory').boundingBox();
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + 180);
  await page.mouse.down();
  await page.mouse.move(gripBox.x + gripBox.width / 2 + 90, gripBox.y + 180, {steps: 8});
  await page.mouse.up();
  await expect.poll(() => page.locator('.workspace-sidebar').evaluate(el => el.getBoundingClientRect().width))
    .toBeGreaterThan(normalHitbox.sidebarWidth + 70);

  // Dragging sidebar to right edge keeps grip reachable without overlapping scrollbar.
  const midGrip = await page.locator('.workspace-panel-grip.grip-directory').boundingBox();
  const layoutRight = await page.locator('.workspace-layout').evaluate(el => el.getBoundingClientRect().right);
  await page.mouse.move(midGrip.x + midGrip.width / 2, midGrip.y + 180);
  await page.mouse.down();
  await page.mouse.move(layoutRight + 12, midGrip.y + 180, {steps: 10});
  await page.mouse.up();
  await expect(page.locator('.workspace-sidebar')).toHaveAttribute('data-edge-right', 'true');
  const fullEdgeHitbox = await page.evaluate(() => {
    const scroll = document.querySelector('.workspace-sidebar-scroll');
    const grip = document.querySelector('.workspace-panel-grip.grip-directory');
    const s = scroll.getBoundingClientRect();
    const g = grip.getBoundingClientRect();
    const scrollEdgeHit = document.elementFromPoint(s.right - 4, s.top + 80);
    return {
      overlapPx: s.right - g.left,
      scrollEdgeHitsGrip: Boolean(scrollEdgeHit?.closest('.workspace-panel-grip')),
      gripRight: g.right,
      layoutRight: document.querySelector('.workspace-layout').getBoundingClientRect().right,
    };
  });
  expect(fullEdgeHitbox.overlapPx).toBeLessThanOrEqual(0.5);
  expect(fullEdgeHitbox.scrollEdgeHitsGrip).toBe(false);
  expect(fullEdgeHitbox.gripRight).toBeLessThanOrEqual(fullEdgeHitbox.layoutRight + 0.5);

  // Drag back left from full width, then verify vertical scroll still works cleanly.
  const edgeGrip = await page.locator('.workspace-panel-grip.grip-directory').boundingBox();
  await page.mouse.move(edgeGrip.x + edgeGrip.width / 2, edgeGrip.y + 180);
  await page.mouse.down();
  await page.mouse.move(edgeGrip.x - 400, edgeGrip.y + 180, {steps: 8});
  await page.mouse.up();
  await expect(page.locator('.workspace-sidebar')).not.toHaveAttribute('data-edge-right', 'true');
  const scrollBox = await page.locator('.workspace-sidebar-scroll').boundingBox();
  await page.mouse.move(scrollBox.x + scrollBox.width - 4, scrollBox.y + 80);
  await page.mouse.wheel(0, 260);
  await expect.poll(() => page.locator('.workspace-sidebar-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(50);
  checks.push('Directory scrollbar vs horizontal resize grip: zero overlap in normal & full-width modes, smooth resize & scroll');

  // 9. Import anti-cross-contamination: strict module shortcuts + text/preset routing into creativeMemory
  await page.getByLabel('设定更多操作', {exact: true}).click();
  await page.getByRole('button', {name: '导入设定', exact: true}).click();
  await expect(page.getByRole('heading', {name: '导入设定', exact: true})).toBeVisible();
  const chaptersBeforeGuard = (await call('chapter.list', {novelId})).length;
  await page.getByLabel('导入文件', {exact: true}).setInputFiles({name: '误选预设.txt', mimeType: 'text/plain', buffer: Buffer.from('## 文风\n\n不应导成正文。')});
  await expect(page.getByRole('alert')).toContainText('不是设定');
  await expect(page.getByRole('button', {name: '确认导入', exact: true})).toHaveCount(0);
  expect((await call('chapter.list', {novelId})).length).toBe(chaptersBeforeGuard);
  await page.getByRole('button', {name: '‹ 返回设定', exact: true}).click();

  await page.getByRole('button', {name: '规划', exact: true}).click();
  await page.getByLabel('规划更多操作', {exact: true}).click();
  await page.getByRole('button', {name: '导入规划', exact: true}).click();
  await expect(page.getByRole('heading', {name: '导入规划', exact: true})).toBeVisible();
  await page.getByLabel('导入文件', {exact: true}).setInputFiles({name: 'world.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({entries: [{comment: '城邦', content: '不应导入规划'}]}))});
  await expect(page.getByRole('alert')).toContainText('不是规划');
  await expect(page.getByRole('button', {name: '确认导入', exact: true})).toHaveCount(0);

  await page.getByRole('button', {name: '作品首页', exact: true}).click();
  await page.getByRole('button', {name: '导入作品', exact: true}).click();
  await page.getByLabel('导入文件', {exact: true}).setInputFiles({name: 'memory.md', mimeType: 'text/markdown', buffer: Buffer.from('## 叙事视角\n\n全书固定第三人称。')});
  await expect(page.getByRole('group', {name: '文本导入用途', exact: true})).toBeVisible();
  await expect(page.getByRole('button', {name: '作为创作记忆', exact: true})).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('新作品名称', {exact: true}).fill('记忆独立作品');
  await expect(page.getByRole('button', {name: '确认导入', exact: true})).toBeEnabled();
  await page.getByRole('button', {name: '确认导入', exact: true}).click();
  await expect(page.getByRole('heading', {name: '导入完成', exact: true})).toBeVisible();
  const memBook = (await call('novel.list')).find(b => b.title === '记忆独立作品');
  expect(memBook).toBeTruthy();
  expect((await call('chapter.list', {novelId: memBook.id})).length).toBe(0);
  expect((await call('creativeMemory.read', {novelId: memBook.id, full: true})).content).toContain('全书固定第三人称');

  // Neutral TXT defaults to chapters, can be switched with 1 click to creativeMemory.
  await page.getByRole('button', {name: '继续导入', exact: true}).click();
  await page.getByLabel('导入文件', {exact: true}).setInputFiles({name: '普通文件名.txt', mimeType: 'text/plain', buffer: Buffer.from('## 节奏要求\n\n动作优先。')});
  await expect(page.getByRole('button', {name: '作为正文章节', exact: true})).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', {name: '作为创作记忆', exact: true}).click();
  await expect(page.getByRole('button', {name: '作为创作记忆', exact: true})).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('新作品名称', {exact: true}).fill('手动切换为记忆');
  await expect(page.getByRole('button', {name: '确认导入', exact: true})).toBeEnabled();
  await page.getByRole('button', {name: '确认导入', exact: true}).click();
  await expect(page.getByRole('heading', {name: '导入完成', exact: true})).toBeVisible();
  const switchedBook = (await call('novel.list')).find(b => b.title === '手动切换为记忆');
  expect((await call('chapter.list', {novelId: switchedBook.id})).length).toBe(0);
  expect((await call('creativeMemory.read', {novelId: switchedBook.id, full: true})).content).toContain('动作优先');
  checks.push('Import isolation: strict memory/planning shortcuts reject wrong files; memory.md auto-routes & neutral TXT can switch to creativeMemory without creating chapters');

  expect(errors).toEqual([]);
  await writeFile(join(shots, 'report.json'), JSON.stringify({ok: true, checks}, null, 2));
  console.log(JSON.stringify({ok: true, checks}));
} catch (error) {
  if (page) await page.screenshot({path: join(shots, 'failure.png')}).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  host.kill();
}
