import {z} from 'zod';
import {defineOperations, read, write, readerQuery} from '../../../platform/tools/definition.ts';
import {id, novel, page, query, optionalId, revision} from '../../../platform/tools/query-fields.ts';

export const manuscriptOperations = [
  ...defineOperations('manuscript', [
    readerQuery('volume.list','manuscript','读取卷目录及顺序。',novel),
    write('volume.create'),
    write('volume.update'),
    write('volume.delete'),
    readerQuery('chapter.list','manuscript','按卷和章节顺序分页读取轻量目录，含卷名。includeMeta:true 附加哈希和时间等元数据。',{...novel,volumeId:optionalId,includeMeta:z.boolean().optional(),query,...page}),
    readerQuery('chapter.search','manuscript','检索已保存正文，返回卷名、章节 ID、版本、偏移和片段。volumeId 可限定卷，null 仅查未分卷。',{...novel,query:z.string().min(1).max(2000),chapterId:id.optional(),volumeId:optionalId,...page}),
    write('chapter.create'),
    readerQuery('chapter.get','manuscript','读取当前章节全文或片段。沿 nextStart 续读时带上 expectedRevision；版本变化会拒绝拼接。offsetUnit 为 UTF-16。',{...novel,chapterId:id,start:z.number().int().min(0).optional(),maxChars:z.number().int().min(1).max(200000).optional(),expectedRevision:revision.optional()}),
    write('chapter.update'),
    write('chapter.delete'),
    readerQuery('chapter.history','manuscript','按版本升序分页列出保留的章节版本元数据，不含正文。',{...novel,chapterId:id,...page},{tier:'advanced'}),
    readerQuery('chapter.diff','manuscript','只返回正文变化，默认比较上一保留版本与当前版本。maxChanges 限制返回的改动块数，默认 40。',{
      ...novel,chapterId:id,fromRevision:revision.optional(),toRevision:revision.optional(),maxChanges:z.number().int().min(1).max(100).optional(),
    },{tier:'advanced'}),
    write('chapter.restore',{tier:'advanced'}),
  ], 'cuigengji_project'),
  ...defineOperations('manuscript', [
    write('chapter.move'),
    write('chapter.version.pin'),
    read('chapter.find'),
    write('chapter.replace'),
  ]),
];
