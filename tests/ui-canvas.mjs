import {expect} from '@playwright/test';

export const options = {viewport: {width: 1700, height: 1050}};

export default async function canvas({context, url, call}) {
  const page = await context.newPage();
  const novelId=(await call('novel.list'))[0].id;
  const book=(action,args={})=>call(action,{novelId,...args});
  const plan=await book('planning.apply',{requestId:crypto.randomUUID(),operations:[
    {op:'group.create',ref:'g',value:{name:'第一幕 · 雾港来信',summary:'退潮时，失踪多年的旧事再度浮现'}},
    {op:'node.create',ref:'a',value:{title:'没有邮戳的信',summary:'清晨开门时，林舟在书铺门下发现一封被海水洇湿的信。',groupId:'g',position:{x:90,y:140}}},
    {op:'node.create',ref:'b',value:{title:'末班渡轮',summary:'档案里少了七年前的末班船，乘客名单却还在。',status:'written',groupId:'g',position:{x:432,y:140}}},
    {op:'edge.create',value:{from:'a',to:'b',type:'next'}}
  ]});
  const group=await book('graph.group.create',{name:'码头旧识'});
  const person=await book('graph.create',{name:'林舟',type:'character_card',groupId:group.id,position:{x:90,y:140}});
  await book('graph.create',{name:'白露',type:'character_card',groupId:group.id,position:{x:432,y:140}});
  const btn=(name,scope=page)=>scope.getByRole('button',{name,exact:true});

  await page.goto(url);
  const exercise=async memory=>{
    const id=memory?group.id:plan.mapping.g;
    const folder=page.locator('[data-folder-id="'+id+'"]');
    const read=async()=> (await book(memory?'graph.groups':'planning.groups')).find(g=>g.id===id);
    const handle=dir=>folder.locator('[data-folder-resize="'+dir+'"]');
    const resize=async(dir,x,y)=>{
      await expect(handle(dir)).toBeVisible();
      const rev=(await read()).revision;
      const box=await handle(dir).boundingBox();
      const a=box.x+box.width/2,b=box.y+box.height/2;
      await page.mouse.move(a,b);await page.mouse.down();await page.mouse.move(a+x,b+y,{steps:10});
      await expect(folder).toHaveAttribute('data-resizing','true');
      await page.mouse.up();
      await expect.poll(async()=>(await read()).revision).toBe(rev+1);
      await expect(handle(dir)).toBeVisible();
    };
    await btn(memory?'设定':'规划').click();
    await expect(folder.locator('[data-folder-resize]')).toHaveCount(8);
    await btn('适应视图').click();
    await resize('se',275,135);
    const expanded=await read();
    expect(expanded.width).toBeGreaterThan(830);
    await page.keyboard.press('Control+z');
    await expect.poll(async()=>(await read()).width).toBeNull();
    await expect(handle('se')).toBeVisible();
    await page.keyboard.press('Control+y');
    await expect.poll(async()=>(await read()).width).toBe(expanded.width);
    await expect(handle('se')).toBeVisible();
    await resize('w',-25,0);
    await resize('n',0,-26);
    const saved=await read();
    expect(saved.width).toBeGreaterThan(expanded.width);expect(saved.height).toBeGreaterThan(expanded.height);
    await page.reload();await expect(handle('se')).toBeVisible();await btn('适应视图').click();
    const zoom=parseInt(await btn('恢复百分之百缩放').textContent())/100;
    const box=await folder.boundingBox();
    expect(Math.abs(box.width/zoom-saved.width)).toBeLessThan(7);
    await handle('se').hover();
    for(const [dir,cursor] of Object.entries({n:'ns',s:'ns',w:'ew',e:'ew',nw:'nwse',se:'nwse',ne:'nesw',sw:'nesw'})){
      await expect(handle(dir)).toHaveCSS('cursor',cursor+'-resize');
      expect(await handle(dir).evaluate(el=>getComputedStyle(el,'::after').content)).toBe('none');
    }
    const card=page.locator('.planning-card[data-node-id="'+(memory?person.id:plan.mapping.a)+'"]');
    const rect=await card.boundingBox();
    await page.mouse.move(rect.x+75,rect.y+60);await page.mouse.down();
    await page.mouse.move(rect.x+118,rect.y+105,{steps:8});await page.mouse.up();
    await expect(btn('撤销布局')).toBeEnabled();await expect(handle('se')).toBeVisible();
    const next=await folder.boundingBox();
    for(const k of ['x','y','width','height'])expect(Math.abs(box[k]-next[k])).toBeLessThan(1);
    if(memory){
      await folder.locator('header').click({button:'right'});
      await page.getByRole('menuitem',{name:'自适应内容大小'}).click();
    }else await handle('se').dblclick();
    await expect.poll(async()=>(await read()).width).toBeNull();
    await expect(handle('se')).toBeVisible();
  };
  await exercise(false);await exercise(true);

  // Wire the two setting cards after resizing and resetting their folder.
  const writes = [];
  page.on('request',r=>{
    if(r.url().endsWith('/dispatch')&&r.method()==='POST'&&r.postDataJSON().action==='edge.create')writes.push(r.postDataJSON().args);
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const card=name=>page.locator('.planning-card').filter({has:button(name)});
  const port=(name,side)=>card(name).locator('[data-anchor="'+side+'"]');
  const center=async locator=>{const b=await locator.boundingBox();return [b.x+b.width/2,b.y+b.height/2]};
  const naming=page.getByRole('textbox',{name:'关系名',exact:true});
  const drag=async(from,side,to,valid=true,offset=0)=>{
    const start=await center(port(from,side)),end=await center(card(to));
    if(offset)end[0]+=(await card(to).boundingBox()).width/2+offset;
    await page.mouse.move(...start);await page.mouse.down();
    await page.mouse.move(...end,{steps:6});
    if(valid){
      await expect(card(to)).toHaveClass(/card-wire-target/);
      await expect(card(to).locator('.port-target')).toHaveCount(1);
    }
    await page.mouse.up();
  };
  await button('适应视图').click();
  await card('林舟').click();await page.mouse.move(3,3);
  await expect.poll(()=>card('林舟').locator('.graph-port').evaluateAll(els=>els.map(el=>getComputedStyle(el).opacity))).toEqual(['1','1','1','1']);
  await drag('林舟','right','白露');
  await expect(naming).toBeFocused();
  await naming.fill('同窗');
  await naming.press('Enter');
  await expect.poll(async () => (await book('edge.list')).map(e => e.name)).toEqual(['同窗']);
  await expect(page.locator('.edge-hit')).toHaveCount(1);
  const message=page.getByText('这两张卡片已相连，双击连线可编辑关系',{exact:true});
  await drag('林舟','right','白露',false);
  await expect(message).toBeVisible();
  await port('白露','left').click();await expect(message).toBeHidden();
  await card('林舟').locator('.planning-title').click();
  await expect(message).toBeVisible();await expect(naming).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(await book('edge.list')).toHaveLength(1);
}
