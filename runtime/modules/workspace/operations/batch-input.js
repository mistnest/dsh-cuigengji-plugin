import { z } from "zod";
import { id, revision } from "../../../platform/tools/query-fields.js";
import { annotationFields } from "../annotations/operations.js";
import { fail } from "./records.js";
const name = z.string().min(1).max(80).regex(/^(?!constructor$|prototype$|__proto__$)[\p{L}\p{N}_-]+$/u);
const link = z.strictObject({ $ref: name });
const pointer = z.union([id, link]);
const text = z.string(), opt = text.optional();
const replacement = z.strictObject({ oldText: text.min(1), newText: text });
const patch = replacement.optional();
const position = z.strictObject({ x: z.number(), y: z.number() }).optional();
const common = { novelId: id, requestId: id, reason: opt };
const batchAnnotations = ["annotation.create", "annotation.update", "annotation.resolve"];
function contentWrites(batch, external, reads) {
  const key = batch ? pointer : id, expectedRevision = batch ? revision.optional() : revision;
  const source = z.strictObject({ chapterId: key, revision: expectedRevision });
  const sources = z.array(source).optional();
  const manuscript = !reads || reads.includes("manuscript"), settings = !reads || reads.includes("settings");
  const card = {
    name: opt,
    summary: opt,
    content: opt,
    storyTime: opt,
    aliases: z.array(text).optional(),
    status: z.enum(["active", "stale", "unconfirmed", "retired"]).optional(),
    factType: z.enum(["fact", "belief", "misunderstanding", "unconfirmed", "plan"]).optional(),
    knownBy: z.array(text).optional(),
    dependsOn: z.array(key).optional(),
    ...manuscript ? { sources } : {}
  };
  const edit = { ...card, nodeId: key, expectedRevision, patch };
  const plan = {
    title: opt,
    summary: opt,
    content: opt,
    status: z.enum(["idea", "selected", "written", "dropped"]).optional(),
    pageId: id.nullable().optional(),
    parentId: key.nullable().optional(),
    groupId: id.nullable().optional(),
    ...manuscript ? { chapterRefs: sources } : {},
    ...settings ? { memoryRefs: z.array(key).optional() } : {},
    ...!external ? { position, threads: z.array(text).optional(), scope: z.enum(["long", "phase", "near", "unspecified"]).optional() } : {}
  };
  const edge = { from: key.optional(), to: key.optional(), type: z.enum(["next", "requires", "alternative"]).optional(), label: opt };
  const ops = z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("node.create"), ref: name.optional(), value: z.strictObject({ ...plan, title: text.min(1) }) }),
    z.strictObject({ op: z.literal("node.update"), id: key, expectedRevision, value: z.strictObject(plan) }),
    z.strictObject({ op: z.literal("edge.create"), value: z.strictObject({ ...edge, from: key, to: key }) }),
    z.strictObject({ op: z.literal("edge.update"), id: key, expectedRevision, value: z.strictObject(edge) })
  ]);
  const writes = [];
  const add = (action, module, description, fields) => writes.push({ action, module, description, fields });
  add("chapter.create", "manuscript", "\u65B0\u5EFA\u6B63\u6587\uFF0C\u586B\u6807\u9898\u3001\u6B63\u6587\u53CA requestId\u3002", { title: text.min(1), content: opt, volumeId: id.optional() });
  add("chapter.update", "manuscript", "\u63D0\u4F9B expectedRevision\u3002content\u3001append\u3001patch\u3001patches \u81F3\u591A\u9009\u4E00\u3002patches \u4E2D\u6BCF\u6BB5\u539F\u6587\u987B\u552F\u4E00\u4E14\u4E92\u4E0D\u91CD\u53E0\uFF0C\u6574\u6279\u751F\u6210\u4E00\u4E2A\u7248\u672C\u3002", {
    chapterId: key,
    expectedRevision,
    title: opt,
    content: opt,
    append: opt,
    patch,
    patches: z.array(replacement).min(1).max(50).optional(),
    expectedHash: id.optional()
  });
  add("graph.create", "settings", "\u65B0\u5EFA\u4EBA\u7269\u6216\u4E16\u754C\u8BBE\u5B9A\u5361\uFF0C\u53EF\u7528 groupId \u5F52\u5165\u5DF2\u6709\u6587\u4EF6\u5939\u3002", {
    ...card,
    name: text.min(1),
    type: z.enum(["character_card", "world_entry"]),
    groupId: id.nullable().optional(),
    ...!external ? { pageId: id.nullable().optional(), position } : {}
  });
  add("graph.update", "settings", "\u7528\u5F53\u524D\u7248\u672C\u4FEE\u6539\u539F\u5361\uFF0C\u5C40\u90E8\u4FEE\u6539\u53EF\u7528 patch\uFF0C\u53EF\u7528 groupId \u8C03\u6574\u6587\u4EF6\u5939\u5F52\u5C5E\u3002", { ...edit, groupId: id.nullable().optional() });
  add("graph.updateMany", "settings", "\u4E00\u6B21\u4FEE\u6539\u591A\u5F20\u8BBE\u5B9A\u5361\u3002\u4EFB\u4E00\u7248\u672C\u51B2\u7A81\u4F1A\u53D6\u6D88\u6574\u6279\u3002", { updates: z.array(z.strictObject(edit)).min(1).max(20) });
  add("graph.move", "settings", "\u8C03\u6574\u8BBE\u5B9A\u5361\u6240\u5C5E\u6587\u4EF6\u5939\uFF0CgroupId \u586B\u5DF2\u6709\u6587\u4EF6\u5939 ID \u6216 null\uFF08\u79FB\u56DE\u6839\u76EE\u5F55\uFF09\u3002", {
    groupId: id.nullable(),
    members: z.array(z.strictObject({ id: key, expectedRevision })).min(1).max(200)
  });
  add("edge.create", "settings", "\u65B0\u5EFA\u8BBE\u5B9A\u5173\u7CFB\u3002", { ...card, from: key, to: key });
  add("edge.update", "settings", "\u4FEE\u6539\u8BBE\u5B9A\u5173\u7CFB\u3002", { ...card, from: key.optional(), to: key.optional(), edgeId: key, expectedRevision });
  if (!batch) add("edge.delete", "settings", "\u8F6F\u5220\u9664\u4E00\u6761\u8BBE\u5B9A\u5173\u7CFB\u5E76\u4FDD\u7559\u4E24\u7AEF\u8BBE\u5B9A\u5361\uFF0C\u987B\u63D0\u4F9B expectedRevision \u548C confirm:true\u3002", {
    edgeId: id,
    expectedRevision: revision,
    confirm: z.literal(true)
  });
  add("planning.apply", "planning", "\u65B0\u5EFA\u6216\u4FEE\u6539\u60C5\u8282\u5361\u4E0E\u60C5\u8282\u8FDE\u7EBF\u3002\u4FEE\u6539\u65F6\u9010\u9879\u63D0\u4F9B expectedRevision\u3002", { operations: z.array(ops).min(1).max(100) });
  add("creativeMemory.update", "guidance", "\u6839\u636E\u5DF2\u8BFB\u7248\u672C\u548C contentHash \u4FEE\u6539\u672C\u4E66\u521B\u4F5C\u8BB0\u5FC6\u3002", {
    expectedRevision: z.number().int().nonnegative(),
    expectedHash: id,
    content: opt,
    append: opt,
    patch,
    operations: z.array(z.strictObject({ op: z.enum(["create", "update", "patch", "setEnabled", "move", "delete"]), itemId: id.optional(), expectedItemRevision: revision.optional(), level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(), title: opt, content: opt, enabled: z.boolean().optional(), before: id.nullable().optional(), patch })).optional()
  });
  if (manuscript) for (const action of batch ? batchAnnotations : [...batchAnnotations, "annotation.reply", "annotation.reanchor"]) {
    const fields = annotationFields[action];
    add(action, "annotations", {
      "annotation.create": "\u7ED9\u5DF2\u4FDD\u5B58\u7684\u6B63\u6587\u9009\u533A\u6DFB\u52A0\u6279\u6CE8\uFF0C\u63D0\u4F9B UTF-16 \u8D77\u6B62\u4F4D\u7F6E\u3001quote \u548C chapterRevision\u3002",
      "annotation.update": "\u4FEE\u6539\u6279\u6CE8\uFF0C\u63D0\u4F9B\u5F53\u524D\u6279\u6CE8\u7248\u672C\u3002",
      "annotation.resolve": "\u6807\u8BB0\u5DF2\u89E3\u51B3\uFF0Cresolved:false \u53EF\u91CD\u65B0\u6253\u5F00\u3002",
      "annotation.reply": "\u56DE\u590D\u73B0\u6709\u6279\u6CE8\u3002",
      "annotation.reanchor": "\u5C06\u6279\u6CE8\u91CD\u65B0\u5B9A\u4F4D\u5230\u6307\u5B9A\u9009\u533A\u3002"
    }[action], {
      ...fields,
      chapterId: key,
      ..."annotationId" in fields ? { annotationId: key, expectedRevision } : {},
      ...batch && action === "annotation.create" ? { chapterRevision: revision.optional() } : {}
    });
  }
  return writes;
}
function batchSchema(writes, external) {
  const variants = writes.map((spec) => z.strictObject({
    action: z.literal(spec.action),
    ref: name.optional(),
    args: z.strictObject({ ...spec.fields, reason: opt })
  }));
  if (!variants.length) throw new Error("\u5408\u5199\u9700\u8981\u81F3\u5C11\u4E00\u9879\u5199\u6743\u9650");
  return z.strictObject({
    ...common,
    novelId: external ? id : id.optional(),
    items: z.array(z.discriminatedUnion("action", [variants[0], ...variants.slice(1)])).min(1).max(20)
  });
}
const internal = batchSchema(contentWrites(true, false), false);
function parseBatch(input) {
  if (Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024) fail("BATCH_TOO_LARGE", "\u5408\u5199\u8BF7\u6C42\u4E0D\u80FD\u8D85\u8FC7 1 MiB");
  const result = internal.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0], index = issue.path[0] === "items" ? issue.path[1] : void 0;
    const item = typeof index === "number" ? input.items[index] : void 0;
    throw Object.assign(new Error((issue.path.join(".") || "args") + " " + issue.message), {
      code: "INVALID_INPUT",
      details: { index, action: item?.action, ref: item?.ref }
    });
  }
  const items = result.data.items;
  if (items.reduce((n, i) => n + (i.args.updates?.length ?? i.args.operations?.length ?? i.args.members?.length ?? 1), 0) > 100)
    fail("BATCH_TOO_LARGE", "\u5C55\u5F00\u540E\u7684\u5199\u5165\u4E0D\u80FD\u8D85\u8FC7 100 \u9879");
  return items;
}
export {
  batchSchema,
  contentWrites,
  parseBatch
};
