import { orderedDirectory } from "./order.js";
import { chapterCounts, inSearchScope, volumeTitle } from "./metadata.js";
import { diffProse } from "./diff.js";
import { chapterMetadata, current, checkReadRevision, pagination, queryFail } from "../queries/common.js";
function chapterListItem(novel, chapter, includeMeta) {
  const { id, title, volumeId, order, revision } = chapter;
  const metadata = includeMeta ? chapterMetadata(chapter) : { id, title, volumeId, order, revision, ...chapterCounts(chapter) };
  return { ...metadata, volumeTitle: volumeTitle(novel.volumes, volumeId) };
}
function* chapterHits(novel, chapters, args) {
  for (const chapter of chapters) {
    if (!inSearchScope(chapter, args)) continue;
    const { id: chapterId, title, volumeId, revision, content } = chapter;
    const name = volumeTitle(novel.volumes, volumeId);
    let start = content.indexOf(args.query);
    while (start >= 0) {
      yield { chapterId, title, volumeId, volumeTitle: name, revision, start, excerpt: content.slice(Math.max(0, start - 80), start + args.query.length + 120) };
      start = content.indexOf(args.query, start + args.query.length);
    }
  }
}
function chapterDiff(chapter, args) {
  const { fromRevision, toRevision = chapter.revision, maxChanges = 40 } = args;
  for (const value of [fromRevision, toRevision]) {
    if (value !== void 0 && (!Number.isSafeInteger(value) || value < 1)) queryFail("INVALID_INPUT", "\u7248\u672C\u53F7\u5FC5\u987B\u662F\u6B63\u6574\u6570");
  }
  if (!Number.isSafeInteger(maxChanges) || maxChanges < 1 || maxChanges > 100) queryFail("INVALID_INPUT", "maxChanges \u5FC5\u987B\u5728 1 \u5230 100 \u4E4B\u95F4");
  const retained = (revision) => chapter.versions.find((v) => v.revision === revision) ?? queryFail("NOT_FOUND", `\u7AE0\u8282\u7248\u672C v${revision} \u4E0D\u5B58\u5728\u6216\u5DF2\u6E05\u7406`);
  const to = retained(toRevision);
  const from = fromRevision !== void 0 ? retained(fromRevision) : chapter.versions[chapter.versions.indexOf(to) - 1] ?? queryFail("NOT_FOUND", `\u7AE0\u8282 v${toRevision} \u4E4B\u524D\u6CA1\u6709\u4FDD\u7559\u7248\u672C`);
  const hunks = [];
  let changedHunks = 0, addedLines = 0, removedLines = 0;
  for (const { kind, before, after, oldLine, newLine } of diffProse(from.content, to.content)) {
    if (kind === "same") continue;
    if (changedHunks < maxChanges) hunks.push({ index: changedHunks, oldLine, newLine, before, after });
    changedHunks++;
    addedLines += after.length;
    removedLines += before.length;
  }
  return {
    chapterId: chapter.id,
    title: chapter.title,
    fromRevision: from.revision,
    toRevision: to.revision,
    fromTimestamp: from.timestamp ?? null,
    toTimestamp: to.timestamp ?? null,
    changed: changedHunks > 0,
    summary: { changedHunks, addedLines, removedLines, truncated: changedHunks > hunks.length },
    hunks
  };
}
function readChapter(novel, args, includeDeleted = false) {
  const chapter = includeDeleted ? Object.hasOwn(novel.chapters, args.chapterId) ? novel.chapters[args.chapterId] : queryFail("NOT_FOUND", "\u7AE0\u8282\u4E0D\u5B58\u5728") : current(novel.chapters, args.chapterId, "\u7AE0\u8282");
  checkReadRevision(chapter, args);
  return { ...chapterMetadata(chapter), ...contentWindow(chapter.content, args.start ?? 0, args.maxChars ?? 12e3) };
}
function contentWindow(content, offset = 0, maxChars = 12e3) {
  let start = Math.min(offset, content.length), end = Math.min(content.length, start + maxChars);
  const split = (at) => at > 0 && at < content.length && /^[\uDC00-\uDFFF]$/.test(content[at]) && /^[\uD800-\uDBFF]$/.test(content[at - 1]);
  if (split(start)) start--;
  if (split(end)) end++;
  return { content: content.slice(start, end), start, end, nextStart: end < content.length ? end : null, totalLength: content.length, offsetUnit: "utf16" };
}
function manuscriptQuery(novel, action, args) {
  if (action === "volume.list") return Object.values(novel.volumes).filter((v) => !v.deleted).sort((a, b) => a.order - b.order);
  if (action === "chapter.get") return readChapter(novel, args);
  if (action === "chapter.diff") return chapterDiff(current(novel.chapters, args.chapterId, "\u7AE0\u8282"), args);
  if (action === "chapter.history") {
    const chapter = current(novel.chapters, args.chapterId, "\u7AE0\u8282");
    const page = pagination(chapter.versions, args);
    return { ...page, items: page.items.map(({ revision, timestamp, title, contentHash, actor, pinned, milestone, coalescedCount }) => ({ revision, timestamp, title, contentHash, actor: actor && { kind: actor.kind }, pinned, milestone, coalescedCount })) };
  }
  const ordered = orderedDirectory(Object.values(novel.chapters), Object.values(novel.volumes));
  if (action === "chapter.list") {
    const page = pagination(ordered.filter((chapter) => (args.volumeId === void 0 || (chapter.volumeId ?? null) === args.volumeId) && (!args.query || chapter.title.toLowerCase().includes(args.query.toLowerCase()))), args);
    return { ...page, items: page.items.map((chapter) => chapterListItem(novel, chapter, args.includeMeta === true)), novelRevision: novel.revision };
  }
  if (action !== "chapter.search") return queryFail("UNKNOWN_ACTION", "\u672A\u77E5\u7684\u6B63\u6587\u67E5\u8BE2");
  const items = [], offset = args.offset ?? 0, limit = args.limit ?? 50;
  let total = 0;
  for (const hit of chapterHits(novel, ordered, args)) {
    if (total >= offset && items.length < limit) items.push(hit);
    total++;
  }
  return { items, total, nextOffset: offset + limit < total ? offset + limit : null, offsetUnit: "utf16" };
}
export {
  chapterDiff,
  chapterHits,
  chapterListItem,
  contentWindow,
  manuscriptQuery,
  readChapter
};
