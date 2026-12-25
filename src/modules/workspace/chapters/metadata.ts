import { countManuscript } from './count.ts';
import type {Volume} from '../novels/records.ts';

export function volumeTitle(volumes: Record<string, Pick<Volume, 'title' | 'deleted'>>, id: string | null): string | null {
  const volume = id && Object.hasOwn(volumes, id) ? volumes[id] : undefined;
  return volume && !volume.deleted ? volume.title : null;
}

/** Use the same scope before loading chapter bodies and when scanning the snapshot. */
export function inSearchScope(chapter: {id?: string; volumeId?: string | null; deleted?: boolean}, args: {chapterId?: string; volumeId?: string | null}) {
  return !chapter.deleted && (args.chapterId === undefined || chapter.id === args.chapterId)
    && (args.volumeId === undefined || (chapter.volumeId ?? null) === args.volumeId);
}

/** Transient protection for snapshots named by operations later in a single batch. */
export const batchChapterVersions=new WeakMap<object,Set<string>>();

export const CHAPTER_COUNTS = Symbol('chapter-index-counts');
export function chapterCounts(chapter: { content: string; [CHAPTER_COUNTS]?: { charCount: number; textCount: number } }) {
  return chapter[CHAPTER_COUNTS] ?? { charCount: chapter.content.length, textCount: countManuscript(chapter.content) };
}
