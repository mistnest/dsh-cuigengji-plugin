import {z} from 'zod';
import {id,revision} from '../../../platform/tools/query-fields.ts';
import type {ReaderModule} from '../queries/reader-modules.ts';
import {annotationFields} from '../annotations/operations.ts';
import {fail} from './records.ts';
import type {Row} from './record-reader.ts';

const name=z.string().min(1).max(80).regex(/^(?!constructor$|prototype$|__proto__$)[\p{L}\p{N}_-]+$/u);
const link=z.strictObject({$ref:name});
const pointer=z.union([id,link]);
const text=z.string(),opt=text.optional();
const replacement=z.strictObject({oldText:text.min(1),newText:text});
const patch=replacement.optional();
const position=z.strictObject({x:z.number(),y:z.number()}).optional();
const common={novelId:id,requestId:id,reason:opt};
export type BatchItem={action:string;ref?:string;args:Row};
export type WriteSpec={action:string;module:ReaderModule;description:string;fields:z.ZodRawShape};
const batchAnnotations=['annotation.create','annotation.update','annotation.resolve'];

// Single writes and batch members share the same field vocabulary. Only a
// batch can substitute a typed reference for an ID; destructive deletes stay
// out of commitBatch (only soft edge.delete is offered as a single write).
export function contentWrites(batch:boolean,external:boolean,reads?:readonly ReaderModule[]):WriteSpec[]{
  const key=batch?pointer:id,expectedRevision=batch?revision.optional():revision;
  const source=z.strictObject({chapterId:key,revision:expectedRevision});
  const sources=z.array(source).optional();
  const manuscript=!reads||reads.includes('manuscript'),settings=!reads||reads.includes('settings');
  const card={
    name:opt,summary:opt,content:opt,storyTime:opt,aliases:z.array(text).optional(),
    status:z.enum(['active','stale','unconfirmed','retired']).optional(),
    factType:z.enum(['fact','belief','misunderstanding','unconfirmed','plan']).optional(),
    knownBy:z.array(text).optional(),dependsOn:z.array(key).optional(),...(manuscript?{sources}:{}),
  };
  const edit={...card,nodeId:key,expectedRevision,patch};
  const plan={
    title:opt,summary:opt,content:opt,status:z.enum(['idea','selected','written','dropped']).optional(),
    pageId:id.nullable().optional(),parentId:key.nullable().optional(),groupId:id.nullable().optional(),
    ...(manuscript?{chapterRefs:sources}:{}),...(settings?{memoryRefs:z.array(key).optional()}:{}),
    ...(!external?{position,threads:z.array(text).optional(),scope:z.enum(['long','phase','near','unspecified']).optional()}:{}),
  };
  const edge={from:key.optional(),to:key.optional(),type:z.enum(['next','requires','alternative']).optional(),label:opt};
  const ops=z.discriminatedUnion('op',[
    z.strictObject({op:z.literal('node.create'),ref:name.optional(),value:z.strictObject({...plan,title:text.min(1)})}),
    z.strictObject({op:z.literal('node.update'),id:key,expectedRevision,value:z.strictObject(plan)}),
    z.strictObject({op:z.literal('edge.create'),value:z.strictObject({...edge,from:key,to:key})}),
    z.strictObject({op:z.literal('edge.update'),id:key,expectedRevision,value:z.strictObject(edge)}),
  ]);
  const writes:WriteSpec[]=[];
  const add=(action:string,module:ReaderModule,description:string,fields:z.ZodRawShape)=>writes.push({action,module,description,fields});
  add('chapter.create','manuscript','新建正文，填标题、正文及 requestId。',{title:text.min(1),content:opt,volumeId:id.optional()});
  add('chapter.update','manuscript','提供 expectedRevision。content、append、patch、patches 至多选一。patches 中每段原文须唯一且互不重叠，整批生成一个版本。',{
    chapterId:key,expectedRevision,title:opt,content:opt,append:opt,patch,patches:z.array(replacement).min(1).max(50).optional(),expectedHash:id.optional()});
  add('graph.create','settings','新建人物或世界设定卡，可用 groupId 归入已有文件夹。',{...card,name:text.min(1),type:z.enum(['character_card','world_entry']),
    groupId:id.nullable().optional(),...!external?{pageId:id.nullable().optional(),position}:{}});
  add('graph.update','settings','用当前版本修改原卡，局部修改可用 patch，可用 groupId 调整文件夹归属。',{...edit,groupId:id.nullable().optional()});
  add('graph.updateMany','settings','一次修改多张设定卡。任一版本冲突会取消整批。',{updates:z.array(z.strictObject(edit)).min(1).max(20)});
  add('graph.move','settings','调整设定卡所属文件夹，groupId 填已有文件夹 ID 或 null（移回根目录）。',{
    groupId:id.nullable(),members:z.array(z.strictObject({id:key,expectedRevision})).min(1).max(200),
  });
  add('edge.create','settings','新建设定关系。',{...card,from:key,to:key});
  add('edge.update','settings','修改设定关系。',{...card,from:key.optional(),to:key.optional(),edgeId:key,expectedRevision});
  if(!batch)add('edge.delete','settings','软删除一条设定关系并保留两端设定卡，须提供 expectedRevision 和 confirm:true。',{
    edgeId:id,expectedRevision:revision,confirm:z.literal(true),
  });
  add('planning.apply','planning','新建或修改情节卡与情节连线。修改时逐项提供 expectedRevision。',{operations:z.array(ops).min(1).max(100)});
  add('creativeMemory.update','guidance','根据已读版本和 contentHash 修改本书创作记忆。',{
    expectedRevision:z.number().int().nonnegative(),expectedHash:id,content:opt,append:opt,patch,
    operations:z.array(z.strictObject({op:z.enum(['create','update','patch','setEnabled','move','delete']),itemId:id.optional(),expectedItemRevision:revision.optional(),level:z.union([z.literal(1),z.literal(2),z.literal(3)]).optional(),title:opt,content:opt,enabled:z.boolean().optional(),before:id.nullable().optional(),patch})).optional()});
  if(manuscript)for(const action of batch?batchAnnotations:[...batchAnnotations,'annotation.reply','annotation.reanchor']){
    const fields=annotationFields[action];
    add(action,'annotations',({
      'annotation.create':'给已保存的正文选区添加批注，提供 UTF-16 起止位置、quote 和 chapterRevision。',
      'annotation.update':'修改批注，提供当前批注版本。','annotation.resolve':'标记已解决，resolved:false 可重新打开。',
      'annotation.reply':'回复现有批注。','annotation.reanchor':'将批注重新定位到指定选区。',
    } as Record<string,string>)[action],{...fields,chapterId:key,...'annotationId' in fields?{annotationId:key,expectedRevision}:{},
      ...batch&&action==='annotation.create'?{chapterRevision:revision.optional()}:{}});
  }
  return writes;
}

