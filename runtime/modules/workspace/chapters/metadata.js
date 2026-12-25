import { countManuscript } from "./count.js";
function volumeTitle(volumes, id) {
  const volume = id && Object.hasOwn(volumes, id) ? volumes[id] : void 0;
  return volume && !volume.deleted ? volume.title : null;
}
function inSearchScope(chapter, args) {
  return !chapter.deleted && (args.chapterId === void 0 || chapter.id === args.chapterId) && (args.volumeId === void 0 || (chapter.volumeId ?? null) === args.volumeId);
}
const batchChapterVersions = /* @__PURE__ */ new WeakMap();
const CHAPTER_COUNTS = Symbol("chapter-index-counts");
function chapterCounts(chapter) {
  return chapter[CHAPTER_COUNTS] ?? { charCount: chapter.content.length, textCount: countManuscript(chapter.content) };
}
export {
  CHAPTER_COUNTS,
  batchChapterVersions,
  chapterCounts,
  inSearchScope,
  volumeTitle
};
