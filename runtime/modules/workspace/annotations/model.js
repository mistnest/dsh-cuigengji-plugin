import { z } from "zod";
import { revision, id } from "../../../platform/tools/query-fields.js";
const noteText = z.string().max(8e3).refine((v) => !!v.trim(), "\u8BF7\u586B\u5199\u6279\u6CE8\u5185\u5BB9");
const quoteText = z.string().min(1).max(16e3);
const author = z.enum(["human", "agent"]);
const thread = z.strictObject({
  id,
  revision,
  createdAt: z.string(),
  updatedAt: z.string(),
  author,
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  quote: quoteText,
  prefix: z.string().max(48),
  suffix: z.string().max(48),
  anchorStatus: z.enum(["attached", "orphaned"]),
  content: noteText,
  resolved: z.boolean(),
  deleted: z.boolean(),
  replies: z.array(z.strictObject({ author, content: noteText, createdAt: z.string() }))
});
const chapterNotes = z.strictObject({ revision, items: z.array(thread) });
function validNotes(value, body) {
  const parsed = chapterNotes.safeParse(value);
  if (!parsed.success) return false;
  const ids = /* @__PURE__ */ new Set();
  for (const item of parsed.data.items) {
    if (ids.has(item.id) || !item.quote.trim() || item.end - item.start !== item.quote.length) return false;
    if (item.anchorStatus === "attached" && body !== void 0 && body.slice(item.start, item.end) !== item.quote) return false;
    ids.add(item.id);
  }
  return true;
}
const annotationIndexes = /* @__PURE__ */ new WeakMap();
function annotationSummary(notes) {
  return {
    revision: notes.revision,
    count: notes.items.filter((n) => !n.deleted).length,
    open: notes.items.filter((n) => !n.deleted && !n.resolved).length
  };
}
export {
  annotationIndexes,
  annotationSummary,
  chapterNotes,
  noteText,
  quoteText,
  validNotes
};
