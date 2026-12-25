import type { Point } from '../../planning/types.ts';
import {CARD_WIDTH,CARD_HEIGHT} from './model.ts';
interface Item { id: string; groupId?: string | null }
interface Link { from: string; to: string; type: string }
export function arrange(nodes: Item[], edges: Link[]): Record<string, Point> {
  const ids = new Set(nodes.map(n => n.id)), levels = new Map(nodes.map(n => [n.id, 0]));
  const links = edges.filter(e => e.type !== 'requires' && ids.has(e.from) && ids.has(e.to));
  for (let step = 0; step < nodes.length; step++) {
    let changed = false;
    for (const edge of links) {
      const next = Math.min(nodes.length - 1, (levels.get(edge.from) ?? 0) + 1);
      if (next > (levels.get(edge.to) ?? 0)) { levels.set(edge.to, next); changed = true; }
    }
    if (!changed) break;
  }
  const rows = new Map<number, number>();
  return Object.fromEntries(nodes.map(n => {
    const level = levels.get(n.id) ?? 0, row = rows.get(level) ?? 0; rows.set(level, row + 1);
    return [n.id, { x: 32 + level * (CARD_WIDTH+72), y: 60 + row * (CARD_HEIGHT+40) }];
  }));
}
export function arrangeGroups(nodes: Item[], edges: Link[]): Record<string, Point> {
  let offset = 0; const positions: Record<string, Point> = {};
  for (const group of new Set(nodes.map(n => n.groupId || ''))) {
    const local = arrange(nodes.filter(n => (n.groupId || '') === group), edges);
    for (const [id, point] of Object.entries(local)) positions[id] = { x: point.x, y: point.y + offset };
    offset += Math.max(...Object.values(local).map(p => p.y)) + 190;
  }
  return positions;
}

/** Positioned cards must not consume a row in the legacy grid. Otherwise adding a
 * random UUID before an old card can shift it into the newly reserved slot. */
export function fallbackPositions(nodes:(Item & {position?:Point|null;width?:number;height?:number})[],edges?:Link[]):Record<string,Point>{
  const missing=nodes.filter(n=>!n.position).sort((a,b)=>a.id.localeCompare(b.id));
  if(!missing.length)return {};
  const grid=edges?arrange(missing,edges):Object.fromEntries(missing.map((n,i)=>[n.id,{x:40+(i%3)*332,y:64+Math.floor(i/3)*230}]));
  const occupied=nodes.flatMap(n=>n.position?[{...n.position,width:n.width??CARD_WIDTH,height:n.height??CARD_HEIGHT}]:[]);
  occupied.sort((a,b)=>a.y-b.y);
  for(const n of missing){
    const p=grid[n.id],width=n.width??CARD_WIDTH,height=n.height??CARD_HEIGHT;
    for(const r of occupied){
      if(p.x<r.x+r.width+24&&p.x+width+24>r.x&&p.y<r.y+r.height+24&&p.y+height+24>r.y)
        p.y=r.y+r.height+24;
    }
    const index=occupied.findIndex(r=>r.y>p.y);
    occupied.splice(index<0?occupied.length:index,0,{...p,width,height});
  }
  return grid;
}
