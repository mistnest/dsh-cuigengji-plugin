import {portPoint,type AnchorSide,type Box,type CanvasEdge as Link} from '../../../workspace/cards/canvas/model.ts';
import type {Point} from '../../../workspace/planning/types.ts';

export function hasLink(edges:Link[],from:string,to:string,undirected=false){
  return edges.some(e=>e.from===from&&e.to===to||undirected&&e.from===to&&e.to===from);
}
export function canJoin(edges:Link[],from:string,to:string,acyclic=false,undirected=false){
  if(from===to||hasLink(edges,from,to,undirected))return false;
  if(!acyclic)return true;
  const seen=new Set<string>(),pending=[to];
  while(pending.length){const id=pending.pop()!;if(id===from)return false;if(seen.has(id))continue;seen.add(id);for(const e of edges)if(e.from===id&&e.type!=='requires')pending.push(e.to);}
  return true;
}

type Hit={id:string;anchor:AnchorSide};
const relationAnchors:AnchorSide[]=['left','right','top','bottom'];
// Boxes are rendered cards in paint order. A blocked card must never become a blank drop.
export function wireTarget(boxes:Box[],point:Point,zoom:number,flowAnchor:'left'|'right'|null,
  allowed:(id:string)=>boolean,direct?:Hit,frontId?:string):Hit|{blocked:string}|null {
  if(direct&&(!flowAnchor||flowAnchor===direct.anchor)&&allowed(direct.id))return direct;
  const anchors=flowAnchor?[flowAnchor]:relationAnchors;
  let nearest:Hit|null=null,limit=24/zoom;
  for(let i=boxes.length-1;i>=0;i--){
    const box=boxes[i],{id,x,y,width,height}=box;
    if(frontId&&frontId!==id)continue;
    const dx=Math.max(x-point.x,point.x-x-width,0),dy=Math.max(y-point.y,point.y-y-height,0);
    const inside=!!frontId||(!dx&&!dy);
    if(!inside&&(dx>limit||dy>limit))continue;
    if(!allowed(id)){
      if(inside)return {blocked:id};
      continue;
    }
    if(inside)limit=Infinity;
    for(const anchor of anchors){
      const p=portPoint(box,anchor,flowAnchor?'flow':'relation');
      const distance=Math.hypot(point.x-p.x,point.y-p.y);
      if(distance<=limit){limit=distance;nearest={id,anchor};}
    }
    if(inside)return nearest;
  }
  return direct?{blocked:direct.id}:nearest;
}