export function batchSchema(writes:WriteSpec[],external:boolean){
  const variants=writes.map(spec=>z.strictObject({action:z.literal(spec.action),ref:name.optional(),
    args:z.strictObject({...spec.fields,reason:opt})}));
  if(!variants.length)throw new Error('合写需要至少一项写权限');
  return z.strictObject({...common,novelId:external?id:id.optional(),
    items:z.array(z.discriminatedUnion('action',[variants[0],...variants.slice(1)])).min(1).max(20)});
}
const internal=batchSchema(contentWrites(true,false),false);
export function parseBatch(input:Row):BatchItem[]{
  if(Buffer.byteLength(JSON.stringify(input))>1024*1024)fail('BATCH_TOO_LARGE','合写请求不能超过 1 MiB');
  const result=internal.safeParse(input);
  if(!result.success){
    const issue=result.error.issues[0],index=issue.path[0]==='items'?issue.path[1]:undefined;
    const item=typeof index==='number'?input.items[index]:undefined;
    throw Object.assign(new Error((issue.path.join('.')||'args')+' '+issue.message),{code:'INVALID_INPUT',
      details:{index,action:item?.action,ref:item?.ref}});
  }
  const items=result.data.items as BatchItem[];
  if(items.reduce((n,i)=>n+(i.args.updates?.length??i.args.operations?.length??i.args.members?.length??1),0)>100)
    fail('BATCH_TOO_LARGE','展开后的写入不能超过 100 项');
  return items;
}
