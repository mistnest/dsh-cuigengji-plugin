import {randomUUID} from 'node:crypto';
import type {Row} from '../operations/record-reader.ts';
import {cas,fail,hash,now,text,touch} from '../operations/records.ts';
import {effectiveText,estimateTokens,fromPreset,markdown,memoryBudgetMessage,memoryLimit,memoryReminderFor,splitMarkdown,
  type MemoryCollection,type MemoryItem} from './model.ts';

function validateSection(item:MemoryInputFields){
  if(item.level!==undefined&&![1,2,3].includes(item.level))fail('INVALID_INPUT','标题层级必须为 1、2 或 3');
  if(!item.title.trim()&&!item.content.trim())fail('INVALID_INPUT','小节标题和正文不能同时为空');
}
type MemoryInputFields=Pick<MemoryItem,'level'|'title'|'content'>;
export function validateCollection(doc:MemoryCollection) {
  const ids=new Set<string>();
  if(doc?.schemaVersion!==1||!Number.isSafeInteger(doc.revision)||doc.revision<1||
    !Array.isArray(doc.items)||doc.items.length>2000||!/^([a-f0-9]{64})$/.test(doc.projectionHash)||
    doc.items.some(i=>{
      if(!i||typeof i.id!=='string'||!i.id.trim()||ids.has(i.id)||typeof i.title!=='string'||/[\r\n]/.test(i.title)||
        i.legacyTemplate!==undefined&&typeof i.legacyTemplate!=='boolean'||typeof i.content!=='string'||(!i.content.trim()&&!i.title.trim())||
        i.level!==undefined&&![1,2,3].includes(i.level)||typeof i.enabled!=='boolean'||!Number.isSafeInteger(i.revision)||
        i.revision<1||typeof i.source?.kind!=='string'||typeof i.createdAt!=='string'||typeof i.updatedAt!=='string')return true;
      ids.add(i.id);return false;
    }))fail('INVALID_BACKUP','创作记忆格式无效或 ID 重复');
}
export function memoryItems(novel:Row):MemoryItem[] {
  if(novel.memoryCollection){
    validateCollection(novel.memoryCollection);
    return novel.memoryCollection.items;
  }
  const md=typeof novel.creativeMemory==='string';
  const date=novel.createdAt||'1970-01-01T00:00:00.000Z';
  const rows=md?splitMarkdown(novel.creativeMemory):novel.preset?.blocks?fromPreset(novel.preset):[];
  return rows.map((row,index)=>{
    const source='source' in row?row.source:{kind:'markdown'};
    return {id:hash(JSON.stringify([novel.id,source,index])).slice(0,32),title:row.title,content:row.content,
      ...('level' in row?{level:row.level}:{}),enabled:row.enabled,revision:1,createdAt:date,updatedAt:date,source,...(md?{}:{legacyTemplate:true})};
  });
}
export function memoryText(novel:Row):string{
  if(novel.memoryCollection){
    const items=memoryItems(novel);
    if(typeof novel.creativeMemory==='string'&&hash(novel.creativeMemory)===novel.memoryCollection.projectionHash)return novel.creativeMemory;
    return markdown(items);
  }
  return typeof novel.creativeMemory==='string'?novel.creativeMemory:markdown(memoryItems(novel));
}
function metadata(novel:Row){
  const doc=novel.memoryCollection as MemoryCollection|undefined;
  const source=doc?'structured':typeof novel.creativeMemory==='string'?'markdown':novel.preset?'preset':'empty';
  const revision=doc?.revision??novel.creativeMemoryRevision??(source==='preset'?novel.preset.revision:0);
  const projection=novel.creativeMemory??'';
  const projectionConflict=Boolean(doc&&typeof novel.creativeMemory==='string'&&doc.projectionHash!==hash(projection));
  const contentHash=doc?hash(JSON.stringify([doc,projectionConflict?hash(projection):doc.projectionHash])):source==='preset'?hash(JSON.stringify(novel.preset)):hash(projection);
  return {novelId:novel.id,source,revision,contentHash,projectionConflict};
}

