import {expect} from '@playwright/test';

export async function submitInline(page,label,value){
  const input=page.locator('.directory-inline-input').getByRole('textbox',{name:label,exact:true});
  await expect(input).toBeFocused();
  await input.fill(value);
  await input.press('Enter');
  await expect(input).toHaveCount(0);
}
