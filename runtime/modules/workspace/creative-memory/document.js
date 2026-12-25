import { randomUUID } from "node:crypto";
import { cas, fail, hash, now, text, touch } from "../operations/records.js";
import {
  effectiveText,
  estimateTokens,
  fromPreset,
  markdown,
  memoryBudgetMessage,
  memoryLimit,
  memoryReminderFor,
  splitMarkdown
} from "./model.js";
function validateSection(item) {
  if (item.level !== void 0 && ![1, 2, 3].includes(item.level)) fail("INVALID_INPUT", "\u6807\u9898\u5C42\u7EA7\u5FC5\u987B\u4E3A 1\u30012 \u6216 3");
  if (!item.title.trim() && !item.content.trim()) fail("INVALID_INPUT", "\u5C0F\u8282\u6807\u9898\u548C\u6B63\u6587\u4E0D\u80FD\u540C\u65F6\u4E3A\u7A7A");
}
function validateCollection(doc) {
  const ids = /* @__PURE__ */ new Set();
  if (doc?.schemaVersion !== 1 || !Number.isSafeInteger(doc.revision) || doc.revision < 1 || !Array.isArray(doc.items) || doc.items.length > 2e3 || !/^([a-f0-9]{64})$/.test(doc.projectionHash) || doc.items.some((i) => {
    if (!i || typeof i.id !== "string" || !i.id.trim() || ids.has(i.id) || typeof i.title !== "string" || /[\r\n]/.test(i.title) || i.legacyTemplate !== void 0 && typeof i.legacyTemplate !== "boolean" || typeof i.content !== "string" || !i.content.trim() && !i.title.trim() || i.level !== void 0 && ![1, 2, 3].includes(i.level) || typeof i.enabled !== "boolean" || !Number.isSafeInteger(i.revision) || i.revision < 1 || typeof i.source?.kind !== "string" || typeof i.createdAt !== "string" || typeof i.updatedAt !== "string") return true;
    ids.add(i.id);
    return false;
  })) fail("INVALID_BACKUP", "\u521B\u4F5C\u8BB0\u5FC6\u683C\u5F0F\u65E0\u6548\u6216 ID \u91CD\u590D");
}
function memoryItems(novel) {
  if (novel.memoryCollection) {
    validateCollection(novel.memoryCollection);
    return novel.memoryCollection.items;
  }
  const md = typeof novel.creativeMemory === "string";
  const date = novel.createdAt || "1970-01-01T00:00:00.000Z";
  const rows = md ? splitMarkdown(novel.creativeMemory) : novel.preset?.blocks ? fromPreset(novel.preset) : [];
  return rows.map((row, index) => {
    const source = "source" in row ? row.source : { kind: "markdown" };
    return {
      id: hash(JSON.stringify([novel.id, source, index])).slice(0, 32),
      title: row.title,
      content: row.content,
      ..."level" in row ? { level: row.level } : {},
      enabled: row.enabled,
      revision: 1,
      createdAt: date,
      updatedAt: date,
      source,
      ...md ? {} : { legacyTemplate: true }
    };
  });
}
function memoryText(novel) {
  if (novel.memoryCollection) {
    const items = memoryItems(novel);
    if (typeof novel.creativeMemory === "string" && hash(novel.creativeMemory) === novel.memoryCollection.projectionHash) return novel.creativeMemory;
    return markdown(items);
  }
  return typeof novel.creativeMemory === "string" ? novel.creativeMemory : markdown(memoryItems(novel));
}
function metadata(novel) {
  const doc = novel.memoryCollection;
  const source = doc ? "structured" : typeof novel.creativeMemory === "string" ? "markdown" : novel.preset ? "preset" : "empty";
  const revision = doc?.revision ?? novel.creativeMemoryRevision ?? (source === "preset" ? novel.preset.revision : 0);
  const projection = novel.creativeMemory ?? "";
  const projectionConflict = Boolean(doc && typeof novel.creativeMemory === "string" && doc.projectionHash !== hash(projection));
  const contentHash = doc ? hash(JSON.stringify([doc, projectionConflict ? hash(projection) : doc.projectionHash])) : source === "preset" ? hash(JSON.stringify(novel.preset)) : hash(projection);
  return { novelId: novel.id, source, revision, contentHash, projectionConflict };
}
function resolveEffectiveCreativeMemory(novel, render, limit = memoryLimit) {
  const meta = metadata(novel), items = memoryItems(novel);
  const active = items.filter((i) => i.enabled);
  const candidate = effectiveText(active, render);
  const estimatedTokens = estimateTokens(candidate), reminderTokens = memoryReminderFor(limit);
  const overBudget = limit > 0 && estimatedTokens > limit;
  const value = overBudget ? "" : candidate;
  const warnings = overBudget ? [memoryBudgetMessage(limit)] : reminderTokens > 0 && estimatedTokens > reminderTokens ? ["\u8BB0\u5FC6\u504F\u957F\uFF0C\u5EFA\u8BAE\u7CBE\u7B80\u6216\u5173\u95ED\u6682\u4E0D\u9700\u8981\u7684\u8BB0\u5FC6"] : [];
  if (meta.projectionConflict) warnings.push("memory.md \u6709\u5916\u90E8\u4FEE\u6539\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6\u3002\u8BF7\u5148\u6838\u5BF9\u5DEE\u5F02\u3002");
  return {
    ...meta,
    text: value,
    effectiveHash: hash(value),
    estimatedTokens,
    tokenLimit: limit,
    reminderTokens,
    overBudget,
    warnings,
    included: overBudget ? [] : active.map((i) => ({ id: i.id, title: i.title, summary: i.title ? "" : Array.from(i.content.trim().split(/(?<=[。！？!?])|[\r\n]/, 1)[0]).slice(0, 28).join(""), chars: i.content.length })),
    excluded: items.filter((i) => !i.enabled || overBudget).map((i) => ({ id: i.id, reason: i.enabled ? "budget" : "disabled" }))
  };
}
function memoryRead(novel, args = {}, limit = memoryLimit) {
  const meta = metadata(novel);
  if (args.expectedHash !== void 0 && args.expectedHash !== meta.contentHash) fail("CONFLICT", "\u521B\u4F5C\u8BB0\u5FC6\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u76EE\u5F55");
  if (args.view === "effective") return resolveEffectiveCreativeMemory(novel, void 0, limit);
  const items = memoryItems(novel);
  if (args.view === "item") {
    const item = items.find((i) => i.id === text(args.itemId, "itemId"));
    if (!item) fail("NOT_FOUND", "\u8FD9\u6761\u8BB0\u5FC6\u5DF2\u4E0D\u5B58\u5728");
    return { ...meta, item, content: item.content, title: item.title, id: item.id };
  }
  const query = text(args.query ?? "", "query", true).trim().toLowerCase();
  if (args.view === "list") return { ...meta, items: items.filter((i) => (i.title + "\n" + i.content).toLowerCase().includes(query)).map(({ id, title, level, enabled, revision }) => ({ id, title, ...level ? { level } : {}, enabled, revision })) };
  const content = memoryText(novel);
  if (args.view === "full") return {
    ...meta,
    items,
    content,
    effective: resolveEffectiveCreativeMemory(novel, void 0, limit),
    ...meta.projectionConflict ? { externalMarkdown: novel.creativeMemory ?? "" } : {}
  };
  if (args.view !== void 0) fail("INVALID_INPUT", "\u672A\u77E5\u7684\u521B\u4F5C\u8BB0\u5FC6\u89C6\u56FE");
  if (args.full === true) return { ...meta, content, legacy: meta.source === "preset" && !!novel.preset.enabled };
  const sections = splitMarkdown(content);
  if (args.section !== void 0) {
    const part = sections[args.section];
    if (!Number.isSafeInteger(args.section) || !part) fail("NOT_FOUND", "\u8FD9\u4E00\u6BB5\u521B\u4F5C\u8BB0\u5FC6\u4E0D\u5B58\u5728\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u76EE\u5F55");
    return { ...meta, title: part.title || "\u521B\u4F5C\u8BB0\u5FC6", content: part.raw };
  }
  return { ...meta, headings: sections.flatMap((p, section) => p.raw.toLowerCase().includes(query) ? [{ section, title: p.title || (sections.length === 1 ? "\u521B\u4F5C\u8BB0\u5FC6" : "\u5F00\u5934") }] : []) };
}
function replaceUnique(value, patch) {
  const old = text(patch?.oldText, "patch.oldText"), replacement = text(patch?.newText, "patch.newText", true);
  const at = value.indexOf(old);
  if (at < 0 || value.indexOf(old, at + 1) >= 0) fail("CONFLICT", "\u5F85\u66FF\u6362\u539F\u6587\u672A\u552F\u4E00\u547D\u4E2D\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6\u8BE5\u6761\u8BB0\u5FC6");
  return value.slice(0, at) + replacement + value.slice(at + old.length);
}
function create(input, kind) {
  const date = now();
  if (input.enabled !== void 0 && typeof input.enabled !== "boolean") fail("INVALID_INPUT", "\u542F\u7528\u72B6\u6001\u5FC5\u987B\u4E3A\u5E03\u5C14\u503C");
  const fields = {
    title: text(input.title ?? "", "title", true).trim(),
    content: text(input.content ?? "", "content", true),
    ...input.level !== void 0 ? { level: input.level } : {}
  };
  validateSection(fields);
  return {
    id: randomUUID(),
    ...fields,
    enabled: input.enabled ?? true,
    createdAt: date,
    updatedAt: date,
    revision: 1,
    source: { kind }
  };
}
function saveCollection(novel, items, revision, projection = markdown(items), limit = memoryLimit) {
  const doc = { schemaVersion: 1, revision, items, projectionHash: hash(projection) };
  validateCollection(doc);
  if (limit > 0 && estimateTokens(effectiveText(items)) > limit) fail("MEMORY_BUDGET", memoryBudgetMessage(limit));
  novel.memoryCollection = doc;
  novel.creativeMemory = projection;
  novel.creativeMemoryRevision = revision;
}
function applyOperations(items, operations, human) {
  if (!Array.isArray(operations) || !operations.length || operations.length > (human ? 8e3 : 2e3)) fail("INVALID_INPUT", "\u8BB0\u5FC6\u64CD\u4F5C\u4E3A\u7A7A\u6216\u8D85\u51FA\u6570\u91CF\u9650\u5236");
  const insert = (item, before) => {
    const at = before == null ? items.length : items.findIndex((i) => i.id === before);
    if (at < 0) fail("CONFLICT", "\u6392\u5E8F\u76EE\u6807\u5DF2\u7ECF\u53D8\u5316");
    items.splice(at, 0, item);
  };
  for (const op of operations) {
    if (op?.op === "create") {
      const created = create(op, human ? "author" : "agent");
      if (human && op.source?.kind === "legacy-preset") {
        created.source = { kind: "legacy-preset", identifier: String(op.source.identifier ?? "") };
        if (op.legacyTemplate === true) created.legacyTemplate = true;
      }
      if (human && op.restore) {
        if (items.some((i) => i.id === op.restore.id)) fail("CONFLICT", "\u8FD9\u6761\u8BB0\u5FC6\u5DF2\u7ECF\u6062\u590D");
        created.id = text(op.restore.id, "id");
        created.source = op.restore.source;
        if (op.restore.legacyTemplate === true) created.legacyTemplate = true;
        created.createdAt = op.restore.createdAt;
        created.revision = op.restore.revision + 1;
      }
      insert(created, op.before);
      continue;
    }
    const at = items.findIndex((i) => i.id === op?.itemId), item = items[at];
    if (!item) fail("CONFLICT", "\u76EE\u6807\u8BB0\u5FC6\u5DF2\u5220\u9664\u6216\u79FB\u52A8\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6");
    if (op.expectedItemRevision !== void 0 && op.expectedItemRevision !== item.revision) fail("CONFLICT", "\u8FD9\u6761\u8BB0\u5FC6\u5DF2\u66F4\u65B0");
    if (op.op === "delete") {
      if (!human) fail("HUMAN_REQUIRED", "\u5220\u9664\u8BB0\u5FC6\u9700\u8981\u4F5C\u8005\u5728\u5DE5\u4F5C\u53F0\u786E\u8BA4");
      items.splice(at, 1);
    } else if (op.op === "move") {
      if (op.before === void 0) fail("INVALID_INPUT", "\u8BF7\u6307\u5B9A before\uFF0C\u79FB\u81F3\u672B\u5C3E\u65F6\u4F20 null");
      if (op.before !== item.id) {
        items.splice(at, 1);
        insert(item, op.before);
      }
    } else {
      const previous = { ...item };
      if (op.op === "setEnabled") {
        if (!human) fail("HUMAN_REQUIRED", "\u542F\u505C\u5DF2\u6709\u8BB0\u5FC6\u9700\u8981\u4F5C\u8005\u5728\u5DE5\u4F5C\u53F0\u786E\u8BA4");
        if (typeof op.enabled !== "boolean") fail("INVALID_INPUT", "\u8BF7\u63D0\u4F9B\u542F\u7528\u72B6\u6001");
        item.enabled = op.enabled;
      } else if (op.op === "update" || op.op === "patch") {
        if (op.enabled !== void 0 || op.content !== void 0 && op.patch !== void 0) fail("INVALID_INPUT", "\u8BF7\u5206\u522B\u63D0\u4EA4\u4FEE\u6539\u548C\u542F\u505C\u64CD\u4F5C");
        if (op.level !== void 0) item.level = op.level;
        if (op.title !== void 0) item.title = text(op.title, "title", true).trim();
        if (op.op === "patch" || op.patch) item.content = text(replaceUnique(item.content, op.patch), "content", true);
        else if (op.content !== void 0) item.content = text(op.content, "content", true);
        validateSection(item);
      } else fail("INVALID_INPUT", "\u672A\u77E5\u7684\u8BB0\u5FC6\u64CD\u4F5C");
      if (item.level !== previous.level || item.content !== previous.content || item.title !== previous.title || item.enabled !== previous.enabled) touch(item);
    }
  }
}
function memoryUpdate(novel, args, actor = {}, limit = memoryLimit) {
  const meta = metadata(novel), human = actor.kind === "human";
  if (typeof args.expectedHash !== "string") fail("REVISION_REQUIRED", "\u8BF7\u5148\u8BFB\u53D6\u521B\u4F5C\u8BB0\u5FC6\uFF0C\u63D0\u4F9B expectedRevision \u548C expectedHash");
  cas(meta, args);
  text(args.requestId, "requestId");
  if (meta.projectionConflict && !(human && args.resolveProjection === true)) fail("CONFLICT", "memory.md \u5DF2\u88AB\u5916\u90E8\u4FEE\u6539\uFF0C\u8BF7\u6838\u5BF9\u5DEE\u5F02\u540E\u4FDD\u5B58");
  if ([args.content, args.append, args.patch, args.operations, args.importItems].filter((v) => v !== void 0).length !== 1)
    fail("INVALID_INPUT", "\u6BCF\u6B21\u8BF7\u9009\u62E9\u4E00\u79CD\u8BB0\u5FC6\u4FEE\u6539\u65B9\u5F0F");
  let items = structuredClone(memoryItems(novel));
  const original = JSON.stringify(items);
  let projection;
  if (args.operations !== void 0) {
    if (!human) text(args.reason, "reason");
    applyOperations(items, args.operations, human);
  } else if (args.importItems !== void 0) {
    if (!human) fail("HUMAN_REQUIRED", "\u8BF7\u7531\u4F5C\u8005\u786E\u8BA4\u5BFC\u5165");
    if (!Array.isArray(args.importItems) || !["append", "replace"].includes(args.policy)) fail("INVALID_INPUT", "\u8BF7\u6307\u5B9A\u5BFC\u5165\u5185\u5BB9\u548C\u65B9\u5F0F");
    const incoming = args.importItems.map((i) => {
      const original2 = items.find((entry) => entry.id === i.id);
      if (args.policy === "replace" && original2 && original2.content === i.content && original2.title === i.title && (original2.level ?? 2) === (i.level ?? 2)) {
        const restored = { ...original2, enabled: i.enabled };
        if (original2.enabled !== restored.enabled) touch(restored);
        return restored;
      }
      const item = create(i, "import");
      if (i.source?.kind === "legacy-preset") {
        item.source = { kind: "legacy-preset", identifier: String(i.source.identifier ?? "") };
        if (i.legacyTemplate === true) item.legacyTemplate = true;
      }
      return item;
    });
    items = args.policy === "append" ? [...items, ...incoming] : incoming;
  } else if (args.append !== void 0) {
    const addition = text(args.append, "append");
    for (const part of splitMarkdown(addition)) items.push(create(part, human ? "author" : "agent"));
    const current = memoryText(novel);
    projection = current ? current + (current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n") + addition : addition;
  } else if (args.patch !== void 0) {
    const old = text(args.patch?.oldText, "patch.oldText");
    const matches = items.filter((i) => i.enabled && i.content.includes(old));
    if (matches.length !== 1) fail("CONFLICT", "\u539F\u6587\u672A\u552F\u4E00\u547D\u4E2D\uFF0C\u8BF7\u6309\u8BB0\u5FC6 ID \u4FEE\u6539");
    const item = matches[0], next = text(replaceUnique(item.content, args.patch), "content", true);
    validateSection({ ...item, content: next });
    if (next !== item.content) {
      item.content = next;
      touch(item);
    }
  } else {
    if (!human) fail("HUMAN_REQUIRED", "AI \u4E0D\u80FD\u66FF\u6362\u6216\u6E05\u7A7A\u6574\u672C\u521B\u4F5C\u8BB0\u5FC6");
    projection = text(args.content, "content", true);
    items = splitMarkdown(projection).map((p) => create(p, "markdown"));
    if (projection.trim()) items.push(...memoryItems(novel).filter((i) => !i.enabled));
  }
  const changed = meta.projectionConflict || JSON.stringify(items) !== original || meta.source === "preset" || projection !== void 0 && projection !== memoryText(novel);
  if (changed) {
    saveCollection(novel, items, meta.revision + 1, projection, limit);
    touch(novel);
  }
  const effective = resolveEffectiveCreativeMemory(novel, void 0, limit);
  return { ...metadata(novel), changed, effectiveHash: effective.effectiveHash };
}
export {
  memoryItems,
  memoryRead,
  memoryText,
  memoryUpdate,
  resolveEffectiveCreativeMemory,
  saveCollection,
  validateCollection
};