export function resolveEffectiveCreativeMemory(novel:Row,render?:(value:string)=>string,limit=memoryLimit){
  const meta=metadata(novel),items=memoryItems(novel);
  const active=items.filter(i=>i.enabled);
  const candidate=effectiveText(active,render);
  const estimatedTokens=estimateTokens(candidate),reminderTokens=memoryReminderFor(limit);
  const overBudget=limit>0&&estimatedTokens>limit;
  const value=overBudget?'':candidate;
  const warnings=overBudget?[memoryBudgetMessage(limit)]:reminderTokens>0&&estimatedTokens>reminderTokens?['记忆偏长，建议精简或关闭暂不需要的记忆']:[];
  if(meta.projectionConflict)warnings.push('memory.md 有外部修改，已保留原文件。请先核对差异。');
  return {...meta,text:value,effectiveHash:hash(value),estimatedTokens,tokenLimit:limit,reminderTokens,overBudget,warnings,
    included:overBudget?[]:active.map(i=>({id:i.id,title:i.title,summary:i.title?'':Array.from(i.content.trim().split(/(?<=[。！？!?])|[\r\n]/,1)[0]).slice(0,28).join(''),chars:i.content.length})),
    excluded:items.filter(i=>!i.enabled||overBudget).map(i=>({id:i.id,reason:i.enabled?'budget':'disabled'}))};
}

export function memoryRead(novel:Row,args:Row={},limit=memoryLimit):Row {
  const meta=metadata(novel);
  if(args.expectedHash!==undefined&&args.expectedHash!==meta.contentHash)fail('CONFLICT','创作记忆已更新，请重新查看目录');
  if(args.view==='effective')return resolveEffectiveCreativeMemory(novel,undefined,limit);
  const items=memoryItems(novel);
  if(args.view==='item'){
    const item=items.find(i=>i.id===text(args.itemId,'itemId'));
    if(!item)fail('NOT_FOUND','这条记忆已不存在');
    return {...meta,item,content:item.content,title:item.title,id:item.id};
  }
  const query=text(args.query??'','query',true).trim().toLowerCase();
  if(args.view==='list')return {...meta,items:items.filter(i=>(i.title+'\n'+i.content).toLowerCase().includes(query))
    .map(({id,title,level,enabled,revision})=>({id,title,...(level?{level}:{}),enabled,revision}))};
  const content=memoryText(novel);
  if(args.view==='full')return {...meta,items,content,effective:resolveEffectiveCreativeMemory(novel,undefined,limit),
    ...(meta.projectionConflict?{externalMarkdown:novel.creativeMemory??''}:{})};
  if(args.view!==undefined)fail('INVALID_INPUT','未知的创作记忆视图');
  if(args.full===true)return {...meta,content,legacy:meta.source==='preset'&&!!novel.preset.enabled};
  const sections=splitMarkdown(content);
  if(args.section!==undefined){
    const part=sections[args.section];
    if(!Number.isSafeInteger(args.section)||!part)fail('NOT_FOUND','这一段创作记忆不存在，请重新查看目录');
    return {...meta,title:part.title||'创作记忆',content:part.raw};
  }
  return {...meta,headings:sections.flatMap((p,section)=>p.raw.toLowerCase().includes(query)?
    [{section,title:p.title||(sections.length===1?'创作记忆':'开头')}]:[])};
}

