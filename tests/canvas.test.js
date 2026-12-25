import test from 'node:test';
import assert from 'node:assert/strict';
import {wheelCamera} from '../src/modules/author-ui/workbench/shared/graph-wheel.ts';
import {toWorld, toScreen, zoomAt, fitCamera, contains, intersects} from '../src/modules/author-ui/workbench/shared/graph-geometry.ts';
import {canvasLinkRoutes} from '../src/modules/workspace/cards/canvas/link-style.ts';
import {objectBox, foldProjection, frameMembers} from '../src/modules/workspace/cards/canvas/model.ts';
import {routeEdges, routeJunctions, segmentClear} from '../src/modules/workspace/cards/canvas/routing.ts';
import {mkdtemp, rm} from 'node:fs/promises';
import {join, resolve, sep} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../src/composition/store.ts';
import {findVacantPosition} from '../src/modules/workspace/cards/canvas/placement.ts';
import {folderObjects, resizeFolder, folderSize} from '../src/modules/workspace/cards/canvas/folders.ts';
import {randomUUID} from 'node:crypto';
import {canJoin, hasLink} from '../src/modules/author-ui/workbench/shared/graph-wiring.ts';
import {arrangeCanvas} from '../src/modules/workspace/cards/canvas/layout.ts';

// canvas input
{
  const camera={x:240,y:-80,zoom:.75},anchor={x:350,y:260},view={width:800,height:600};

  const input=overrides=>({deltaX:0,deltaY:0,deltaMode:0,ctrlKey:false,metaKey:false,shiftKey:false,...overrides});

  const move=(event,action='pan',current=camera)=>wheelCamera(current,input(event),anchor,view,action);

  test('two-finger scrolling pans in both axes with fractional precision at any zoom',()=>{
    for(const zoom of [.35,.75,1.8]){
      assert.deepEqual(move({deltaX:12.25,deltaY:-8.5},'pan',{...camera,zoom}),{x:227.75,y:-71.5,zoom});
      assert.deepEqual(move({deltaX:-6.5},'pan',{...camera,zoom}),{...camera,zoom,x:246.5});
    }
    let current=camera;
    for(let i=0;i<240;i++)current=move({deltaX:.125,deltaY:.25},'pan',current);
    assert.deepEqual(current,{x:210,y:-140,zoom:.75});
  });

  test('pinch and modified scroll zoom around the pointer in both scroll preferences',()=>{
    for(const action of ['pan','zoom'])for(const modifier of ['ctrlKey','metaKey']){
      const zoomed=move({deltaX:3,deltaY:-2,[modifier]:true},action);
      assert.ok(zoomed.zoom>camera.zoom);
      const before=toWorld(anchor,camera),after=toWorld(anchor,zoomed);
      assert.ok(Math.abs(before.x-after.x)<1e-8&&Math.abs(before.y-after.y)<1e-8);
      const reversed=move({deltaY:2,[modifier]:true},action,zoomed);
      assert.ok(Math.abs(reversed.zoom-camera.zoom)<1e-8);
    }
    assert.ok(move({deltaY:-10000,ctrlKey:true}).zoom<camera.zoom*1.3);
    let current=camera;
    for(let i=0;i<100;i++)current=move({deltaY:-10,ctrlKey:true},'pan',current);
    assert.equal(current.zoom,2);
    for(let i=0;i<100;i++)current=move({deltaY:10,ctrlKey:true},'pan',current);
    assert.equal(current.zoom,.2);
  });

  test('empty and non-finite input never corrupts the camera',()=>{
    for(const event of [{},{deltaY:NaN},{deltaX:Infinity},{deltaY:-Infinity}])assert.equal(move(event),null);
  });
}

// canvas link style
{
  test('changing link style preserves every relationship and layout; organized remains the default',()=>{
    const boxes=[['s',0,220],['a',400,0],['b',400,440],['end',800,220]].map(([id,x,y])=>objectBox({id,position:{x,y}}));
    const edges=[{id:'sa',from:'s',to:'a'},{id:'sb',from:'s',to:'b'},{id:'ae',from:'a',to:'end'},{id:'be',from:'b',to:'end'}];
    const original=structuredClone({boxes,edges});
    for(const mode of ['flow','relation']){
      const organized=canvasLinkRoutes(boxes,edges,mode),classic=canvasLinkRoutes(boxes,edges,mode,'classic');
      assert.deepEqual(organized,routeEdges(boxes,edges,mode));
      assert.deepEqual(classic.map(r=>[r.id,r.from,r.to]).sort(),edges.map(e=>[e.id,e.from,e.to]).sort());
      assert.deepEqual(routeJunctions(classic),[]);
      assert.ok(classic.every(r=>r.path.includes(' C')&&!r.blocked));
      assert.deepEqual(canvasLinkRoutes([...boxes].reverse(),[...edges].reverse(),mode,'classic'),classic);
    }
    assert.deepEqual({boxes,edges},original);
  });
}

