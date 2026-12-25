import {z} from 'zod';
import {defineOperations,readerQuery,write} from '../../../platform/tools/definition.ts';
import {id,novel,page,revision} from '../../../platform/tools/query-fields.ts';
import {noteText,quoteText} from './model.ts';

const target={chapterId:id,annotationId:id,expectedRevision:revision};
const range={chapterId:id,chapterRevision:revision,start:z.number().int().nonnegative(),end:z.number().int().positive(),quote:quoteText};
export const annotationFields:Record<string,z.ZodRawShape>={
  'annotation.create':{...range,content:noteText},
  'annotation.update':{...target,content:noteText},
  'annotation.reply':{...target,content:noteText},
  'annotation.resolve':{...target,resolved:z.boolean().optional(),chapterRevision:revision.optional()},
  'annotation.reanchor':{...target,...range},
  'annotation.delete':{...target,confirm:z.literal(true)},
  'annotation.restore':target,
};
export const listFields={chapterId:id.optional(),status:z.enum(['open','resolved','all','deleted']).optional(),...page};
export const getFields={chapterId:id,annotationId:id};
export const annotationOperations=defineOperations('annotations',[
  readerQuery('annotation.list','annotations','读取已保存的正文批注，按 chapterId 和 status (open/resolved/all/deleted) 筛选，默认只列未解决项。偏移为 UTF-16，原文已变动的批注须人工核对。',{...novel,...listFields}),
  readerQuery('annotation.get','annotations','按 chapterId 和 annotationId 查看原文摘录、批注、回复与当前版本。',{...novel,...getFields}),
  ...Object.keys(annotationFields).map(action=>write(action)),
],'cuigengji_project');
