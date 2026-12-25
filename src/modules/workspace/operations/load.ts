import type {BookReads, Row} from './record-reader.ts';
import {loadCanvasImages, loadCardImages} from '../cards/load.ts';
import {loadManuscriptRecords, needsChapterIndex} from '../chapters/load.ts';
import {loadPlanningRecords} from '../planning/load.ts';
import {loadSettingIndexes, loadSettingRecords} from '../settings/load.ts';
import {parseReadItems} from '../queries/batch-input.ts';
import {loadCommitBatch,loadChapterReferences} from './batch-load.ts';
import {annotationIndexes} from '../annotations/model.ts';
import {loadBatchRecords} from '../queries/batch.ts';

async function loadContext(novel: Row, args: Row, binding: Row | undefined, read: BookReads) {
  const chapterId = args.chapterId || (args.includeChapters === true ? binding?.chapterId : null);
  if (chapterId || args.includeChapters === true) {
    const current = chapterId && novel.chapters[chapterId];
    const previous = (Object.values(novel.chapters) as Row[])
      .filter(chapter => !chapter.deleted && chapter.id !== current?.id && (!current || chapter.order < current.order))
      .sort((a, b) => b.order - a.order || a.id.localeCompare(b.id))
      .slice(0, 2);
    for (const chapter of previous) await read.chapter(chapter.id);
    if (chapterId) await read.chapter(chapterId);
  }
  if (Array.isArray(args.nodeIds)) {
    for (const id of args.nodeIds) await read.node(id);
  }
}

export async function loadBookOperation(novel: Row, action: string, args: Row, binding: Row | undefined, read: BookReads, actor?:Row) {
  if (action==='context.commitBatch')return loadCommitBatch(novel,args,read);
  if (action.startsWith('annotation.')) {
    await read.chapterIndex();
    await read.annotations(args.chapterId);
    if (action==='annotation.create'||action==='annotation.reanchor') await read.chapter(args.chapterId);
    return;
  }
  if (action === 'context.readMany') return loadBatchRecords(novel, parseReadItems(args.items), read);
  if (action === 'preset.read' && !Object.hasOwn(novel,'creativeMemory')) await read.creativeMemory();
  if (action.startsWith('creativeMemory.') || action === 'novel.handoff') {
    await read.creativeMemory();
    if (typeof novel.creativeMemory !== 'string' && novel.preset) await read.section('preset');
    if (action !== 'novel.handoff') return;
  }
  if (action.startsWith('image.')) return loadCardImages(action, args, read);
  await loadCanvasImages(action, args, read, actor?.kind === 'agent');
  if (needsChapterIndex(action)) await read.chapterIndex();
  if(action==='chapter.list'&&actor?.kind==='human'&&args.includeAnnotationCounts)annotationIndexes.set(novel,await read.annotationIndex());
  await loadSettingIndexes(action, read);

  if (action.startsWith('variables.') || ['preset.read', 'graph.get'].includes(action)) await read.section('variables');
  if ((action.startsWith('preset.') && action !== 'preset.read') || action === 'novel.get') await read.section('preset');
  if (action === 'tavern.import') await read.section('tavernSources');

  await loadManuscriptRecords(novel, action, args, read);
  if (['chapter.replace','chapter.restore','chapter.update'].includes(action)) await read.annotations(args.chapterId);
  if (action === 'context.get') await loadContext(novel, args, binding, read);
  await loadSettingRecords(novel, action, args, read);
  await loadPlanningRecords(novel, action, args, read);
  if (['chapter.update', 'chapter.replace', 'chapter.restore', 'chapter.delete', 'chapter.move', 'volume.delete'].includes(action)) {
    const needsReferences = Object.values<Row>(novel.chapters).some((chapter) => Array.isArray(chapter.versions) &&
      (action === 'chapter.update' ? chapter.id === args.chapterId && chapter.versions.length > 1 : chapter.versions.length >= 30));
    if (needsReferences) await loadChapterReferences(novel,read);
  }
}
