import {expect} from '@playwright/test';

// Both checks enter through DSH's visible sidebar in a disposable profile.
export async function desktopLauncher(page) {
  const launcher=page.getByRole('button',{name:'打开催更姬',exact:true});
  await expect(launcher).toBeVisible({timeout:30000});
  await expect(launcher.locator('img.cg-launcher-icon')).toHaveJSProperty('naturalWidth',192);
  const next=page.getByRole('button',{name:/^(继续|Continue)$/});
  await next.waitFor({state:'visible',timeout:5000}).catch(()=>{});
  if(await next.isVisible().catch(()=>false)&&await next.isEnabled().catch(()=>false))await next.click({timeout:3000}).catch(()=>{});
  const onboarding=page.getByText(/^(开始使用|Get started)$/i);
  await onboarding.waitFor({state:'visible',timeout:2500}).catch(()=>{});
  if(await onboarding.isVisible().catch(()=>false))await page.getByRole('button',{name:/^(关闭|Close)$/}).last().click({timeout:3000}).catch(()=>{});
  const later=page.getByRole('button',{name:/^(稍后配置|Configure later|Set up later)$/i});
  if(await later.isVisible().catch(()=>false))await later.click({timeout:3000}).catch(()=>{});
  return launcher;
}

export async function openDesktopWorkbench(page,launcher,expectedVersion) {
  await launcher.click();
  const connect=page.getByRole('button',{name:'进入工作台',exact:true});
  const workbench=page.getByRole('region',{name:'催更姬小说工作台'});
  await expect(connect.or(workbench).first()).toBeVisible({timeout:30000});
  if(await connect.isVisible())await connect.click();
  await expect(workbench).toBeVisible({timeout:30000});
  await workbench.getByRole('button',{name:'关于催更姬',exact:true}).click();
  const about=page.getByRole('dialog',{name:'关于催更姬',exact:true});
  await expect(about.locator('.about-version')).toHaveText('v'+expectedVersion);
  await page.getByLabel('关闭关于催更姬',{exact:true}).click();
  await expect(about).toHaveCount(0);
  return workbench;
}
