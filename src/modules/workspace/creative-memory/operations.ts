import {z} from 'zod';
import {defineOperations, readerQuery, write} from '../../../platform/tools/definition.ts';
import {novel, query} from '../../../platform/tools/query-fields.ts';

export const creativeMemoryOperations = defineOperations('creativeMemory', [
  readerQuery('creativeMemory.read', 'guidance', 'view=effective 获取完整生效记忆，list 列出记忆，item 按 itemId 读取，full 用于维护。默认列标题。query 搜索，section 读对应段，full 读全文。可用 expectedHash 固定版本。', {
    ...novel, query, view:z.enum(['list','item','effective','full']).optional(), itemId:z.string().optional(), section:z.number().int().nonnegative().optional(), full:z.boolean().optional(), expectedHash:z.string().optional(),
  }),
  write('creativeMemory.update'),
], 'cuigengji_context');