// default placement
{
  async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'cg-placement-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const store=new Store(root),agent={kind:'agent',sessionId:'test'};
    const novelId=(await store.dispatch('novel.create',{title:'雨城'},agent)).id;
    const run=(action,args={},actor=agent)=>store.dispatch(action,{novelId,...args},actor);
    return {store,root,novelId,run};
  }

  test('grid avoids folder, image and note bounds with a 24px margin',()=>{
    const boxes=[{x:40,y:60,width:248,height:280},{x:360,y:60,width:900,height:300}];
    const p=findVacantPosition(boxes);
    assert.deepEqual(p,findVacantPosition(boxes));
    assert.ok(p.y>=364);
  });

  test('planning reserves later explicit coordinates and places connected cards in the original transaction',async t=>{
    const {run}=await fixture(t);
    const tx=await run('planning.apply',{requestId:'plan',operations:[
      {op:'node.create',ref:'a',value:{title:'开门'}},
      {op:'node.create',ref:'b',value:{title:'离开'}},
      {op:'edge.create',value:{from:'a',to:'b',type:'next'}},
      {op:'node.create',ref:'c',value:{title:'夜雨',position:{x:40,y:60}}}
    ]});
    assert.equal(tx.sequence,1);
    const [a,b,c]=await Promise.all(['a','b','c'].map(async k=>(await run('planning.get',{nodeId:tx.mapping[k]})).node));
    assert.deepEqual(c.position,{x:40,y:60});
    assert.ok(a.position.x>=c.position.x+248+24||a.position.y>=c.position.y+168+24);
    assert.equal(b.position.x,a.position.x+320);
    assert.equal(b.position.y,a.position.y);
    assert.ok([a,b,c].every(n=>n.revision===1));
  });
}

// folder resize
{
  const group={id:'g',name:'第一幕',revision:1,summary:'',position:{x:50,y:10},width:700,height:500};

  const card={id:'c',groupId:'g',position:{x:100,y:100}};

  const box=(items,live={})=>objectBox(folderObjects([group],items,live)[0]);

  test('manual area, reset, live union, nested bounds and folded presentation',()=>{
    const empty={id:'g',x:50,y:10,width:700,height:500};
    assert.deepEqual(box([]),empty);
    assert.deepEqual(box([card]),empty);
    assert.deepEqual(box([card],{c:{x:400,y:300}}),empty);
    assert.deepEqual(box([card],{c:{x:-40,y:-50}}),{id:'g',x:-64,y:-114,width:814,height:624});
    assert.deepEqual(box([card],{g:{x:20,y:0,resetSize:true}}),{id:'g',x:76,y:36,width:296,height:256});
    const [parent,child]=folderObjects([group,{...group,id:'child',parentId:'g',position:{x:500,y:300}}],[]);
    assert.equal(parent.width,1174);assert.equal(parent.height,814);
    assert.deepEqual(objectBox({...child,folded:true}),{id:'child',x:500,y:300,width:248,height:112});
  });

  test('eight directions anchor opposite edge, clamp at content, minimum and maximum',()=>{
    const start={x:10,y:20,width:540,height:380};
    for(const dir of ['n','s','e','w','ne','nw','se','sw']){
      const delta=resizeFolder(start,dir,25,30);
      assert.equal(delta.x,dir.includes('w')?35:10);
      assert.equal(delta.y,dir.includes('n')?50:20);
      assert.equal(delta.x+delta.width,dir.includes('e')?575:550);
      assert.equal(delta.y+delta.height,dir.includes('s')?430:400);
      const sx=dir.includes('w')?1:-1,sy=dir.includes('n')?1:-1;
      const small=resizeFolder(start,dir,5000*sx,5000*sy);
      assert.ok(small.width>=280&&small.height>=176);
      assert.deepEqual(resizeFolder(start,dir,5000*sx,5000*sy,start),start);
      const large=resizeFolder(start,dir,-5000*sx,-5000*sy);
      assert.ok(large.width<=4000&&large.height<=4000);
    }
    for(const width of [0,279,4001,Infinity,NaN,'300'])assert.throws(()=>folderSize({width}),{code:'INVALID_INPUT'});
    assert.throws(()=>folderSize({height:175}),{code:'INVALID_INPUT'});
  });
}

