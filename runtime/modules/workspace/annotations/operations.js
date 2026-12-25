import { z } from "zod";
import { defineOperations, readerQuery, write } from "../../../platform/tools/definition.js";
import { id, novel, page, revision } from "../../../platform/tools/query-fields.js";
import { noteText, quoteText } from "./model.js";
const target = { chapterId: id, annotationId: id, expectedRevision: revision };
const range = { chapterId: id, chapterRevision: revision, start: z.number().int().nonnegative(), end: z.number().int().positive(), quote: quoteText };
const annotationFields = {
  "annotation.create": { ...range, content: noteText },
  "annotation.update": { ...target, content: noteText },
  "annotation.reply": { ...target, content: noteText },
  "annotation.resolve": { ...target, resolved: z.boolean().optional(), chapterRevision: revision.optional() },
  "annotation.reanchor": { ...target, ...range },
  "annotation.delete": { ...target, confirm: z.literal(true) },
  "annotation.restore": target
};
const listFields = { chapterId: id.optional(), status: z.enum(["open", "resolved", "all", "deleted"]).optional(), ...page };
const getFields = { chapterId: id, annotationId: id };
const annotationOperations = defineOperations("annotations", [
  readerQuery("annotation.list", "annotations", "\u8BFB\u53D6\u5DF2\u4FDD\u5B58\u7684\u6B63\u6587\u6279\u6CE8\uFF0C\u6309 chapterId \u548C status (open/resolved/all/deleted) \u7B5B\u9009\uFF0C\u9ED8\u8BA4\u53EA\u5217\u672A\u89E3\u51B3\u9879\u3002\u504F\u79FB\u4E3A UTF-16\uFF0C\u539F\u6587\u5DF2\u53D8\u52A8\u7684\u6279\u6CE8\u987B\u4EBA\u5DE5\u6838\u5BF9\u3002", { ...novel, ...listFields }),
  readerQuery("annotation.get", "annotations", "\u6309 chapterId \u548C annotationId \u67E5\u770B\u539F\u6587\u6458\u5F55\u3001\u6279\u6CE8\u3001\u56DE\u590D\u4E0E\u5F53\u524D\u7248\u672C\u3002", { ...novel, ...getFields }),
  ...Object.keys(annotationFields).map((action) => write(action))
], "cuigengji_project");
export {
  annotationFields,
  annotationOperations,
  getFields,
  listFields
};
