import {z} from 'zod';
import {id} from '../../../platform/tools/query-fields.ts';
import type {Novel} from '../novels/records.ts';
import type {Row} from '../operations/record-reader.ts';
import {cas,fail,get,now,own,record,source,touch} from '../operations/records.ts';
import {annotationFields,listFields,getFields} from './operations.ts';
import type {Annotation} from './model.ts';
import {anchor} from './anchors.ts';

function parse(action:string,input:Row):Row {
  const fields=action==='annotation.list'?listFields:action==='annotation.get'?getFields:annotationFields[action];
  if(!fields)fail('UNKNOWN_ACTION','未知批注操作');
  const result=z.strictObject({...fields,novelId:id.optional(),reason:z.string().optional(),requestId:id.optional()}).safeParse(input);
  if(!result.success)fail('INVALID_INPUT',result.error.issues.map(i=>i.path.join('.')+' '+i.message).join('；'));
  return result.data;
}
function present(item:Annotation,chapter:Row){
  const {prefix,suffix,...rest}=item;
  return {...rest,chapterId:chapter.id,chapterTitle:chapter.title,chapterRevision:chapter.revision};
}
function range(body:string,a:Row) {
  const {start,end,quote}=a;
  const splits=(i:number)=>i>0&&i<body.length&&/[\uD800-\uDBFF]/.test(body[i-1])&&/[\uDC00-\uDFFF]/.test(body[i]);
  if(end<=start||end>body.length||splits(start)||splits(end)||body.slice(start,end)!==quote||!quote.trim())
    fail('ANCHOR_CONFLICT','选中的原文已变化，请重新选择');
  return anchor(body,start,end);
}
export function annotationAction(novel:Novel,action:string,input:Row,actor:Row){
  const a=parse(action,input);
  const chapter=a.chapterId?get(novel.chapters,a.chapterId,'章节'):undefined;
  if(chapter?.deleted)fail('DELETED','请先恢复章节');
  if(action==='annotation.list'){
    const rows=chapter?[chapter]:Object.values(novel.chapters).filter(c=>!c.deleted).sort((x,y)=>x.order-y.order);
    const status=a.status??'open',offset=a.offset??0,limit=a.limit??100;
    const items=rows.flatMap(c=>(novel.annotations?.[c.id]?.items??[])
      .filter(n=>status==='deleted'?n.deleted:!n.deleted&&(status==='all'||n.resolved===(status==='resolved')))
      .sort((x,y)=>x.start-y.start||x.createdAt.localeCompare(y.createdAt)).map(n=>present(n,c)));
    return {novelId:novel.id,offsetUnit:'UTF-16',...(chapter?{chapterRevision:chapter.revision,
      revision:novel.annotations?.[chapter.id]?.revision??0}:{}),total:items.length,
      items:items.slice(offset,offset+limit),nextOffset:offset+limit<items.length?offset+limit:null};
  }
  if(!chapter)fail('NOT_FOUND','章节不存在');
  const notes=novel.annotations&&own(novel.annotations,chapter.id)?novel.annotations[chapter.id]:{revision:0,items:[] as Annotation[]};
  const author=source(actor).kind as Annotation['author'];
  if(a.chapterRevision!==undefined&&a.chapterRevision!==chapter.revision)fail('CONFLICT','正文已变化，请重新读取章节');
  let item=notes.items.find(n=>n.id===a.annotationId);
  if(action==='annotation.create'){
    item=record({...range(chapter.content,a),author,content:a.content,resolved:false,deleted:false,replies:[]});
    notes.items.push(item);
  }else{
    if(!item)fail('NOT_FOUND','批注不存在');
    if(action==='annotation.get')return present(item,chapter);
    cas(item,a);
    if(item.deleted&&action!=='annotation.restore')fail('DELETED','批注已删除');
    switch(action){
      case 'annotation.update':item.content=a.content;break;
      case 'annotation.reply':item.replies.push({author,content:a.content,createdAt:now()});break;
      case 'annotation.reanchor':Object.assign(item,range(chapter.content,a));break;
      case 'annotation.resolve':item.resolved=a.resolved??true;break;
      case 'annotation.delete':item.deleted=true;break;
      case 'annotation.restore':if(!item.deleted)fail('INVALID_INPUT','该批注未删除');item.deleted=false;break;
    }
    touch(item);
  }
  notes.revision++;
  novel.annotations??={};
  Object.defineProperty(novel.annotations,chapter.id,{value:notes,enumerable:true,writable:true,configurable:true});
  touch(novel);
  // Receipts intentionally exclude excerpts, comments and discussion text.
  return {id:item.id,chapterId:chapter.id,revision:item.revision,resolved:item.resolved,deleted:item.deleted,anchorStatus:item.anchorStatus};
}