function replaceUnique(value:string,patch:Row){
  const old=text(patch?.oldText,'patch.oldText'),replacement=text(patch?.newText,'patch.newText',true);
  const at=value.indexOf(old);
  if(at<0||value.indexOf(old,at+1)>=0)fail('CONFLICT','待替换原文未唯一命中，请重新读取该条记忆');
  return value.slice(0,at)+replacement+value.slice(at+old.length);
}
function create(input:Row,kind:string):MemoryItem{
  const date=now();
  if(input.enabled!==undefined&&typeof input.enabled!=='boolean')fail('INVALID_INPUT','启用状态必须为布尔值');
  const fields={title:text(input.title??'','title',true).trim(),content:text(input.content??'','content',true),
    ...(input.level!==undefined?{level:input.level}:{})};
  validateSection(fields);
  return {id:randomUUID(),...fields,
    enabled:input.enabled??true,createdAt:date,updatedAt:date,revision:1,source:{kind}};
}
export function saveCollection(novel:Row,items:MemoryItem[],revision:number,projection=markdown(items),limit=memoryLimit){
  const doc:MemoryCollection={schemaVersion:1,revision,items,projectionHash:hash(projection)};
  validateCollection(doc);
  if(limit>0&&estimateTokens(effectiveText(items))>limit)fail('MEMORY_BUDGET',memoryBudgetMessage(limit));
  novel.memoryCollection=doc;
  novel.creativeMemory=projection;
  novel.creativeMemoryRevision=revision;
}

function applyOperations(items:MemoryItem[],operations:Row[],human:boolean){
  if(!Array.isArray(operations)||!operations.length||operations.length>(human?8000:2000))fail('INVALID_INPUT','记忆操作为空或超出数量限制');
  const insert=(item:MemoryItem,before?:string|null)=>{
    const at=before==null?items.length:items.findIndex(i=>i.id===before);
    if(at<0)fail('CONFLICT','排序目标已经变化');
    items.splice(at,0,item);
  };
  for(const op of operations){
    if(op?.op==='create'){
      const created=create(op,human?'author':'agent');
      if(human&&op.source?.kind==='legacy-preset'){
        created.source={kind:'legacy-preset',identifier:String(op.source.identifier??'')};
        if(op.legacyTemplate===true)created.legacyTemplate=true;
      }
      if(human&&op.restore){
        if(items.some(i=>i.id===op.restore.id))fail('CONFLICT','这条记忆已经恢复');
        created.id=text(op.restore.id,'id');
        created.source=op.restore.source;
        if(op.restore.legacyTemplate===true)created.legacyTemplate=true;
        created.createdAt=op.restore.createdAt;
        created.revision=op.restore.revision+1;
      }
      insert(created,op.before);
      continue;
    }
    const at=items.findIndex(i=>i.id===op?.itemId),item=items[at];
    if(!item)fail('CONFLICT','目标记忆已删除或移动，请重新读取');
    if(op.expectedItemRevision!==undefined&&op.expectedItemRevision!==item.revision)fail('CONFLICT','这条记忆已更新');
    if(op.op==='delete'){
      if(!human)fail('HUMAN_REQUIRED','删除记忆需要作者在工作台确认');
      items.splice(at,1);
    }else if(op.op==='move'){
      if(op.before===undefined)fail('INVALID_INPUT','请指定 before，移至末尾时传 null');
      if(op.before!==item.id){items.splice(at,1);insert(item,op.before);}
    }else{
      const previous={...item};
      if(op.op==='setEnabled'){
        if(!human)fail('HUMAN_REQUIRED','启停已有记忆需要作者在工作台确认');
        if(typeof op.enabled!=='boolean')fail('INVALID_INPUT','请提供启用状态');
        item.enabled=op.enabled;
      }else if(op.op==='update'||op.op==='patch'){
        if(op.enabled!==undefined||op.content!==undefined&&op.patch!==undefined)fail('INVALID_INPUT','请分别提交修改和启停操作');
        if(op.level!==undefined)item.level=op.level;
        if(op.title!==undefined)item.title=text(op.title,'title',true).trim();
        if(op.op==='patch'||op.patch)item.content=text(replaceUnique(item.content,op.patch),'content',true);
        else if(op.content!==undefined)item.content=text(op.content,'content',true);
        validateSection(item);
      }else fail('INVALID_INPUT','未知的记忆操作');
      if(item.level!==previous.level||item.content!==previous.content||item.title!==previous.title||item.enabled!==previous.enabled)touch(item);
    }
  }
}

