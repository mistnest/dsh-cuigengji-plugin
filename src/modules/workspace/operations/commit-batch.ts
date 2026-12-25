import {errorInfo} from '../../../platform/errors.ts';
import {batchChapterVersions} from '../chapters/metadata.ts';
import {executeTrackedOperation} from '../activity/activity.ts';
import {parseBatch,type BatchItem} from './batch-input.ts';
import {fail,hash} from './records.ts';
import type {Workspace,Row} from './record-reader.ts';

type Target={id:string;revision:number;kind:string};
type Run=(action:string,args:Row)=>unknown;

export function batchSignature(value:unknown) {
  return hash(JSON.stringify(value,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v));
}

function resolve(item:BatchItem,refs:Map<string,Target>){
  const {action,args:a}=item;
  const target=(value:Row,kind:string)=>{
    const found=refs.get(value.$ref);
    if(!found||found.kind!==kind)fail('INVALID_REFERENCE','引用不存在、类型不符或指向后续操作：'+value.$ref);
    return found;
  };
  const field=(row:Row,key:string,kind:string,version?:string)=>{
    const value=row[key];
    if(value&&typeof value==='object'){
      const found=target(value,kind);
      row[key]=found.id;
      if(version)row[version]??=found.revision;
    }
    if(version&&row[version]===undefined)fail('REVISION_REQUIRED','请提供 '+version+' 或引用本批前序结果');
  };
  const list=(row:Row,key:string,kind:string)=>{
    if(row[key])row[key]=row[key].map((v:string|Row)=>typeof v==='string'?v:target(v,kind).id);
  };
  const sources=(row:Row)=>{
    for(const src of row.sources??row.chapterRefs??[])field(src,'chapterId','chapter','revision');
    list(row,'dependsOn','graph');list(row,'memoryRefs','graph');
  };
  if(action==='chapter.update')field(a,'chapterId','chapter','expectedRevision');
  if(action==='graph.move')for(const member of a.members)field(member,'id','graph','expectedRevision');
  else if(action.startsWith('graph.'))for(const edit of a.updates??[a]){
    if(action!=='graph.create')field(edit,'nodeId','graph','expectedRevision');
    sources(edit);
  }
  if(action.startsWith('edge.')){
    if(action==='edge.update')field(a,'edgeId','edge','expectedRevision');
    field(a,'from','graph');field(a,'to','graph');sources(a);
  }
  if(action==='planning.apply')for(const op of a.operations){
    if(op.op.endsWith('.update'))field(op,'id',op.op==='node.update'?'planning':'planEdge','expectedRevision');
    for(const k of ['parentId','from','to'])field(op.value,k,'planning');
    sources(op.value);
  }
  if(action.startsWith('annotation.')){
    field(a,'chapterId','chapter',action==='annotation.create'?'chapterRevision':undefined);
    if(action!=='annotation.create')field(a,'annotationId','annotation','expectedRevision');
  }
  return a;
}

function summary(action:string,result:Row):Row {
  if(action==='planning.apply'){
    const {changed,mapping,transactionId,sequence}=result;
    return {changed,mapping,transactionId,sequence,...(changed.length===1?{id:changed[0].id,revision:changed[0].revision}:{})};
  }
  if(action==='graph.updateMany')return {items:result.items.map(({id,revision,changed}:Row)=>({id,revision,changed}))};
  if(action==='graph.move'&&Array.isArray(result))return {items:result.map(({id,revision,groupId}:Row)=>({id,revision,groupId}))};
  const fields=['id','revision','contentHash','changed','chapterId','resolved','anchorStatus'];
  return Object.fromEntries(fields.filter(key=>result[key]!==undefined).map(key=>[key,result[key]]));
}

// Run against this command's private, preloaded view. Throwing abandons it;
// only the outer transaction can publish data, activity, audit or a receipt.
export async function commitBatch(state:Workspace,novelId:string,input:Row,actor:Row,run:Run){
  const items=parseBatch(input),novel=state.novels[novelId],refs=new Map<string,Target>(),results:Row[]=[];
  const protectedVersions=new Set<string>();
  for(const {args} of items)for(const row of [args,...args.updates??[],...(args.operations??[]).map((op:Row)=>op.value)])
    for(const source of row.sources??row.chapterRefs??[])if(typeof source.chapterId==='string')protectedVersions.add(JSON.stringify([source.chapterId,source.revision]));
  batchChapterVersions.set(novel,protectedVersions);
  try{
    for(const [index,item] of items.entries()){
      const {action,ref}=item;
      try{
        if(ref&&refs.has(ref))fail('INVALID_REFERENCE','引用名重复：'+ref);
        const args={...resolve(item,refs),novelId,requestId:hash(JSON.stringify(['commitBatch-v1',input.requestId,index,action]))};
        const raw=await executeTrackedOperation(state,novelId,action,args,actor,()=>run(action,args)) as Row;
        const meta=summary(action,raw);
        if(ref){
          if(!meta.id)fail('INVALID_REFERENCE','只有返回单个对象的操作才能命名引用');
          const kind=action==='planning.apply'&&meta.changed[0].collection==='edges'?'planEdge':action.split('.')[0];
          refs.set(ref,{kind,id:meta.id,revision:meta.revision});
          if(kind==='chapter')protectedVersions.add(JSON.stringify([meta.id,meta.revision]));
        }
        results.push({action,...(ref?{ref}:{}),...meta});
      }catch(error){
        const {code,message,details}=errorInfo(error);
        throw Object.assign(new Error('合写第 '+(index+1)+' 项 '+action+' 失败，整批未保存。'+message),{
          code,details:{...details,index,action,...(ref?{ref}:{})}});
      }
    }
    const receipt={novelId,items:results};
    if(Buffer.byteLength(JSON.stringify(receipt))>65536)fail('BATCH_TOO_LARGE','合写回执超过 64 KiB，请拆分后提交');
    return receipt;
  }finally{batchChapterVersions.delete(novel);}
}
