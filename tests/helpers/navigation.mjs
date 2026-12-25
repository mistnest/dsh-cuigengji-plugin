export async function selectSettingsCategory(page,title) {
  const dialog=page.getByRole('dialog',{name:'设置',exact:true});
  const select=dialog.getByRole('combobox',{name:'设置分类',exact:true});
  if(await select.isVisible())await select.selectOption({label:title});
  else await dialog.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:title,exact:false}).click();
}

export async function showOrganization(page) {
  await page.waitForFunction(()=>{const root=document.querySelector('.organized-workspace');return root&&root.dataset.narrow===String(root.clientWidth<560);});
  if (!await page.locator('.workspace-sidebar').isVisible()) await page.getByRole('button', {name:'显示组织侧栏',exact:true}).click();
}
