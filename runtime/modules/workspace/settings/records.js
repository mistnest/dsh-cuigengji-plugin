import { defaultHistoryPolicy, saveVersion } from "../cleanup/policy.js";
import { memoryVersionFields } from "./rules/history.js";
import { clone, fail, get, hash, now, source, text } from "../operations/records.js";
const settingKinds = /* @__PURE__ */ new Set(["world_book", "world_entry", "character_card"]);
function memoryVersion(node, actor, reason) {
  const snapshot = Object.fromEntries(
    memoryVersionFields.filter((field) => node[field] !== void 0).map((field) => [field, clone(node[field])])
  );
  return {
    revision: node.revision,
    ...snapshot,
    contentHash: hash(node.content || ""),
    timestamp: now(),
    actor: source(actor),
    reason: reason || ""
  };
}
function ensureMemoryVersions(node, actor, reason = "\u542F\u7528\u8BBE\u5B9A\u5386\u53F2") {
  if (!Array.isArray(node.versions) || !node.versions.length || typeof node.versions.at(-1)?.content !== "string")
    node.versions = [memoryVersion(node, actor, reason)];
}
function appendMemoryVersion(node, actor, reason, policy = defaultHistoryPolicy) {
  ensureMemoryVersions(node, actor, reason);
  if (node.versions.at(-1)?.revision !== node.revision)
    node.versions = saveVersion(node.versions, memoryVersion(node, actor, reason), policy);
}
function memoryResult(node) {
  const { versions, ...result } = node;
  return result;
}
function agentMemoryResult(node) {
  const { versions, factType, knownBy, dependsOn, ...result } = node;
  return result;
}
function agentEdgeResult(edge) {
  const { summary, status, factType, storyTime, aliases, knownBy, dependsOn, sources: sources2, ...result } = edge;
  return result;
}
function sources(novel, values = []) {
  if (!Array.isArray(values)) fail("INVALID_INPUT", "sources \u5FC5\u987B\u662F\u6570\u7EC4");
  return values.map((s) => {
    const ch = get(novel.chapters, s.chapterId, "\u6765\u6E90\u7AE0\u8282");
    if (!Number.isSafeInteger(s.revision) || !ch.versions.some((v) => v.revision === s.revision))
      fail("INVALID_INPUT", "\u6765\u6E90\u5FC5\u987B\u6307\u5B9A\u5B58\u5728\u7684\u7AE0\u8282\u7248\u672C");
    return { chapterId: ch.id, revision: s.revision };
  });
}
function nodePosition(args) {
  if (args.position === void 0) return {};
  const p = args.position;
  if (p === null) return { position: null };
  if (!p || Array.isArray(p) || typeof p !== "object" || !Number.isFinite(p.x) || !Number.isFinite(p.y))
    fail("INVALID_INPUT", "position \u5FC5\u987B\u662F\u6709\u9650\u5750\u6807\u6216 null");
  return { position: { x: p.x, y: p.y } };
}
function memoryFields(args, novel, creating = false, optionalName = false) {
  const result = {};
  for (const field of ["name", "summary", "content", "storyTime"]) {
    if (args[field] !== void 0) result[field] = text(args[field], field, field !== "name" || optionalName);
    else if (creating) result[field] = field === "name" && !optionalName ? text(args[field], field) : "";
  }
  for (const [field, allowed, fallback] of [
    ["status", ["active", "stale", "unconfirmed", "retired"], "active"],
    ["factType", ["fact", "belief", "misunderstanding", "unconfirmed", "plan"], "fact"]
  ]) {
    if (args[field] !== void 0 && !allowed.includes(args[field])) fail("INVALID_INPUT", `${field}\u65E0\u6548`);
    if (args[field] !== void 0 || creating) result[field] = args[field] ?? fallback;
  }
  if (args.sources !== void 0 || creating) result.sources = sources(novel, args.sources);
  for (const field of ["aliases", "knownBy", "dependsOn"]) {
    if (args[field] !== void 0 || creating) {
      const value = args[field] ?? [];
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string"))
        fail("INVALID_INPUT", `${field}\u5FC5\u987B\u662F\u6587\u672C\u6570\u7EC4`);
      if (field === "dependsOn") for (const id of value) get(novel.nodes, id, "\u4F9D\u8D56\u8282\u70B9");
      result[field] = value;
    }
  }
  return result;
}
export {
  agentEdgeResult,
  agentMemoryResult,
  appendMemoryVersion,
  ensureMemoryVersions,
  memoryFields,
  memoryResult,
  memoryVersion,
  nodePosition,
  settingKinds
};
