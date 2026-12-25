import {z} from 'zod';
import {id} from '../../../platform/tools/query-fields.ts';
import {READER_MODULES,type ReaderModule} from '../../workspace/queries/reader-modules.ts';
import {batchSchema,contentWrites} from '../../workspace/operations/batch-input.ts';

type Write={action:string;description:string;input:z.ZodObject};

// Both discovery and the commit path derive their schema from the live grant.
// Missing read capabilities also remove cross-module references from input.
export function writesFor(reads:readonly ReaderModule[],writable:readonly ReaderModule[]=[]):Write[]{
  if(!writable.length)return [];
  const enabled=(batch:boolean)=>contentWrites(batch,true,reads).filter(s=>writable.includes(s.module)&&reads.includes(s.module));
  const writes:Write[]=enabled(false).map(({action,description,fields})=>({
    action,description,input:z.strictObject({novelId:id,requestId:id,reason:z.string().optional(),...fields}),
  }));
  const members=enabled(true);
  if(members.length)writes.push({
    action:'context.commitBatch',
    description:'同一作品按序合写 1–20 项，失败整批不保存。每项填 action、args，可用 ref 命名单个结果，在后续 ID 字段用 {"$ref":"名字"} 引用。修改已有对象需当前版本；重试沿用同一 requestId。',
    input:batchSchema(members,true),
  });
  return writes;
}
// Used only for name routing and the static capability inventory.
export const grantWrites=writesFor(READER_MODULES,READER_MODULES);