// graph canvas
{
  test('relations reject both directions while planning preserves direction and cycle rules',()=>{
    const edges=[{from:'a',to:'b'},{from:'b',to:'c'}];
    assert.equal(canJoin(edges,'a','a',false,true),false);
    assert.equal(canJoin(edges,'a','b',false,true),false);
    assert.equal(canJoin(edges,'b','a',false,true),false);
    assert.equal(hasLink(edges,'b','a',true),true);
    assert.equal(canJoin(edges,'b','a'),true);
    assert.equal(canJoin(edges,'c','a',true),false);
    assert.equal(canJoin([{from:'a',to:'b',type:'requires'}],'b','a',true),true);
  });

  async function fixture(t){
   const root=await mkdtemp(join(tmpdir(),'cuigengji-canvas-'));
   t.after(()=>{if(!resolve(root).startsWith(resolve(tmpdir())+sep))throw new Error('Unexpected fixture path');return rm(root,{recursive:true,force:true});});
   const store=new Store(root),novel=await store.dispatch('novel.create',{title:'画布验收'}),actor={kind:'human',sessionId:randomUUID()};
   await store.dispatch('binding.set',{novelId:novel.id},actor);
   return {root,store,run:(action,args={})=>store.dispatch(action,args,actor)};
  }

  test('world coordinates remain stable around the pointer through pan and zoom',()=>{
   const camera={x:18000,y:-9000,zoom:1},anchor={x:670,y:345},world=toWorld(anchor,camera);
   for(const zoom of [.35,.8,1.8]){const next=zoomAt(camera,zoom,anchor);assert.deepEqual(toScreen(world,next),anchor);const restored=toWorld(toScreen({x:-80000,y:120000},next),next);assert.ok(Math.abs(restored.x+80000)<1e-8&&Math.abs(restored.y-120000)<1e-8);}
   const fitted=fitCamera([{x:-1000,y:-200,width:224,height:144},{x:-500,y:80,width:224,height:144}],1024,700);
   assert.ok(fitted&&fitted.zoom<=1&&fitted.zoom>=.2);assert.equal(fitCamera([],1024,700),null);
   assert.ok(contains({x:-100,y:-100,width:600,height:500},{x:0,y:0,width:224,height:144}));
   assert.ok(intersects({x:0,y:0,width:100,height:100},{x:80,y:80,width:224,height:144}));
  });

  test('setting layout is atomic, revision checked, idempotent and preserves full text',async t=>{
   const {run}=await fixture(t);
   const a=await run('graph.create',{type:'character_card',name:'林照',content:'人物全文'}),b=await run('graph.create',{type:'world_entry',name:'雨城',content:'世界全文'});
   const args={requestId:randomUUID(),positions:[{nodeId:a.id,expectedRevision:1,position:{x:-500,y:-240}},{nodeId:b.id,expectedRevision:1,position:{x:-100,y:120}}]};
   const moved=await run('graph.layout',args);assert.deepEqual(await run('graph.layout',args),moved);
   await assert.rejects(run('graph.layout',{positions:[{nodeId:a.id,expectedRevision:2,position:{x:20,y:20}},{nodeId:b.id,expectedRevision:1,position:{x:50,y:50}}]}),{code:'CONFLICT'});
   assert.deepEqual((await run('graph.get',{nodeId:a.id})).position,{x:-500,y:-240});assert.equal((await run('graph.get',{nodeId:a.id})).content,'人物全文');
   const backup=await run('novel.export'),target=new Store(join((await fixture(t)).root,'restored'));await target.dispatch('novel.import',{backup});
   assert.deepEqual((await target.dispatch('graph.get',{novelId:backup.novel.id,nodeId:a.id})).position,{x:-500,y:-240});
  });
}

// readable canvas
{
  test('layered layout handles parallel convergence and fixed-position routes avoid all card interiors',async()=>{
    const objects=Array.from({length:9},(_,i)=>({id:`n${i}`})),edges=[[0,3],[1,4],[2,5],[3,6],[4,6],[5,6],[6,7],[2,8],[8,7],[0,5]].map(([from,to],i)=>({id:`edge${i}`,from:`n${from}`,to:`n${to}`}));
    const positions=await arrangeCanvas(objects,edges),boxes=objects.map(n=>objectBox(n,positions));
    assert.equal(new Set([0,1,2].map(i=>positions[`n${i}`].y)).size,3);
    for(const [i,a] of boxes.entries())for(const b of boxes.slice(i+1))assert.ok(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y);
    for(const route of routeEdges(boxes,edges)){assert.equal(route.blocked,false);for(let i=1;i<route.points.length;i++)assert.ok(segmentClear(route.points[i-1],route.points[i],boxes),`route ${route.id} crosses a card`);}
    const dragged=boxes.map(b=>b.id==='n4'?{...b,x:b.x+120,y:b.y+240}:b);
    for(const route of routeEdges(dragged,edges))if(!route.blocked)for(let i=1;i<route.points.length;i++)assert.ok(segmentClear(route.points[i-1],route.points[i],dragged));
  });

  test('frame membership and folded external links are exact, with original IDs retained',()=>{
    const objects=[{id:'a',position:{x:20,y:100}},{id:'b',position:{x:400,y:100}},{id:'c',position:{x:800,y:100}},{id:'frame',kind:'frame',position:{x:0,y:0},width:700,height:300,members:['a','b']}];
    const edges=[{id:'ab',from:'a',to:'b'},{id:'ac',from:'a',to:'c'},{id:'bc',from:'b',to:'c'}],original=structuredClone({objects,edges});
    const folded=foldProjection(objects,edges,['frame']);assert.equal(folded.objects.length,2);assert.equal(folded.edges.length,1);assert.deepEqual(folded.edges[0].originalIds,['ac','bc']);assert.equal(folded.edges[0].count,2);
    assert.deepEqual(frameMembers(objects[3],objects,{a:{x:-1000,y:-1000}}),['a','b']);
    assert.equal(foldProjection(objects,edges,[]).edges.length,3);assert.deepEqual({objects,edges},original);
    const legacy={...objects[3]};delete legacy.members;assert.deepEqual(frameMembers(legacy,objects),['a','b']);
  });
}
