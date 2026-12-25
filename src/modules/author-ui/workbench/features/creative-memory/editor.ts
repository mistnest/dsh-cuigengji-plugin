import {plainBody} from './markdown.ts';
import {mergeText} from '../../shared/document-merge.ts';
import type {MemoryItem,MemoryInput} from '../../../../workspace/creative-memory/model.ts';

export type Section=MemoryInput&{id:string;heading?:boolean;source?:MemoryItem['source']};
export type DocumentDraft={base:MemoryItem[];rows:Section[]};
export const blank={title:'',content:'',enabled:true};
export function section(input:MemoryInput&Pick<Section,'source'>=blank):Section{
  const {title,content,enabled,level,legacyTemplate}=input;
  const source=input.source;
  return {title,content,enabled,level,legacyTemplate,source,id:crypto.randomUUID(),heading:!!title};
}
// Untitled rows use rendered text in the outline. Reuse it while other rows change.
const summaries=new WeakMap<Section,{source:string;label:string}>();
export function label(row:Section){
  if(row.title.trim())return row.title.trim();
  const cached=summaries.get(row);
  if(cached?.source===row.content)return cached.label;
  const sentence=plainBody(row.content).trim().split(/(?<=[。！？!?])|[\r\n]/,1)[0];
  const label=Array.from(sentence).slice(0,14).join('')||'新小节';
  summaries.set(row,{source:row.content,label});
  return label;
}
const same=(a:Section,b:Section)=>a.title===b.title&&a.content===b.content&&
  a.enabled===b.enabled&&(a.level??2)===(b.level??2);
export function mergeMemory({base,value}:{base:Section;value:MemoryInput},current?:Section):MemoryInput|null{
  if(!current)return null;
  const content=mergeText(base.content,value.content,current.content);
  const title=mergeText(base.title,value.title,current.title);
  const level=(base.level??2)===(value.level??2)?current.level:value.level;
  if(content===null||title===null||((base.level??2)!==(value.level??2)&&
    (base.level??2)!==(current.level??2)&&(current.level??2)!==(value.level??2)))return null;
  return {content,title,enabled:base.enabled===value.enabled?current.enabled:value.enabled,...(level?{level}:{})};
}
const byId=(rows:Section[])=>new Map(rows.map(row=>[row.id,row]));
const ids=(rows:Section[])=>rows.map(row=>row.id);
export function modified({base,rows}:DocumentDraft){
  return base.length!==rows.length||base.some((item,i)=>item.id!==rows[i].id||!same(item,rows[i]));
}

// Keep additions next to their following anchor even when the other side reordered.
function weave(order:string[],other:string[],available:Map<string,Section>){
  const known=new Set(order);
  let before:string|undefined;
  for(const id of other.slice().reverse()){
    if(!available.has(id))continue;
    if(!known.has(id))order.splice(before?order.indexOf(before):order.length,0,id);
    before=id;
  }
  return order.filter(id=>available.has(id)).map(id=>available.get(id)!);
}
export function mergeDocument({base,rows}:DocumentDraft,latest:MemoryItem[],prefer?:'mine'|'saved'){
  const old=byId(base),mine=byId(rows),saved=byId(latest),result=new Map(saved);
  const conflicts:string[]=[];
  for(const local of rows)if(!old.has(local.id))result.set(local.id,local);
  for(const original of base){
    const id=original.id,local=mine.get(id),remote=saved.get(id);
    if(!local&&!remote)continue;
    if(!local&&remote&&same(original,remote)){result.delete(id);continue;}
    if(!remote&&local&&same(original,local))continue;
    const merged=local&&mergeMemory({base:original,value:local},remote);
    if(merged&&remote){result.set(id,{...remote,...merged});continue;}
    conflicts.push(id);
    if(prefer==='mine'){
      if(local)result.set(id,local);
      else result.delete(id);
    }
  }
  const common=(id:string)=>old.has(id)&&mine.has(id)&&saved.has(id);
  const order=(list:Section[])=>JSON.stringify(ids(list).filter(common));
  const reordered=order(base)!==order(rows),orderConflict=reordered&&order(latest)!==order(base)&&order(rows)!==order(latest);
  const localFirst=reordered&&(!orderConflict||prefer!=='saved');
  return {rows:weave(ids(localFirst?rows:latest),ids(localFirst?latest:rows),result),conflicts,orderConflict};
}

// The longest subsequence already in order is left untouched. Insert new sections
// in reading order before the next known ID, so no client-generated ID is persisted.
function stationary(positions:number[]){
  const ends:number[]=[],prev:number[]=[];
  positions.forEach((value,index)=>{
    let lo=0,hi=ends.length;
    while(lo<hi){const mid=(lo+hi)>>1;if(positions[ends[mid]]<value)lo=mid+1;else hi=mid;}
    prev[index]=ends[lo-1]??-1;ends[lo]=index;
  });
  const keep=new Set<number>();
  for(let i=ends.at(-1)??-1;i>=0;i=prev[i])keep.add(i);
  return keep;
}
export function operations(base:MemoryItem[],rows:Section[]){
  const old=byId(base),next=byId(rows),ops:Record<string,unknown>[]=[];
  for(const {id} of base)if(!next.has(id))ops.push({op:'delete',itemId:id});
  const existing=rows.filter(i=>old.has(i.id));
  const index=new Map(base.map((item,i)=>[item.id,i]));
  const keep=stationary(existing.map(row=>index.get(row.id)!));
  for(let i=existing.length-1;i>=0;i--)if(!keep.has(i))
    ops.push({op:'move',itemId:existing[i].id,before:existing[i+1]?.id??null});
  let anchor=0;
  for(const row of rows){
    const current=old.get(row.id);
    if(!current){
      const {title,content,enabled,level,source,legacyTemplate}=row;
      ops.push({op:'create',title,content,enabled,level,source,legacyTemplate,before:existing[anchor]?.id??null});
      continue;
    }
    anchor++;
    const patch:Record<string,unknown>={};
    if(current.title!==row.title)patch.title=row.title;
    if(current.content!==row.content)patch.content=row.content;
    if((current.level??2)!==(row.level??2))patch.level=row.level??2;
    if(Object.keys(patch).length)ops.push({op:'update',itemId:row.id,...patch});
    if(current.enabled!==row.enabled)ops.push({op:'setEnabled',itemId:row.id,enabled:row.enabled});
  }
  return ops;
}
