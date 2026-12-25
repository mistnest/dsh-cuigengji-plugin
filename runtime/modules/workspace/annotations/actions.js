import { z } from "zod";
import { id } from "../../../platform/tools/query-fields.js";
import { cas, fail, get, now, own, record, source, touch } from "../operations/records.js";
import { annotationFields, listFields, getFields } from "./operations.js";
import { anchor } from "./anchors.js";
function parse(action, input) {
  const fields = action === "annotation.list" ? listFields : action === "annotation.get" ? getFields : annotationFields[action];
  if (!fields) fail("UNKNOWN_ACTION", "\u672A\u77E5\u6279\u6CE8\u64CD\u4F5C");
  const result = z.strictObject({ ...fields, novelId: id.optional(), reason: z.string().optional(), requestId: id.optional() }).safeParse(input);
  if (!result.success) fail("INVALID_INPUT", result.error.issues.map((i) => i.path.join(".") + " " + i.message).join("\uFF1B"));
  return result.data;
}
function present(item, chapter) {
  const { prefix, suffix, ...rest } = item;
  return { ...rest, chapterId: chapter.id, chapterTitle: chapter.title, chapterRevision: chapter.revision };
}
function range(body, a) {
  const { start, end, quote } = a;
  const splits = (i) => i > 0 && i < body.length && /[\uD800-\uDBFF]/.test(body[i - 1]) && /[\uDC00-\uDFFF]/.test(body[i]);
  if (end <= start || end > body.length || splits(start) || splits(end) || body.slice(start, end) !== quote || !quote.trim())
    fail("ANCHOR_CONFLICT", "\u9009\u4E2D\u7684\u539F\u6587\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9");
  return anchor(body, start, end);
}
function annotationAction(novel, action, input, actor) {
  const a = parse(action, input);
  const chapter = a.chapterId ? get(novel.chapters, a.chapterId, "\u7AE0\u8282") : void 0;
  if (chapter?.deleted) fail("DELETED", "\u8BF7\u5148\u6062\u590D\u7AE0\u8282");
  if (action === "annotation.list") {
    const rows = chapter ? [chapter] : Object.values(novel.chapters).filter((c) => !c.deleted).sort((x, y) => x.order - y.order);
    const status = a.status ?? "open", offset = a.offset ?? 0, limit = a.limit ?? 100;
    const items = rows.flatMap((c) => (novel.annotations?.[c.id]?.items ?? []).filter((n) => status === "deleted" ? n.deleted : !n.deleted && (status === "all" || n.resolved === (status === "resolved"))).sort((x, y) => x.start - y.start || x.createdAt.localeCompare(y.createdAt)).map((n) => present(n, c)));
    return {
      novelId: novel.id,
      offsetUnit: "UTF-16",
      ...chapter ? {
        chapterRevision: chapter.revision,
        revision: novel.annotations?.[chapter.id]?.revision ?? 0
      } : {},
      total: items.length,
      items: items.slice(offset, offset + limit),
      nextOffset: offset + limit < items.length ? offset + limit : null
    };
  }
  if (!chapter) fail("NOT_FOUND", "\u7AE0\u8282\u4E0D\u5B58\u5728");
  const notes = novel.annotations && own(novel.annotations, chapter.id) ? novel.annotations[chapter.id] : { revision: 0, items: [] };
  const author = source(actor).kind;
  if (a.chapterRevision !== void 0 && a.chapterRevision !== chapter.revision) fail("CONFLICT", "\u6B63\u6587\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6\u7AE0\u8282");
  let item = notes.items.find((n) => n.id === a.annotationId);
  if (action === "annotation.create") {
    item = record({ ...range(chapter.content, a), author, content: a.content, resolved: false, deleted: false, replies: [] });
    notes.items.push(item);
  } else {
    if (!item) fail("NOT_FOUND", "\u6279\u6CE8\u4E0D\u5B58\u5728");
    if (action === "annotation.get") return present(item, chapter);
    cas(item, a);
    if (item.deleted && action !== "annotation.restore") fail("DELETED", "\u6279\u6CE8\u5DF2\u5220\u9664");
    switch (action) {
      case "annotation.update":
        item.content = a.content;
        break;
      case "annotation.reply":
        item.replies.push({ author, content: a.content, createdAt: now() });
        break;
      case "annotation.reanchor":
        Object.assign(item, range(chapter.content, a));
        break;
      case "annotation.resolve":
        item.resolved = a.resolved ?? true;
        break;
      case "annotation.delete":
        item.deleted = true;
        break;
      case "annotation.restore":
        if (!item.deleted) fail("INVALID_INPUT", "\u8BE5\u6279\u6CE8\u672A\u5220\u9664");
        item.deleted = false;
        break;
    }
    touch(item);
  }
  notes.revision++;
  novel.annotations ??= {};
  Object.defineProperty(novel.annotations, chapter.id, { value: notes, enumerable: true, writable: true, configurable: true });
  touch(novel);
  return { id: item.id, chapterId: chapter.id, revision: item.revision, resolved: item.resolved, deleted: item.deleted, anchorStatus: item.anchorStatus };
}
export {
  annotationAction
};
