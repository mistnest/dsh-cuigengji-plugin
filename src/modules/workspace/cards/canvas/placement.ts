import {CARD_HEIGHT, CARD_WIDTH, objectBox, type CanvasObject} from './model.ts';
import {fallbackPositions} from './fallback.ts';
import {folderObjects, type CanvasFolder} from './folders.ts';
import {imageCardSize, type CardImages, type CardImageKind} from '../image-types.ts';
import type {Point} from '../../planning/types.ts';

type Size = {width:number; height:number};
type Rect = Point & Size;
const card = {width:CARD_WIDTH, height:CARD_HEIGHT};

export function findVacantPosition(obstacles:readonly Rect[], size:Size = card, anchor?:Rect,
  {gap=24, columns=4}={}) : Point {
  const left = anchor ? anchor.x+anchor.width+72 : 40;
  const top = anchor?.y ?? 60;
  const clear = (x:number,y:number) => !obstacles.some(r =>
    x < r.x+r.width+gap && x+size.width+gap > r.x &&
    y < r.y+r.height+gap && y+size.height+gap > r.y);
  for(let i=0;i<256;i++){
    const x=left+(i%columns)*(size.width+72), y=top+Math.floor(i/columns)*(size.height+48);
    if(clear(x,y))return {x,y};
  }
  return {x:obstacles.reduce((right,r)=>Math.max(right,r.x+r.width+gap),left),y:top};
}

export function placeCard(kind:CardImageKind, images:CardImages|undefined, objects:CanvasObject[],
  folders:CanvasFolder[], edges:{from:string;to:string;type:string}[]|undefined, anchorId?:string, reserved:Rect[]=[], related?:Point|null, startTrack=false) {
  const sized=objects.map(n=>({...n,...imageCardSize(images,kind,n.id)}));
  const fallback=fallbackPositions(sized.filter(n=>!n.kind),edges);
  const positions=Object.fromEntries(sized.map(n=>[n.id,n.position??fallback[n.id]??{x:40,y:60}]));
  const boxes=sized.map(n=>objectBox(n,positions));
  const frames=folderObjects(folders,sized,positions).map(n=>objectBox(n));
  const anchor=boxes.find(b=>b.id===anchorId)??(related?{...related,...card}:undefined);
  return findVacantPosition([...boxes,...frames,...reserved],card,anchor,startTrack?{columns:1}:{});
}
