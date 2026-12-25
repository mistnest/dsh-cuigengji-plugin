import { errorInfo } from "../../../platform/errors.js";
import { batchChapterVersions } from "../chapters/metadata.js";
import { executeTrackedOperation } from "../activity/activity.js";
import { parseBatch } from "./batch-input.js";
import { fail, hash } from "./records.js";
function batchSignature(value) {
  return hash(JSON.stringify(value, (_key, v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
}
function resolve(item, refs) {
  const { action, args: a } = item;
  const target = (value, kind) => {
    const found = refs.get(value.$ref);
    if (!found || found.kind !== kind) fail("INVALID_REFERENCE", "\u5F15\u7528\u4E0D\u5B58\u5728\u3001\u7C7B\u578B\u4E0D\u7B26\u6216\u6307\u5411\u540E\u7EED\u64CD\u4F5C\uFF1A" + value.$ref);
    return found;
  };
  const field = (row, key, kind, version) => {
    const value = row[key];
    if (value && typeof value === "object") {
      const found = target(value, kind);
      row[key] = found.id;
      if (version) row[version] ??= found.revision;
    }
    if (version && row[version] === void 0) fail("REVISION_REQUIRED", "\u8BF7\u63D0\u4F9B " + version + " \u6216\u5F15\u7528\u672C\u6279\u524D\u5E8F\u7ED3\u679C");
  };
  const list = (row, key, kind) => {
    if (row[key]) row[key] = row[key].map((v) => typeof v === "string" ? v : target(v, kind).id);
  };
  const sources = (row) => {
    for (const src of row.sources ?? row.chapterRefs ?? []) field(src, "chapterId", "chapter", "revision");
    list(row, "dependsOn", "graph");
    list(row, "memoryRefs", "graph");
  };
  if (action === "chapter.update") field(a, "chapterId", "chapter", "expectedRevision");
  if (action === "graph.move") for (const member of a.members) field(member, "id", "graph", "expectedRevision");
  else if (action.startsWith("graph.")) for (const edit of a.updates ?? [a]) {
    if (action !== "graph.create") field(edit, "nodeId", "graph", "expectedRevision");
    sources(edit);
  }
  if (action.startsWith("edge.")) {
    if (action === "edge.update") field(a, "edgeId", "edge", "expectedRevision");
    field(a, "from", "graph");
    field(a, "to", "graph");
    sources(a);
  }
  if (action === "planning.apply") for (const op of a.operations) {
    if (op.op.endsWith(".update")) field(op, "id", op.op === "node.update" ? "planning" : "planEdge", "expectedRevision");
    for (const k of ["parentId", "from", "to"]) field(op.value, k, "planning");
    sources(op.value);
  }
  if (action.startsWith("annotation.")) {
    field(a, "chapterId", "chapter", action === "annotation.create" ? "chapterRevision" : void 0);
    if (action !== "annotation.create") field(a, "annotationId", "annotation", "expectedRevision");
  }
  return a;
}
function summary(action, result) {
  if (action === "planning.apply") {
    const { changed, mapping, transactionId, sequence } = result;
    return { changed, mapping, transactionId, sequence, ...changed.length === 1 ? { id: changed[0].id, revision: changed[0].revision } : {} };
  }
  if (action === "graph.updateMany") return { items: result.items.map(({ id, revision, changed }) => ({ id, revision, changed })) };
  if (action === "graph.move" && Array.isArray(result)) return { items: result.map(({ id, revision, groupId }) => ({ id, revision, groupId })) };
  const fields = ["id", "revision", "contentHash", "changed", "chapterId", "resolved", "anchorStatus"];
  return Object.fromEntries(fields.filter((key) => result[key] !== void 0).map((key) => [key, result[key]]));
}
async function commitBatch(state, novelId, input, actor, run) {
  const items = parseBatch(input), novel = state.novels[novelId], refs = /* @__PURE__ */ new Map(), results = [];
  const protectedVersions = /* @__PURE__ */ new Set();
  for (const { args } of items) for (const row of [args, ...args.updates ?? [], ...(args.operations ?? []).map((op) => op.value)])
    for (const source of row.sources ?? row.chapterRefs ?? []) if (typeof source.chapterId === "string") protectedVersions.add(JSON.stringify([source.chapterId, source.revision]));
  batchChapterVersions.set(novel, protectedVersions);
  try {
    for (const [index, item] of items.entries()) {
      const { action, ref } = item;
      try {
        if (ref && refs.has(ref)) fail("INVALID_REFERENCE", "\u5F15\u7528\u540D\u91CD\u590D\uFF1A" + ref);
        const args = { ...resolve(item, refs), novelId, requestId: hash(JSON.stringify(["commitBatch-v1", input.requestId, index, action])) };
        const raw = await executeTrackedOperation(state, novelId, action, args, actor, () => run(action, args));
        const meta = summary(action, raw);
        if (ref) {
          if (!meta.id) fail("INVALID_REFERENCE", "\u53EA\u6709\u8FD4\u56DE\u5355\u4E2A\u5BF9\u8C61\u7684\u64CD\u4F5C\u624D\u80FD\u547D\u540D\u5F15\u7528");
          const kind = action === "planning.apply" && meta.changed[0].collection === "edges" ? "planEdge" : action.split(".")[0];
          refs.set(ref, { kind, id: meta.id, revision: meta.revision });
          if (kind === "chapter") protectedVersions.add(JSON.stringify([meta.id, meta.revision]));
        }
        results.push({ action, ...ref ? { ref } : {}, ...meta });
      } catch (error) {
        const { code, message, details } = errorInfo(error);
        throw Object.assign(new Error("\u5408\u5199\u7B2C " + (index + 1) + " \u9879 " + action + " \u5931\u8D25\uFF0C\u6574\u6279\u672A\u4FDD\u5B58\u3002" + message), {
          code,
          details: { ...details, index, action, ...ref ? { ref } : {} }
        });
      }
    }
    const receipt = { novelId, items: results };
    if (Buffer.byteLength(JSON.stringify(receipt)) > 65536) fail("BATCH_TOO_LARGE", "\u5408\u5199\u56DE\u6267\u8D85\u8FC7 64 KiB\uFF0C\u8BF7\u62C6\u5206\u540E\u63D0\u4EA4");
    return receipt;
  } finally {
    batchChapterVersions.delete(novel);
  }
}
export {
  batchSignature,
  commitBatch
};
