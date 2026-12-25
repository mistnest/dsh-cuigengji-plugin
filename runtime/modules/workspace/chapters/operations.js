import { z } from "zod";
import { defineOperations, read, write, readerQuery } from "../../../platform/tools/definition.js";
import { id, novel, page, query, optionalId, revision } from "../../../platform/tools/query-fields.js";
const manuscriptOperations = [
  ...defineOperations("manuscript", [
    readerQuery("volume.list", "manuscript", "\u8BFB\u53D6\u5377\u76EE\u5F55\u53CA\u987A\u5E8F\u3002", novel),
    write("volume.create"),
    write("volume.update"),
    write("volume.delete"),
    readerQuery("chapter.list", "manuscript", "\u6309\u5377\u548C\u7AE0\u8282\u987A\u5E8F\u5206\u9875\u8BFB\u53D6\u8F7B\u91CF\u76EE\u5F55\uFF0C\u542B\u5377\u540D\u3002includeMeta:true \u9644\u52A0\u54C8\u5E0C\u548C\u65F6\u95F4\u7B49\u5143\u6570\u636E\u3002", { ...novel, volumeId: optionalId, includeMeta: z.boolean().optional(), query, ...page }),
    readerQuery("chapter.search", "manuscript", "\u68C0\u7D22\u5DF2\u4FDD\u5B58\u6B63\u6587\uFF0C\u8FD4\u56DE\u5377\u540D\u3001\u7AE0\u8282 ID\u3001\u7248\u672C\u3001\u504F\u79FB\u548C\u7247\u6BB5\u3002volumeId \u53EF\u9650\u5B9A\u5377\uFF0Cnull \u4EC5\u67E5\u672A\u5206\u5377\u3002", { ...novel, query: z.string().min(1).max(2e3), chapterId: id.optional(), volumeId: optionalId, ...page }),
    write("chapter.create"),
    readerQuery("chapter.get", "manuscript", "\u8BFB\u53D6\u5F53\u524D\u7AE0\u8282\u5168\u6587\u6216\u7247\u6BB5\u3002\u6CBF nextStart \u7EED\u8BFB\u65F6\u5E26\u4E0A expectedRevision\uFF1B\u7248\u672C\u53D8\u5316\u4F1A\u62D2\u7EDD\u62FC\u63A5\u3002offsetUnit \u4E3A UTF-16\u3002", { ...novel, chapterId: id, start: z.number().int().min(0).optional(), maxChars: z.number().int().min(1).max(2e5).optional(), expectedRevision: revision.optional() }),
    write("chapter.update"),
    write("chapter.delete"),
    readerQuery("chapter.history", "manuscript", "\u6309\u7248\u672C\u5347\u5E8F\u5206\u9875\u5217\u51FA\u4FDD\u7559\u7684\u7AE0\u8282\u7248\u672C\u5143\u6570\u636E\uFF0C\u4E0D\u542B\u6B63\u6587\u3002", { ...novel, chapterId: id, ...page }, { tier: "advanced" }),
    readerQuery("chapter.diff", "manuscript", "\u53EA\u8FD4\u56DE\u6B63\u6587\u53D8\u5316\uFF0C\u9ED8\u8BA4\u6BD4\u8F83\u4E0A\u4E00\u4FDD\u7559\u7248\u672C\u4E0E\u5F53\u524D\u7248\u672C\u3002maxChanges \u9650\u5236\u8FD4\u56DE\u7684\u6539\u52A8\u5757\u6570\uFF0C\u9ED8\u8BA4 40\u3002", {
      ...novel,
      chapterId: id,
      fromRevision: revision.optional(),
      toRevision: revision.optional(),
      maxChanges: z.number().int().min(1).max(100).optional()
    }, { tier: "advanced" }),
    write("chapter.restore", { tier: "advanced" })
  ], "cuigengji_project"),
  ...defineOperations("manuscript", [
    write("chapter.move"),
    write("chapter.version.pin"),
    read("chapter.find"),
    write("chapter.replace")
  ])
];
export {
  manuscriptOperations
};