export function memoryUpdate(novel:Row,args:Row,actor:Row={},limit=memoryLimit) {
  const meta=metadata(novel),human=actor.kind==='human';
  if(typeof args.expectedHash!=='string')fail('REVISION_REQUIRED','请先读取创作记忆，提供 expectedRevision 和 expectedHash');
  cas(meta,args);
  text(args.requestId,'requestId');
  if(meta.projectionConflict&&!(human&&args.resolveProjection===true))fail('CONFLICT','memory.md 已被外部修改，请核对差异后保存');
  if([args.content,args.append,args.patch,args.operations,args.importItems].filter(v=>v!==undefined).length!==1)
    fail('INVALID_INPUT','每次请选择一种记忆修改方式');
  let items=structuredClone(memoryItems(novel));
  const original=JSON.stringify(items);
  let projection:string|undefined;
  if(args.operations!==undefined){
    if(!human)text(args.reason,'reason');
    applyOperations(items,args.operations,human);
  }else if(args.importItems!==undefined){
    if(!human)fail('HUMAN_REQUIRED','请由作者确认导入');
    if(!Array.isArray(args.importItems)||!['append','replace'].includes(args.policy))fail('INVALID_INPUT','请指定导入内容和方式');
    const incoming=args.importItems.map((i:Row)=>{
      const original=items.find(entry=>entry.id===i.id);
      if(args.policy==='replace'&&original&&original.content===i.content&&original.title===i.title&&(original.level??2)===(i.level??2)){
        const restored={...original,enabled:i.enabled};
        if(original.enabled!==restored.enabled)touch(restored);
        return restored;
      }
      const item=create(i,'import');
      if(i.source?.kind==='legacy-preset'){
        item.source={kind:'legacy-preset',identifier:String(i.source.identifier??'')};
        if(i.legacyTemplate===true)item.legacyTemplate=true;
      }
      return item;
    });
    items=args.policy==='append'?[...items,...incoming]:incoming;
  }else if(args.append!==undefined){
    const addition=text(args.append,'append');
    for(const part of splitMarkdown(addition))items.push(create(part,human?'author':'agent'));
    const current=memoryText(novel);
    projection=current?current+(current.endsWith('\n\n')?'':current.endsWith('\n')?'\n':'\n\n')+addition:addition;
  }else if(args.patch!==undefined){
    const old=text(args.patch?.oldText,'patch.oldText');
    const matches=items.filter(i=>i.enabled&&i.content.includes(old));
    if(matches.length!==1)fail('CONFLICT','原文未唯一命中，请按记忆 ID 修改');
    const item=matches[0],next=text(replaceUnique(item.content,args.patch),'content',true);
    validateSection({...item,content:next});
    if(next!==item.content){item.content=next;touch(item);}
  }else{
    if(!human)fail('HUMAN_REQUIRED','AI 不能替换或清空整本创作记忆');
    projection=text(args.content,'content',true);
    items=splitMarkdown(projection).map(p=>create(p,'markdown'));
    if(projection.trim())items.push(...memoryItems(novel).filter(i=>!i.enabled));
  }
  const changed=meta.projectionConflict||JSON.stringify(items)!==original||meta.source==='preset'||
    (projection!==undefined&&projection!==memoryText(novel));
  if(changed){
    saveCollection(novel,items,meta.revision+1,projection,limit);
    touch(novel as {revision:number;updatedAt:string});
  }
  const effective=resolveEffectiveCreativeMemory(novel,undefined,limit);
  return {...metadata(novel),changed,effectiveHash:effective.effectiveHash};
}
