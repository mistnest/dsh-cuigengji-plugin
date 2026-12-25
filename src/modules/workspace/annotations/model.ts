import {z} from 'zod';
import {revision,id} from '../../../platform/tools/query-fields.ts';

export const noteText=z.string().max(8000).refine(v=>!!v.trim(),'请填写批注内容');
export const quoteText=z.string().min(1).max(16000);
const author=z.enum(['human','agent']);
const thread=z.strictObject({
  id,revision,createdAt:z.string(),updatedAt:z.string(),author,
  start:z.number().int().nonnegative(),end:z.number().int().positive(),
  quote:quoteText,prefix:z.string().max(48),suffix:z.string().max(48),
  anchorStatus:z.enum(['attached','orphaned']),content:noteText,
  resolved:z.boolean(),deleted:z.boolean(),
  replies:z.array(z.strictObject({author,content:noteText,createdAt:z.string()})),
});
export type Annotation=z.infer<typeof thread>;
export const chapterNotes=z.strictObject({revision,items:z.array(thread)});
export type ChapterNotes=z.infer<typeof chapterNotes>;
export function validNotes(value:unknown,body?:string):value is ChapterNotes {
  const parsed=chapterNotes.safeParse(value);
  if(!parsed.success)return false;
  const ids=new Set<string>();
  for(const item of parsed.data.items){
    if(ids.has(item.id)||!item.quote.trim()||item.end-item.start!==item.quote.length)return false;
    if(item.anchorStatus==='attached'&&body!==undefined&&body.slice(item.start,item.end)!==item.quote)return false;
    ids.add(item.id);
  }
  return true;
}
export const annotationIndexes=new WeakMap<object,Record<string,ReturnType<typeof annotationSummary>>>();
export function annotationSummary(notes:ChapterNotes) {
  return {revision:notes.revision,count:notes.items.filter(n=>!n.deleted).length,
    open:notes.items.filter(n=>!n.deleted&&!n.resolved).length};
}
