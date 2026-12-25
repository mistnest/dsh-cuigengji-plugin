import {resizeFolder,type ResizeDirection} from '../../../workspace/cards/canvas/folders.ts';
import React,{useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {SessionScope,readLocal} from './state.ts';
import {MIN_ZOOM,CARD_WIDTH,CARD_HEIGHT,PORT_Y,contains,intersects,fitCamera,toWorld,toScreen,zoomAt,curve,vacantCardPoint} from './graph-geometry.ts';
import type {Camera,Rect} from './graph-geometry.ts';
import type {Point} from '../../../workspace/planning/types.ts';
import {canJoin,hasLink,wireTarget} from './graph-wiring.ts';
export {canJoin} from './graph-wiring.ts';
import {wheelCamera} from './graph-wheel.ts';
import {useWorkbenchPreferences} from './settings/preferences-state.tsx';
import {frameMembers,FOLDED_WIDTH,FOLDED_HEIGHT,portPoint,anchorVector,type AnchorSide,type LayoutPoint} from '../../../workspace/cards/canvas/model.ts';
export {CARD_WIDTH,CARD_HEIGHT,PORT_Y,curve};
type Side='in'|'out';
interface Link {id?:string;from:string;to:string;type?:string}
export interface GraphNode {manual?:Rect;limits?:Rect;folder?:boolean;stage?:boolean;groupId?:string|null;id:string;revision:number;position?:Point|null;width?:number;height?:number;kind?:string;moveContents?:boolean;members?:string[];folded?:boolean}
export interface GraphHit {kind:'blank'|'node'|'decoration'|'edge'|'port';id?:string;side?:Side;anchor?:AnchorSide}
export interface GraphContext {x:number;y:number;point:Point;hit:GraphHit;selected:string[]}
interface Options {
  nodes:GraphNode[];edges:Link[];fallback:Record<string,Point>;busy:boolean;scopeKey:string;
  visibleIds?:string[];acyclic?:boolean;focusId?:string|null;relation?:boolean;
  multiSelect?:boolean;selection?:string[];onSelectionChange?:(ids:string[])=>void;
  onHighlightChange?:(ids:string[])=>void;revealId?:string|null;onRevealed?:()=>void;
  onLayout:(points:Record<string,LayoutPoint>,revisions?:Record<string,number>,requestId?:string,groups?:Membership)=>Promise<boolean|undefined>;
  onArrange?:(ids:string[])=>Promise<Record<string,LayoutPoint>>;
  onConnect:(from:string,to:string)=>Promise<boolean|undefined>;
  onContext?:(context:GraphContext)=>void;
  onCreateConnected?:(id:string,side:Side,point:Point)=>void;
  onFrame?:(ids:string[])=>void;
}
interface Wire {id:string;side:Side;anchor:AnchorSide;point:Point;target:string|null;targetAnchor?:AnchorSide}
type Membership=Record<string,string|null>;
interface DropFrame extends Rect {id:string}
interface LayoutChange {oldGroups?:Membership;groups?:Membership;before:Record<string,LayoutPoint>;after:Record<string,LayoutPoint>;revisions:Record<string,number>;requestId?:string}
type Gesture=
 | {kind:'resize';pointer:number;start:Point;moved:boolean;id:string;dir:ResizeDirection;box:Rect;limits?:Rect;before:LayoutPoint;revision:number;persist:Options['onLayout']}
 | {kind:'card';primary:string;frames:DropFrame[];oldGroups:Membership;pointer:number;start:Point;moved:boolean;ids:string[];before:Record<string,Point>;revisions:Record<string,number>;persist:Options['onLayout']}
 | {kind:'wire';pointer:number;start:Point;moved:boolean}
 | {kind:'pan';pointer:number;start:Point;moved:boolean;before:Camera;button:number;hit:GraphHit}
 | {kind:'lasso';pointer:number;start:Point;moved:boolean;append:string[]};


export function GraphStatus({graph,busy}:{graph:ReturnType<typeof useGraph>;busy:boolean}){
  if(graph.failed)return <span className="graph-save-error" role="alert">{graph.error||'布局未保存'}<button disabled={busy||graph.saving} onClick={graph.retry}>重试</button><button disabled={busy||graph.saving} onClick={graph.discard}>还原布局</button></span>;
  if(graph.error)return <small role="alert">{graph.error}</small>;
  if(graph.arranging)return <small role="status">正在整理…</small>;
  if(graph.notice)return <small role="status">{graph.notice}</small>;
  if(graph.wire)return <small role="status">连接到另一张卡片，或拖到空白新建 · Esc 取消</small>;
  return null;
}
export function GraphControls({graph,busy}:{graph:ReturnType<typeof useGraph>;busy:boolean}){
  const {preferences:{canvasScrollAction}}=useWorkbenchPreferences();
  return <><div className="graph-view-controls"><button aria-label="适应视图" onClick={()=>graph.fit()}>适应</button><button aria-label="缩小画布" title="缩小画布" disabled={graph.zoom<=MIN_ZOOM} onClick={()=>graph.zoomTo(graph.zoom/1.2)}>−</button><button aria-label="恢复百分之百缩放" onClick={()=>graph.zoomTo(1)}>{Math.round(graph.zoom*100)}%</button><button aria-label="放大画布" title="放大画布" disabled={graph.zoom>=2} onClick={()=>graph.zoomTo(graph.zoom*1.2)}>＋</button><span className="graph-control-divider" aria-hidden="true"/><button aria-label="撤销布局" title="撤销布局 · Ctrl / ⌘+Z" disabled={busy||graph.saving||graph.failed||!graph.canUndo} onClick={()=>graph.undo()}>↶</button><button aria-label="重做布局" title="重做布局 · Ctrl+Y / ⌘+Shift+Z" disabled={busy||graph.saving||graph.failed||!graph.canRedo} onClick={()=>graph.redo()}>↷</button></div><details className="graph-help"><summary>操作</summary><div><p>{canvasScrollAction==='pan'?'双指滑动 / 滚轮平移':'滚轮缩放'} · 捏合 / Ctrl / ⌘＋滚动缩放</p><p>右键 / 中键拖动，或空格＋拖动平移</p><p>滚动方式可在设置 → 编辑与外观中调整</p><p>单击选中卡片 · 双击打开详情</p><p>拖动空白框选 · Shift 追加选择</p><p>拖动圆点连线 · 右键查看操作</p><p>自动排布：整理选区或当前显示内容</p><p>C 收纳为文件夹 · Esc 取消</p><p>Home 适应 · Ctrl / ⌘+Z 撤销，Ctrl+Y / ⌘+Shift+Z 重做</p></div></details><div className="graph-status"><GraphStatus graph={graph} busy={busy}/></div></>;
}
export function GraphArrangeButton({graph,busy}:{graph:ReturnType<typeof useGraph>;busy:boolean}) {
  return <button className="graph-auto-arrange" aria-label="自动排布" title={`${graph.selected.length?'整理所选区域':'整理当前显示的内容'}，可用 Ctrl+Z 撤销`} disabled={busy||graph.saving||graph.failed||!graph.canArrange} onClick={()=>void graph.organize()}>{graph.arranging?'排布中…':'自动排布'}</button>;
}

// The directory and inspector cover the canvas without resizing its DOM element.
function visibleCanvas(el:HTMLElement) {
  const style=getComputedStyle(el);
  const left=parseFloat(style.getPropertyValue('--workspace-directory'))||0;
  const right=el.clientWidth-(parseFloat(style.getPropertyValue('--workspace-inspector'))||0);
  return {left,right,width:Math.max(0,right-left),height:el.clientHeight};
}

function observeCanvasSpace(el:HTMLElement,refresh:()=>void) {
  const size=new ResizeObserver(refresh);
  size.observe(el);
  const workspace=el.closest('.organized-workspace');
  const panels=new MutationObserver(refresh);
  if(workspace)panels.observe(workspace,{attributes:true,attributeFilter:['style','data-canvas-space']});
  return ()=>{size.disconnect();panels.disconnect();};
}

/** One world coordinate system. Viewport changes are local preferences, never novel edits. */
export function useGraph(options:Options){
  const {preferences:{canvasScrollAction}}=useWorkbenchPreferences();
  const opts=useRef(options);opts.current=options;
  const scope=useContext(SessionScope),storageKey=`cuigengji:camera:${scope}:${options.scopeKey}`;
  const saved=useRef(readLocal<(Camera & {viewWidth?:number;viewHeight?:number;autoFit?:boolean})|null>(storageKey,null));
  const validSaved=saved.current&&[saved.current.x,saved.current.y,saved.current.zoom].every(Number.isFinite)&&saved.current.zoom>=MIN_ZOOM&&saved.current.zoom<=2;
  const [camera,setCamera]=useState<Camera>(validSaved&&saved.current?{x:saved.current.x,y:saved.current.y,zoom:saved.current.zoom}:{x:0,y:0,zoom:1});
  const autoFit=useRef(!validSaved || saved.current?.autoFit===true);
  const fitted=useRef(Boolean(validSaved)&&!autoFit.current);
  const size=useRef({width:saved.current?.viewWidth||0,height:saved.current?.viewHeight||0});
  const cameraRef=useRef(camera);cameraRef.current=camera;
  const scroll=useRef<HTMLDivElement>(null),surface=useRef<HTMLDivElement>(null);
  const [local,setLocalState]=useState<Record<string,LayoutPoint>>({}),localRef=useRef(local);localRef.current=local;
  const [selected,setSelectedState]=useState<string[]>([]),selection=useRef(selected);selection.current=selected;
  const [selectedEdge,setSelectedEdge]=useState<string|null>(null),[wire,setWire]=useState<Wire|null>(null),wireRef=useRef(wire);
  const [lasso,setLasso]=useState<Rect|null>(null),[dragging,setDragging]=useState(false),[saving,setSaving]=useState(false),[failed,setFailed]=useState(false),[error,setError]=useState('');
  const [awaiting,setAwaiting]=useState<Record<string,number>|null>(null),[awaitingLink,setAwaitingLink]=useState<Link|null>(null);
  const [arranging,setArranging]=useState(false);
  const gesture=useRef<Gesture|null>(null),locked=useRef(false),suppress=useRef(false),rightEnd=useRef(0),space=useRef(false);
  const failedChange=useRef<{change:LayoutChange;persist:Options['onLayout'];commit:()=>void}|null>(null);
  const undoStack=useRef<LayoutChange[]>([]),redoStack=useRef<LayoutChange[]>([]),[,historyTick]=useState(0);
  const points=Object.fromEntries(options.nodes.map(n=>[n.id,local[n.id]||n.position||options.fallback[n.id]||{x:40,y:60}]));
  // Saved folder coordinates describe their content union. Only pass live folder
  // overrides back into folderObjects so an expanded union never overwrites its anchor.
  const layoutPositions=Object.fromEntries(options.nodes.filter(n=>!n.folder||local[n.id]).map(n=>[n.id,points[n.id]]));
  const pointsRef=useRef(points);pointsRef.current=points;
  const setLocal=(next:Record<string,LayoutPoint>)=>{localRef.current=next;setLocalState(next);};
  const select=(ids:string[])=>{selection.current=ids;setSelectedState(ids);setSelectedEdge(null);if(opts.current.multiSelect)opts.current.onSelectionChange?.(ids.filter(id=>opts.current.visibleIds?.includes(id)??true));};
  const previousSelectionMode=useRef(options.multiSelect);
  useEffect(()=>{opts.current.onHighlightChange?.(selected);},[selected.join('|')]);
  useLayoutEffect(()=>{
    if(options.multiSelect&&options.selection){selection.current=options.selection;setSelectedState(options.selection);setSelectedEdge(null);}
    else if(previousSelectionMode.current){selection.current=[];setSelectedState([]);setSelectedEdge(null);}
    previousSelectionMode.current=options.multiSelect;
  },[options.multiSelect,options.selection?.join('|')]);
  const chooseEdge=(id:string|null)=>{selection.current=[];setSelectedState([]);setSelectedEdge(id);};
  const [notice,setNotice]=useState('');
  const noticeTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(()=>()=>clearTimeout(noticeTimer.current),[]);
  const rejectWire=(id:string)=>{
    const source=wireRef.current?.id;
    if(source&&opts.current.relation&&hasLink(opts.current.edges,source,id,true)){
      clearTimeout(noticeTimer.current);
      setNotice('这两张卡片已相连，双击连线可编辑关系');
      noticeTimer.current=setTimeout(()=>setNotice(''),2500);
    }
    updateWire(null);
  };
  const updateWire=(next:Wire|null)=>{if(next&&!wireRef.current)setNotice('');wireRef.current=next;setWire(next);};
  const rememberCamera=(next=cameraRef.current)=>{
    if(!fitted.current)return;
    try{localStorage.setItem(storageKey,JSON.stringify({...next,viewWidth:size.current.width,viewHeight:size.current.height,autoFit:autoFit.current}));}catch{}
  };
  const updateCamera=(next:Camera,persist=false,automatic=false)=>{autoFit.current=automatic;cameraRef.current=next;setCamera(next);if(persist)rememberCamera(next);};
  const relative=(x:number,y:number):Point=>{const r=scroll.current!.getBoundingClientRect();return{x:x-r.left,y:y-r.top};};
  const clientPoint=(x:number,y:number)=>toWorld(relative(x,y),cameraRef.current);
  const centerPoint=()=>{
    const view=scroll.current?visibleCanvas(scroll.current):{left:0,width:800,height:450};
    return toWorld({x:view.left+view.width/2,y:view.height/2},cameraRef.current);
  };
  const bounds=(id:string,node=opts.current.nodes.find(n=>n.id===id)!):Rect=>{return {...pointsRef.current[id],width:node.folded?FOLDED_WIDTH:localRef.current[id]?.width??node.width??CARD_WIDTH,height:node.folded?FOLDED_HEIGHT:localRef.current[id]?.height??node.height??CARD_HEIGHT};};
  const creationPoint=()=>vacantCardPoint(centerPoint(),opts.current.nodes.filter(n=>n.kind!=='frame'||n.folder&&!n.members?.length).map(n=>bounds(n.id,n)));
  const visible=()=>opts.current.visibleIds??opts.current.nodes.map(n=>n.id);
  const endpoint=(id:string,side:Side,anchor:AnchorSide=side==='out'?'right':'left'):Point=>portPoint({id,...bounds(id)},anchor,opts.current.relation?'relation':'flow');
  const valid=(id:string,side:Side)=>{const current=wireRef.current;if(!current||!opts.current.relation&&current.side===side)return false;const [from,to]=opts.current.relation||current.side==='out'?[current.id,id]:[id,current.id];return canJoin(opts.current.edges,from,to,opts.current.acyclic,opts.current.relation);};
  const targetSide=():Side=>opts.current.relation||wireRef.current?.side==='in'?'out':'in';
  const targetAt=(x:number,y:number)=>{
    const el=document.elementFromPoint(x,y),root=surface.current;
    if(!root||!wireRef.current)return null;
    const hit=el&&root.contains(el)?el:null;
    const port=hit?.closest<HTMLElement>('[data-graph-port]');
    const direct=port?{id:port.dataset.nodeId!,anchor:port.dataset.anchor as AnchorSide}:undefined;
    const front=hit?.closest<HTMLElement>('.planning-card[data-node-id]')?.dataset.nodeId;
    const side=targetSide(),nodes=new Map(opts.current.nodes.map(n=>[n.id,n]));
    const boxes=Array.from(root.querySelectorAll<HTMLElement>('.planning-card[data-node-id]'),card=>{
      const id=card.dataset.nodeId!;
      return {id,...bounds(id,nodes.get(id))};
    });
    return wireTarget(boxes,clientPoint(x,y),cameraRef.current.zoom,
      opts.current.relation?null:side==='in'?'left':'right',id=>valid(id,side),direct,front);
  };
  const hitAt=(target:EventTarget|null):GraphHit=>{
    const element=target instanceof Element?target:null,port=element?.closest<HTMLElement>('[data-graph-port]');
    if(port)return {kind:'port',id:port.dataset.nodeId,side:port.dataset.graphPort as Side,anchor:port.dataset.anchor as AnchorSide};
    const edge=element?.closest<HTMLElement>('[data-edge-id]');if(edge)return {kind:'edge',id:edge.dataset.edgeId};
    const decoration=element?.closest<HTMLElement>('[data-decoration-id]');if(decoration)return {kind:'decoration',id:decoration.dataset.decorationId};
    const node=element?.closest<HTMLElement>('[data-node-id]');return node?{kind:'node',id:node.dataset.nodeId}:{kind:'blank'};
  };
  const context=(x:number,y:number,hit:GraphHit)=>{if(opts.current.busy||locked.current)return;if((hit.kind==='node'||hit.kind==='decoration')&&!selection.current.includes(hit.id!))select([hit.id!]);if(hit.kind==='edge')chooseEdge(hit.id!);opts.current.onContext?.({x,y,point:clientPoint(x,y),hit,selected:selection.current});};
  const [drop,setDrop]=useState<{target?:string;leaving:string[]}|null>(null);
  // Use the frame geometry from pointer-down. A live frame expands with its members.
  function dropTarget(g:Extract<Gesture,{kind:'card'}>,points:Record<string,Point>){
    if(!Object.keys(g.oldGroups).length)return null;
    const size=bounds(g.primary), p=points[g.primary];
    const x=p.x+size.width/2, y=p.y+size.height/2;
    const target=g.frames.find(f=>x>=f.x&&x<=f.x+f.width&&y>=f.y&&y<=f.y+f.height)?.id;
    const leaving=Object.values(g.oldGroups).filter((id):id is string=>!!id&&id!==target);
    return {target,leaving};
  }
  const [resizing,setResizing]=useState<string|null>(null);
  const original=(n:GraphNode):LayoutPoint=>n.manual??{...pointsRef.current[n.id],resetSize:true};
  const resizeStart=(id:string,dir:ResizeDirection,e:React.PointerEvent)=>{
    if(e.button!==0)return;
    e.stopPropagation();
    const n=opts.current.nodes.find(n=>n.id===id);
    if(!n?.folder||n.stage||n.folded||opts.current.busy||locked.current||failed||gesture.current||wireRef.current)return;
    scroll.current?.focus({preventScroll:true});
    suppress.current=false;
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current={kind:'resize',pointer:e.pointerId,start:{x:e.clientX,y:e.clientY},moved:false,id,dir,
      box:bounds(id),limits:n.limits,before:original(n),revision:n.revision,persist:opts.current.onLayout};
  };
  const cancel=()=>{setDrop(null);const g=gesture.current;if(g?.kind==='resize'){setResizing(null);const next={...localRef.current};delete next[g.id];setLocal(next);}if(g?.kind==='card'&&g.moved){const next={...localRef.current};for(const id of g.ids)delete next[id];setLocal(next);suppress.current=true;}if(g?.kind==='pan')updateCamera(g.before);gesture.current=null;updateWire(null);setSelectedEdge(null);setDragging(false);setLasso(null);};
  const fit=(persist=true,respectSelection=true)=>{
    const el=scroll.current;
    if(!el||el.closest<HTMLElement>('.organized-workspace')?.dataset.canvasSpace==='none')return false;
    const view=visibleCanvas(el);
    const ids=visible().filter(id=>pointsRef.current[id]);
    const chosen=respectSelection?ids.filter(id=>selection.current.includes(id)):[];
    const next=fitCamera((chosen.length?chosen:ids).map(id=>bounds(id)),view.width,view.height);
    if(next){
      fitted.current=true;
      updateCamera({...next,x:next.x+view.left},persist,!chosen.length);
    }
    return Boolean(next);
  };
  const previousFocus=useRef<string|null>(null),fullView=useRef<Camera|null>(null);
  useLayoutEffect(()=>{
    const focus=options.focusId??null;
    if(focus===previousFocus.current)return;
    if(focus){if(!previousFocus.current)fullView.current={...cameraRef.current};fit(true,false);}
    else if(fullView.current){updateCamera(fullView.current,true);fullView.current=null;}
    previousFocus.current=focus;
  },[options.focusId]);
  const zoomTo=(next:number,anchor?:Point)=>{const el=scroll.current;if(!el||gesture.current)return;updateCamera(zoomAt(cameraRef.current,next,anchor||{x:el.clientWidth/2,y:el.clientHeight/2}),true);};
  const ensureVisible=(point:Point,width:number,height:number)=>{
    const el=scroll.current;if(!el)return false;
    const view=visibleCanvas(el);
    if(view.width<32||!view.height)return false;
    fitted.current=true;
    const margin=16,current=cameraRef.current;
    const c={...current,zoom:Math.max(MIN_ZOOM,Math.min(current.zoom,(view.width-margin*2)/width,(view.height-margin*2)/height))};
    const left=point.x*c.zoom+c.x,top=point.y*c.zoom+c.y;
    const right=left+width*c.zoom,bottom=top+height*c.zoom;
    const dx=left<view.left+margin?view.left+margin-left:right>view.right-margin?view.right-margin-right:0;
    const dy=top<margin?margin-top:bottom>el.clientHeight-margin?el.clientHeight-margin-bottom:0;
    if(dx||dy||c.zoom!==current.zoom)updateCamera({...c,x:c.x+dx,y:c.y+dy},true);
    return true;
  };
  // Editors live in screen coordinates; revealing one must never shrink its text.
  const ensurePanelVisible=(point:Point,width:number,height:number)=>{
    const el=scroll.current;if(!el)return;fitted.current=true;
    const view=visibleCanvas(el);
    if(!view.width)return;
    const margin=16,current=cameraRef.current,screen=toScreen(point,current);
    const x=Math.max(view.left+margin,Math.min(screen.x,view.right-margin-width));
    const y=Math.max(margin,Math.min(screen.y,el.clientHeight-margin-height));
    if(x!==screen.x||y!==screen.y)updateCamera({...current,x:current.x+x-screen.x,y:current.y+y-screen.y},true);
  };
  // Directory navigation can happen while a full-width detail hides the canvas.
  // Defer camera movement until it is visible, rather than fitting a 0px view.
  useLayoutEffect(()=>{
    const id=options.revealId,el=scroll.current;if(!id||!el)return;
    let done=false;
    const reveal=()=>{
      if(done||!el.clientWidth||!el.clientHeight||!pointsRef.current[id]||!visible().includes(id))return;
      const box=bounds(id);
      if(!ensureVisible(box,box.width,box.height))return;
      done=true;select([id]);opts.current.onRevealed?.();
    };
    const stop=observeCanvasSpace(el,reveal);
    reveal();
    return stop;
  },[options.revealId,options.visibleIds?.join('|'),options.nodes.map(n=>n.id).join('|')]);
  useLayoutEffect(()=>{
    const el=scroll.current;if(!el)return;
    return observeCanvasSpace(el,()=>{
      const width=el.clientWidth,height=el.clientHeight,previous=size.current;
      if(!width||!height)return;
      const resized=width!==previous.width||height!==previous.height;
      size.current={width,height};
      if(!fitted.current||(resized&&autoFit.current))fitted.current=fit(true,false);
      else if(resized&&previous.width&&previous.height){
        const c=cameraRef.current;
        updateCamera({...c,x:c.x+(width-previous.width)/2,y:c.y+(height-previous.height)/2},true);
      }
    });
  },[]);
  useEffect(()=>{if(!fitted.current&&options.nodes.length)fit(true,false);const ids=new Set(options.nodes.map(n=>n.id)),kept=selection.current.filter(id=>ids.has(id));if(kept.length!==selection.current.length)select(kept);if(wireRef.current&&!ids.has(wireRef.current.id))updateWire(null);},[options.nodes]);
  useEffect(()=>()=>rememberCamera(),[]);
  useEffect(()=>{if(awaiting&&Object.entries(awaiting).every(([id,revision])=>!options.nodes.some(n=>n.id===id)||options.nodes.some(n=>n.id===id&&n.revision>revision))){const next={...localRef.current};for(const id of Object.keys(awaiting))delete next[id];setLocal(next);setAwaiting(null);locked.current=false;}},[options.nodes,awaiting]);
  useLayoutEffect(()=>{
    if(awaitingLink&&hasLink(options.edges,awaitingLink.from,awaitingLink.to,options.relation)){
      setAwaitingLink(null);locked.current=false;
    }
  },[options.edges,options.relation,awaitingLink]);
  useEffect(()=>{
    if(!awaitingLink)return;
    // A filtered or superseded refresh may never include the acknowledged edge.
    const timer=setTimeout(()=>{setAwaitingLink(null);locked.current=false;},3000);
    return ()=>clearTimeout(timer);
  },[awaitingLink]);
  useEffect(()=>{if(selectedEdge&&!options.edges.some(e=>e.id===selectedEdge))setSelectedEdge(null);},[options.edges,selectedEdge]);
  const save=async(change:LayoutChange,persist=opts.current.onLayout,commit=()=>{undoStack.current.push({...change,revisions:Object.fromEntries(Object.entries(change.revisions).map(([id,r])=>[id,r+1]))});undoStack.current=undoStack.current.slice(-50);redoStack.current=[];historyTick(n=>n+1);})=>{
    if(locked.current||opts.current.busy)return false;
    change.requestId??=crypto.randomUUID();
    locked.current=true;setSaving(true);setFailed(false);setError('');let ok=false;
    try{ok=await persist(change.after,change.revisions,change.requestId,change.groups)===true;if(ok){setAwaiting(change.revisions);commit();failedChange.current=null;}else{failedChange.current={change,persist,commit};setFailed(true);}}catch{failedChange.current={change,persist,commit};setFailed(true);}finally{if(!ok)locked.current=false;setSaving(false);}return ok;
  };
  const history=async(redo=false)=>{if(gesture.current||locked.current||opts.current.busy||failed)return;const source=redo?redoStack.current:undoStack.current,target=redo?undoStack.current:redoStack.current,entry=source.at(-1);if(!entry)return;if(Object.entries(entry.revisions).some(([id,r])=>opts.current.nodes.find(n=>n.id===id)?.revision!==r)){setError('相关卡片已有新版本，无法覆盖后续修改。');return;}const after=redo?entry.after:entry.before,before=redo?entry.before:entry.after;setLocal({...localRef.current,...after});await save({before,after,revisions:entry.revisions,groups:redo?entry.groups:entry.oldGroups},opts.current.onLayout,()=>{source.pop();const revisions=Object.fromEntries(Object.entries(entry.revisions).map(([id,r])=>[id,r+1]));target.push({...entry,revisions});for(const [id,r] of Object.entries(revisions)){const next=[...source].reverse().find(item=>id in item.revisions),expected=next&&(redo?next.before[id]:next.after[id]);if(next&&expected&&after[id]&&expected.x===after[id].x&&expected.y===after[id].y)next.revisions[id]=r;}historyTick(n=>n+1);});};
  const connect=async(target:string)=>{const current=wireRef.current;if(!current||locked.current||opts.current.busy)return;const [from,to]=opts.current.relation||current.side==='out'?[current.id,target]:[target,current.id];updateWire(null);locked.current=true;setSaving(true);let ok=false;try{ok=await opts.current.onConnect(from,to)===true;if(ok)setAwaitingLink({from,to});}catch{/* Parent reports the failed RPC. */}finally{if(!ok)locked.current=false;setSaving(false);}};
  const cardProps=(id:string,open:()=>void):React.HTMLAttributes<HTMLElement>=>({
    className:wire?.target===id?'card-wire-target':'',
    onPointerDown:e=>{if(e.button!==0||opts.current.busy||locked.current||failed||space.current||(e.target as HTMLElement).closest('[data-graph-port],.decoration-resize,[data-no-drag]'))return;const node=opts.current.nodes.find(n=>n.id===id);if(!node)return;
      if(wireRef.current){
        e.preventDefault();e.stopPropagation();suppress.current=true;
        if((!node.kind||node.stage)&&!node.folder&&valid(id,targetSide()))void connect(id);
        else rejectWire(id);
        return;
      }
      suppress.current=false;let ids=selection.current.includes(id)?[...selection.current]:[id];for(const frame of opts.current.nodes.filter(n=>ids.includes(n.id)&&n.kind==='frame'&&(n.moveContents||n.folded))){ids=[...new Set([...ids,...frameMembers(frame,opts.current.nodes,pointsRef.current)])];}
      // A legacy stage is projected as a folder on screen only. Never persist its ID as a group.
      const draggable=ids.every(key=>{
        const node=opts.current.nodes.find(n=>n.id===key);
        return node&&!node.kind&&!opts.current.nodes.some(frame=>frame.stage&&frame.id===node.groupId);
      });
      const oldGroups=draggable?Object.fromEntries(ids.map(key=>[key,opts.current.nodes.find(n=>n.id===key)?.groupId??null])):{};
      const frames=opts.current.nodes.filter(n=>n.folder&&!n.stage&&!n.folded&&visible().includes(n.id))
        .map(n=>({id:n.id,...bounds(n.id)})).sort((a,b)=>a.width*a.height-b.width*b.height);
      gesture.current={kind:'card',primary:id,frames,oldGroups,pointer:e.pointerId,start:{x:e.clientX,y:e.clientY},moved:false,ids,before:Object.fromEntries(ids.map(key=>[key,{...(opts.current.nodes.find(n=>n.id===key)?.manual??pointsRef.current[key])}])),revisions:Object.fromEntries(ids.map(key=>[key,opts.current.nodes.find(n=>n.id===key)!.revision])),persist:opts.current.onLayout};},
    onClickCapture:e=>{if(suppress.current){e.preventDefault();e.stopPropagation();suppress.current=false;}},
    onClick:e=>{if((e.target as HTMLElement).closest('[data-graph-port],.decoration-resize,[data-no-drag]')||opts.current.busy||locked.current)return;const append=opts.current.multiSelect||e.shiftKey||e.ctrlKey||e.metaKey;if(!append&&e.detail===0){select([id]);open();return;}select(append?(selection.current.includes(id)?selection.current.filter(v=>v!==id):[...selection.current,id]):[id]);},
    onDoubleClick:e=>{if((e.target as HTMLElement).closest('[data-graph-port],.decoration-resize,[data-no-drag]')||opts.current.busy||locked.current||opts.current.multiSelect||e.shiftKey||e.ctrlKey||e.metaKey||wireRef.current)return;e.preventDefault();select([id]);open();},
  });
  const portProps=(id:string,side:Side,name:string,anchor:AnchorSide=side==='out'?'right':'left'):React.ButtonHTMLAttributes<HTMLButtonElement>&{'data-graph-port':Side;'data-node-id':string;'data-anchor':AnchorSide}=>({
    'data-graph-port':side,'data-node-id':id,'data-anchor':anchor,type:'button','aria-label':`${name}：${options.relation?({left:'左侧',right:'右侧',top:'上侧',bottom:'下侧'}[anchor]):side==='out'?'输出':'输入'}连接点`,disabled:options.busy||saving||awaiting!==null||awaitingLink!==null||failed,className:`graph-port ${options.relation?'anchor-'+anchor:'port-'+side} ${wire?(valid(id,side)?'port-valid':wire.id===id?'port-source':'port-unavailable'):''} ${wire?.target===id&&wire.targetAnchor===anchor&&valid(id,side)?'port-target':''}`,
    onPointerDown:e=>{if(e.button!==0)return;e.stopPropagation();e.preventDefault();scroll.current?.focus({preventScroll:true});suppress.current=false;if(wireRef.current){if(valid(id,side))void connect(id);else rejectWire(id);return;}setSelectedEdge(null);updateWire({id,side,anchor,point:endpoint(id,side,anchor),target:null});gesture.current={kind:'wire',pointer:e.pointerId,start:{x:e.clientX,y:e.clientY},moved:false};e.currentTarget.setPointerCapture(e.pointerId);},
    onClick:e=>{e.stopPropagation();if(e.detail!==0)return;if(wireRef.current){if(valid(id,side))void connect(id);else rejectWire(id);}else updateWire({id,side,anchor,point:endpoint(id,side,anchor),target:null});},
  });
  const down=(e:React.PointerEvent<HTMLDivElement>)=>{
    if((e.target as Element).closest('.graph-view-controls,.graph-help,.graph-status,.graph-view-context,[data-no-drag]')){suppress.current=false;return;}
    if(e.button===2||e.button===1||(e.button===0&&space.current)){e.preventDefault();scroll.current?.focus({preventScroll:true});updateWire(null);suppress.current=false;gesture.current={kind:'pan',pointer:e.pointerId,start:{x:e.clientX,y:e.clientY},before:{...cameraRef.current},button:e.button,hit:hitAt(e.target),moved:false};e.currentTarget.setPointerCapture(e.pointerId);return;}
    if(e.button!==0||gesture.current||(e.target as Element).closest('button,summary,.planning-card,[data-graph-drag],.relation-label,.edge-hit,.planning-decoration'))return;
    updateWire(null);setSelectedEdge(null);scroll.current?.focus({preventScroll:true});gesture.current={kind:'lasso',pointer:e.pointerId,start:{x:e.clientX,y:e.clientY},moved:false,append:e.shiftKey?[...selection.current]:[]};e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move=(e:React.PointerEvent)=>{
    const g=gesture.current;if(g&&g.pointer!==e.pointerId)return;
    if(g){const dx=e.clientX-g.start.x,dy=e.clientY-g.start.y;if(!g.moved&&Math.hypot(dx,dy)<5)return;g.moved=true;if(g.kind==='pan'){updateCamera({...g.before,x:g.before.x+dx,y:g.before.y+dy});setDragging(true);return;}
      if(g.kind==='resize'){
        const p=resizeFolder(g.box,g.dir,dx/cameraRef.current.zoom,dy/cameraRef.current.zoom,g.limits);
        setLocal({...localRef.current,[g.id]:p});setResizing(g.id);return;
      }
      if(g.kind==='card'){scroll.current?.setPointerCapture(e.pointerId);suppress.current=true;setDragging(true);const next={...localRef.current};for(const id of g.ids)next[id]={...g.before[id],x:g.before[id].x+dx/cameraRef.current.zoom,y:g.before[id].y+dy/cameraRef.current.zoom};setDrop(dropTarget(g,next));setLocal(next);return;}
      if(g.kind==='lasso'){const a=relative(g.start.x,g.start.y),b=relative(e.clientX,e.clientY);setLasso({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y)});const wa=clientPoint(g.start.x,g.start.y),wb=clientPoint(e.clientX,e.clientY),box={x:Math.min(wa.x,wb.x),y:Math.min(wa.y,wb.y),width:Math.abs(wb.x-wa.x),height:Math.abs(wb.y-wa.y)};select([...new Set([...g.append,...visible().filter(id=>opts.current.nodes.find(n=>n.id===id)?.kind!=='frame'&&intersects(box,bounds(id)))])]);return;}}
    if(wireRef.current){const target=targetAt(e.clientX,e.clientY);updateWire({...wireRef.current,point:clientPoint(e.clientX,e.clientY),target:target&&"id" in target?target.id:null,targetAnchor:target&&"anchor" in target?target.anchor:undefined});}
  };
  const up=(e:React.PointerEvent)=>{const g=gesture.current;if(!g||g.pointer!==e.pointerId)return;gesture.current=null;setDragging(false);setLasso(null);
    if(g.kind==='resize'){
      setResizing(null);
      if(g.moved){
        select([g.id]);
        void save({before:{[g.id]:g.before},after:{[g.id]:localRef.current[g.id]},revisions:{[g.id]:g.revision}},g.persist);
      }
      return;
    }
    if(g.kind==='pan'){if(g.button===2){rightEnd.current=Date.now();if(!g.moved)context(e.clientX,e.clientY,g.hit);}if(g.moved){suppress.current=g.button===0;rememberCamera();}return;}
    if(g.kind==='card'&&g.moved){
      const hit=dropTarget(g,localRef.current);
      setDrop(null);
      const moved=Object.entries(g.oldGroups).filter(([,old])=>old!==(hit?.target??null));
      const groups=Object.fromEntries(moved.map(([id])=>[id,hit?.target??null]));
      select(selection.current.includes(g.ids[0])?selection.current:[g.ids[0]]);void save({before:g.before,after:Object.fromEntries(g.ids.map(id=>[id,localRef.current[id]])),revisions:g.revisions,groups,oldGroups:Object.fromEntries(moved)},g.persist);return;}
    if(g.kind==='lasso'&&!g.moved)select(g.append);
    if(g.kind==='wire'&&g.moved){const target=targetAt(e.clientX,e.clientY),current=wireRef.current;if(target&&"blocked" in target)rejectWire(target.blocked);else if(target)void connect(target.id);else{updateWire(null);if(current&&!hitAt(document.elementFromPoint(e.clientX,e.clientY)).id)opts.current.onCreateConnected?.(current.id,opts.current.relation?'out':current.side,clientPoint(e.clientX,e.clientY));}}
  };
  const keyHandler=useRef<(event:KeyboardEvent)=>void>(()=>{});
  keyHandler.current=e=>{const el=scroll.current;if(!el?.offsetWidth||!(el.contains(document.activeElement)||el.contains(e.target as Node)))return;if((e.target as Element).closest('dialog,input,textarea,select,[contenteditable=true],[role=menu]'))return;if(e.key==='Escape'){e.preventDefault();cancel();select([]);}else if(e.key===' '&&!(e.target as Element).closest('button,summary')){e.preventDefault();space.current=true;}else if(e.key==='Home'){e.preventDefault();fit();}else if((e.ctrlKey||e.metaKey)&&['z','y'].includes(e.key.toLowerCase())){e.preventDefault();void history(e.key.toLowerCase()==='y'||e.shiftKey);}else if(e.key.toLowerCase()==='c'&&!e.ctrlKey&&!e.metaKey&&!opts.current.busy)opts.current.onFrame?.(selection.current);};
  useEffect(()=>{const key=(e:KeyboardEvent)=>keyHandler.current(e),release=(e:KeyboardEvent)=>{if(e.key===' ')space.current=false;},blur=()=>{space.current=false;cancel();};window.addEventListener('keydown',key);window.addEventListener('keyup',release);window.addEventListener('blur',blur);return()=>{window.removeEventListener('keydown',key);window.removeEventListener('keyup',release);window.removeEventListener('blur',blur);};},[]);
  useEffect(()=>{
    const el=scroll.current;if(!el)return;
    let saveTimer:ReturnType<typeof setTimeout>|undefined;
    const wheel=(e:WheelEvent)=>{
      if(e.defaultPrevented||(!e.deltaX&&!e.deltaY))return;
      const target=e.target instanceof Element?e.target:null;
      if(target?.closest('dialog,input,textarea,select,[contenteditable=true],[role=menu],.menu-panel,.graph-help,.graph-view-controls,.graph-status,[data-no-drag]'))return;
      // A scrollable note keeps its native scroll, including at its boundary.
      if(!e.ctrlKey&&!e.metaKey)for(let node=target;node&&node!==el;node=node.parentElement){
        const style=getComputedStyle(node);
        if((e.deltaY&&node.scrollHeight>node.clientHeight+1&&/^(auto|scroll)$/.test(style.overflowY))||(e.deltaX&&node.scrollWidth>node.clientWidth+1&&/^(auto|scroll)$/.test(style.overflowX)))return;
      }
      if(e.cancelable)e.preventDefault();e.stopPropagation();
      // Momentum arriving during a drag must not move the camera or trigger
      // the host's page zoom while card/link coordinates are being committed.
      if(gesture.current||wireRef.current||el.dataset.resizing)return;
      const next=wheelCamera(cameraRef.current,e,relative(e.clientX,e.clientY),{width:el.clientWidth,height:el.clientHeight},canvasScrollAction);
      if(!next)return;
      updateCamera(next);
      clearTimeout(saveTimer);saveTimer=setTimeout(()=>{saveTimer=undefined;rememberCamera();},160);
    };
    el.addEventListener('wheel',wheel,{passive:false});
    return()=>{el.removeEventListener('wheel',wheel);if(saveTimer!==undefined){clearTimeout(saveTimer);rememberCamera();}};
  },[canvasScrollAction]);
  const preview=wire&&points[wire.id]?options.relation?(()=>{const a=endpoint(wire.id,wire.side,wire.anchor),b=wire.target?endpoint(wire.target,'in',wire.targetAnchor):wire.point,v=anchorVector[wire.anchor],w=wire.targetAnchor?anchorVector[wire.targetAnchor]:{x:-v.x,y:-v.y},length=Math.min(120,Math.max(32,Math.hypot(b.x-a.x,b.y-a.y)/3));return `M ${a.x} ${a.y} C ${a.x+v.x*length} ${a.y+v.y*length}, ${b.x+w.x*length} ${b.y+w.y*length}, ${b.x} ${b.y}`;})():curve(wire.side==='out'?endpoint(wire.id,'out'):wire.target?endpoint(wire.target,'out'):wire.point,wire.side==='in'?endpoint(wire.id,'in'):wire.target?endpoint(wire.target,'in'):wire.point):null;
  const arrange=(positions:Record<string,LayoutPoint>)=>{if(opts.current.busy||locked.current||failed)return;const ids=Object.keys(positions).filter(id=>pointsRef.current[id]);if(!ids.length)return;const after=Object.fromEntries(ids.map(id=>[id,positions[id]]));setLocal({...localRef.current,...after});return save({before:Object.fromEntries(ids.map(id=>{const n=opts.current.nodes.find(n=>n.id===id)!;return [id,n.folder&&!n.stage?original(n):{...pointsRef.current[id],...(positions[id].width?{width:localRef.current[id]?.width??n.width,height:localRef.current[id]?.height??n.height}:{})}];})),after,revisions:Object.fromEntries(ids.map(id=>[id,opts.current.nodes.find(n=>n.id===id)!.revision]))});};
  const fitFolder=(id:string)=>{
    const n=opts.current.nodes.find(n=>n.id===id);
    if(n?.manual&&!gesture.current)void arrange({[id]:{...pointsRef.current[id],resetSize:true}});
  };
  const organize=async()=>{
    if(opts.current.busy||locked.current||failed||gesture.current)return;
    const ids=visible().filter(id=>pointsRef.current[id]),chosen=ids.filter(id=>selection.current.includes(id)),targets=chosen.length?chosen:ids;
    if(!targets.length)return;
    if(!opts.current.onArrange){await arrange(Object.fromEntries(targets.map(id=>[id,opts.current.fallback[id]||pointsRef.current[id]])));return;}
    const revision=Object.fromEntries(opts.current.nodes.map(n=>[n.id,n.revision]));
    locked.current=true;setArranging(true);setError('');
    let committed=false;
    try{const positions=await opts.current.onArrange(targets);locked.current=false;
      for(const n of opts.current.nodes){
        if(!n.folder||n.stage||(!positions[n.id]&&(!n.manual||!targets.includes(n.id))))continue;
        const p=positions[n.id]??pointsRef.current[n.id];
        positions[n.id]={x:p.x,y:p.y,resetSize:true};
      }
      if(Object.keys(positions).some(id=>opts.current.nodes.find(n=>n.id===id)?.revision!==revision[id])){setError('卡片已有新版本，请重新整理。');return;}committed=await arrange(positions)===true;if(committed)requestAnimationFrame(()=>fit());}
    catch(error){setError(error instanceof Error?`整理未完成：${error.message}`:'整理未完成，原有布局已保留，可稍后重试。');}
    finally{if(!committed)locked.current=false;setArranging(false);}
  };
  return {drop,resizeStart,fitFolder,resizing,layoutPositions,scroll,surface,points,camera,zoom:camera.zoom,zoomTo,wire,notice,preview,selected,select,selectedEdge,setSelectedEdge:chooseEdge,portProps,cardProps,saving:arranging||saving||awaiting!==null||awaitingLink!==null,arranging,failed,error,dragging,lasso,centerPoint,creationPoint,clientPoint,fit,fallback:options.fallback,
    ensureVisible,ensurePanelVisible,screenPoint:(point:Point)=>toScreen(point,camera),canArrange:visible().length>0,canUndo:undoStack.current.length>0,canRedo:redoStack.current.length>0,undo:()=>history(),redo:()=>history(true),
    worldStyle:{transform:`translate(${camera.x}px,${camera.y}px) scale(${camera.zoom})`,transformOrigin:'0 0'} as React.CSSProperties,
    viewportStyle:{backgroundSize:`${24*camera.zoom}px ${24*camera.zoom}px`,backgroundPosition:`${camera.x}px ${camera.y}px`} as React.CSSProperties,
    scrollProps:{onPointerDown:down,onPointerMove:move,onPointerUp:up,onPointerCancel:cancel,
      onMouseDown:(e:React.MouseEvent)=>{
        if(e.button===1&&!(e.target as Element).closest('input,textarea,select,[contenteditable=true],.ProseMirror'))e.preventDefault();
      },
      onScroll:(e:React.UIEvent<HTMLDivElement>)=>{if(e.currentTarget.scrollLeft||e.currentTarget.scrollTop)e.currentTarget.scrollTo(0,0);},onClickCapture:(e:React.MouseEvent)=>{if(suppress.current){e.preventDefault();e.stopPropagation();suppress.current=false;}},onContextMenu:(e:React.MouseEvent)=>{e.preventDefault();if(gesture.current?.kind==='pan'||Date.now()-rightEnd.current<500)return;context(e.clientX,e.clientY,hitAt(e.target));},tabIndex:0,'aria-label':`画布：${canvasScrollAction==='pan'?'双指滑动或滚轮平移':'滚轮缩放'}，捏合或 Ctrl / Command 加滚动缩放，空白拖动框选`},
    cancel,retry:()=>{const pending=failedChange.current;if(pending)void save(pending.change,pending.persist,pending.commit);},discard:()=>{setLocal({});setFailed(false);setError('');failedChange.current=null;},
    arrange,organize,
  };
}
