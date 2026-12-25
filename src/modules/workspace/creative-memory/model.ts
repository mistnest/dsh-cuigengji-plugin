/** Browser-safe calculations shared by import review, editor and prompt compiler. */
export interface MemoryItem {
  id:string;
  title:string;
  level?:1|2|3;
  content:string;
  enabled:boolean;
  revision:number;
  createdAt:string;
  updatedAt:string;
  source:{kind:string; identifier?:string};
  /** Preserve the old body-only formatting and read-only macros during lazy conversion. */
  legacyTemplate?:boolean;
}
export interface MemoryCollection {
  schemaVersion:1;
  revision:number;
  items:MemoryItem[];
  projectionHash:string;
}
export type MemoryInput = Pick<MemoryItem,'title'|'content'|'enabled'|'legacyTemplate'|'level'>;
export const memoryTokenPresets = [2000, 4000, 8000, 12000, 16000, 32000, 0] as const;
export const minMemoryTokens = 500;
export const maxMemoryTokens = 200000;
export const defaultMemoryPolicy = {maxTokens: 4000};
export interface MemoryPolicy {maxTokens: number}
export const memoryLimit=defaultMemoryPolicy.maxTokens;
export const memoryReminder=2000;
export function memoryReminderFor(limit:number=memoryLimit){
  return limit>0?Math.floor(limit/2):0;
}
export function memoryBudgetMessage(limit:number=memoryLimit){
  return `记忆超过约 ${limit.toLocaleString()} Tokens。请缩短内容、停用部分记忆，或在「设置 → AI与写作」调高创作记忆上限。`;
}
export const budgetMessage=memoryBudgetMessage(memoryLimit);
export function estimateTokens(text:string){
  // Conservative local estimate, never a claim about a provider's billed count.
  let units=0;
  for(const c of text) units+=c.charCodeAt(0)<128?1:3;
  return Math.ceil(units/3);
}
export function effectiveText(items:readonly MemoryInput[],render?:(value:string)=>string){
  return items.filter(i=>i.enabled).map(i=>{
    if(i.legacyTemplate&&i.content.trim())return render?.(i.content)??i.content;
    if(!i.title.trim())return i.content;
    const label=i.level===1?'《'+i.title.trim()+'》':i.level===3?'〈'+i.title.trim()+'〉':'【'+i.title.trim()+'】';
    return label+(i.content.trim()?'\n'+i.content:'');
  }).join('\n\n');
}
export function markdown(items:readonly MemoryInput[]){
  return items.filter(i=>i.enabled).map(i=>i.title.trim()?'#'.repeat(i.level??2)+' '+i.title.trim()+(i.content.trim()?'\n\n'+i.content:''):i.content).join('\n\n');
}
export function fromPreset(preset:{enabled:boolean;blocks:readonly {name?:string;identifier:string;enabled:boolean;content:string}[]}){
  return preset.blocks.filter(b=>b.content?.trim()).map(b=>({
    title:(b.name||b.identifier||'').replace(/[\r\n]+/g,' '),content:b.content,
    enabled:preset.enabled===true&&b.enabled===true,source:{kind:'legacy-preset',identifier:b.identifier}
  }));
}
export function splitMarkdown(content:string) {
  const result:{title:string;level?:1|2|3;start:number;end:number;body:number}[]=[];
  let fence='';
  for(const line of content.matchAll(/^.*$/gm)){
    const marker=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line[0]);
    if(fence){
      if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence='';
      continue;
    }
    if(marker){fence=marker[1];continue;}
    const heading=/^ {0,3}(#{1,3})[ \t]+(\S.*?)\s*$/.exec(line[0]);
    if(!heading)continue;
    if(result.length)result[result.length-1].end=line.index;
    else if(content.slice(0,line.index).trim())result.push({title:'',start:0,end:line.index,body:0});
    result.push({level:heading[1].length as 1|2|3,title:heading[2].replace(/[ \t]+#+\s*$/,''),start:line.index,end:content.length,body:line.index+line[0].length});
  }
  if(!result.length&&content.trim())result.push({title:'',start:0,end:content.length,body:0});
  return result.map(p=>{
    const raw=content.slice(p.start,p.end);
    const body=content.slice(p.body,p.end).replace(/^(?:\r?\n){1,2}|(?:\r?\n){1,2}$/g,'');
    return {raw,title:p.title,...(p.level?{level:p.level}:{}),content:body.trim()?body:'',enabled:true};
  });
}
