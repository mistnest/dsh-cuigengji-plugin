import { randomUUID } from "node:crypto";
import { ensurePlanning } from "../planning/rules/model.js";
import { validatePreset } from "../presets/index.js";
import { memoryText, memoryItems, saveCollection, resolveEffectiveCreativeMemory } from "../creative-memory/document.js";
import { copy, fail, newNovel, own } from "./model.js";
import { directoryKey, orderedDirectory } from "../cards/directory/order.js";
const idMap = (map = {}) => new Map(Object.keys(map).map((id) => [id, randomUUID()]));
const remap = (map, id) => id ? map.get(id) ?? null : null;
const maxOrder = (items) => items.reduce((max, item) => Math.max(max, item.order), -1);
function uniqueName(name, items) {
  const names = new Set(items.map((i) => i.name));
  if (!names.has(name)) return name;
  let candidate = name + " \xB7 \u5BFC\u5165", index = 2;
  while (names.has(candidate)) candidate = `${name} \xB7 \u5BFC\u5165 ${index++}`;
  return candidate;
}
function extractCreativeMemory(source) {
  return memoryText(source);
}
function mergeCreativeMemory(target, source, policy, memoryLimit) {
  const incoming = memoryItems(source);
  if (!incoming.length) fail("\u6587\u4EF6\u4E2D\u6CA1\u6709\u53EF\u5BFC\u5165\u7684\u521B\u4F5C\u8BB0\u5FC6");
  const previous = resolveEffectiveCreativeMemory(target, void 0, memoryLimit);
  if (previous.projectionConflict) fail("memory.md \u5B58\u5728\u5916\u90E8\u4FEE\u6539\uFF0C\u8BF7\u5148\u6838\u5BF9");
  const items = policy === "append" ? memoryItems(target) : [];
  const used = new Set(items.map((i) => i.id));
  for (const item of incoming) {
    const id = used.has(item.id) ? randomUUID() : item.id;
    items.push({ ...copy(item), id });
    used.add(id);
  }
  saveCollection(target, items, previous.revision + 1, void 0, memoryLimit);
}
function copyInto(source, target, options, memoryLimit) {
  const n = copy(source), time = (/* @__PURE__ */ new Date()).toISOString();
  if (options.intent === "creativeMemory") {
    mergeCreativeMemory(target, n, options.presetPolicy || "append", memoryLimit);
    target.revision++;
    target.updatedAt = time;
    return;
  }
  const copyImages = (kind, ids) => {
    for (const [key, gallery] of Object.entries(n.cardImages || {})) {
      if (!key.startsWith(kind + ":")) continue;
      const id = ids.get(key.slice(kind.length + 1));
      if (id) {
        target.cardImages ??= {};
        target.cardImages[kind + ":" + id] = copy(gallery);
      }
    }
  };
  const volumeIds = idMap(n.volumes), chapterIds = idMap(n.chapters), nodeIds = idMap(n.nodes), edgeIds = idMap(n.edges), groupIds = idMap(n.memoryGroups);
  const memoryPageIds = idMap(n.memoryPages);
  if (Object.keys(n.memoryPages || {}).length) {
    target.memoryPages ??= {};
    for (const p of Object.values(n.memoryPages)) {
      const id = memoryPageIds.get(p.id);
      target.memoryPages[id] = { ...copy(p), id, name: uniqueName(p.name, Object.values(target.memoryPages)), updatedAt: time };
    }
  }
  let volumeOrder = maxOrder(Object.values(target.volumes)) + 1;
  for (const v of Object.values(n.volumes).sort((a, b) => a.order - b.order)) {
    const id = volumeIds.get(v.id);
    target.volumes[id] = { ...copy(v), id, order: volumeOrder++, updatedAt: time };
  }
  const nextOrders = /* @__PURE__ */ new Map();
  for (const c of Object.values(n.chapters).sort((a, b) => a.order - b.order)) {
    const id = chapterIds.get(c.id), volumeId = remap(volumeIds, c.volumeId);
    const order = nextOrders.get(volumeId) ?? maxOrder(Object.values(target.chapters).filter((ch) => ch.volumeId === volumeId)) + 1;
    nextOrders.set(volumeId, order + 1);
    target.chapters[id] = {
      ...copy(c),
      id,
      volumeId,
      order,
      updatedAt: time,
      versions: c.versions.map((v) => ({ ...copy(v), volumeId: remap(volumeIds, v.volumeId), order, actor: { kind: "human", sessionId: null } }))
    };
  }
  for (const [oldId, notes] of Object.entries(n.annotations ?? {})) {
    const chapterId = chapterIds.get(oldId);
    if (chapterId) (target.annotations ??= {})[chapterId] = copy(notes);
  }
  const groups = Object.values(n.memoryGroups || {});
  if (groups.length) target.memoryGroups ??= {};
  for (const g of groups) {
    const id = groupIds.get(g.id), parentId = remap(groupIds, g.parentId), pageId = remap(memoryPageIds, g.pageId);
    target.memoryGroups[id] = { ...copy(g), id, parentId, pageId, name: uniqueName(g.name, Object.values(target.memoryGroups).filter((other) => (other.parentId ?? null) === parentId && (other.pageId ?? null) === pageId)), updatedAt: time };
  }
  const references = (m) => ({
    sources: m.sources.flatMap((ref) => {
      const chapterId = chapterIds.get(ref.chapterId);
      return chapterId ? [{ ...ref, chapterId }] : [];
    }),
    dependsOn: m.dependsOn.flatMap((id) => {
      const mapped = nodeIds.get(id);
      return mapped ? [mapped] : [];
    }),
    knownBy: m.knownBy.map((id) => nodeIds.get(id) ?? id)
  });
  for (const m of Object.values(n.nodes)) {
    const id = nodeIds.get(m.id);
    target.nodes[id] = {
      ...copy(m),
      id,
      groupId: remap(groupIds, m.groupId),
      pageId: remap(memoryPageIds, m.pageId),
      ...references(m),
      status: m.status === "retired" ? "retired" : "unconfirmed",
      factType: "unconfirmed",
      updatedAt: time
    };
    if (m.versions) target.nodes[id].versions = m.versions.map((v, index) => ({
      ...copy(v),
      ...references(v),
      groupId: remap(groupIds, v.groupId || (v.pageId ? n.memoryPageFolders?.[String(v.pageId)] : null)),
      pageId: remap(memoryPageIds, v.pageId),
      actor: { kind: "human", sessionId: null },
      ...index === m.versions.length - 1 ? { status: target.nodes[id].status, factType: target.nodes[id].factType } : {}
    }));
  }
  copyImages("memory", nodeIds);
  for (const e of Object.values(n.edges)) {
    const id = edgeIds.get(e.id);
    target.edges[id] = {
      ...copy(e),
      id,
      from: nodeIds.get(e.from),
      to: nodeIds.get(e.to),
      ...references(e),
      status: e.status === "retired" ? "retired" : "unconfirmed",
      factType: "unconfirmed",
      updatedAt: time
    };
  }
  for (const [key, order] of Object.entries(n.directoryOrder || {})) if (key === "graph" || key.startsWith("graph:")) {
    const oldPage = key === "graph" ? null : key.slice("graph:".length), newPage = remap(memoryPageIds, oldPage), newKey = directoryKey("graph", newPage);
    const copied = new Set(nodeIds.values());
    const previous = orderedDirectory(Object.values(target.nodes).filter((node) => !copied.has(node.id) && (node.pageId ?? null) === newPage), target.directoryOrder?.[newKey]).map((node) => node.id);
    target.directoryOrder = { ...target.directoryOrder, [newKey]: [...previous, ...orderedDirectory(Object.values(n.nodes).filter((node) => (node.pageId ?? null) === oldPage), order).map((node) => nodeIds.get(node.id))] };
  }
  if (n.tavernSources) {
    target.tavernSources ??= {};
    for (const [id, value] of Object.entries(n.tavernSources)) if (!own(target.tavernSources, id)) target.tavernSources[id] = copy(value);
  }
  if (n.preset) mergePreset(target, n.preset, options.presetPolicy || "append");
  if (n.variables) {
    const state = copy(n.variables), ids = new Map(state.commits.map((c) => [c.id, randomUUID()]));
    state.enabled = false;
    state.definitions = state.definitions.map((d) => ({ ...d, ...d.resourceId ? { resourceId: nodeIds.get(d.resourceId) } : {} }));
    state.commits = state.commits.map((c) => ({ ...c, id: ids.get(c.id), parentId: c.parentId ? ids.get(c.parentId) : null, actor: { kind: "human" }, anchor: c.anchor.kind === "chapter" ? { ...c.anchor, chapterId: chapterIds.get(c.anchor.chapterId) } : c.anchor }));
    target.variables = state;
  }
  if (n.planning || n.plan) {
    const board = ensurePlanning(n), draft = ensurePlanning(target);
    draft.pages ??= {};
    draft.decorations ??= {};
    const ids = { nodes: idMap(board.nodes), edges: idMap(board.edges), groups: idMap(board.groups), pages: idMap(board.pages), decorations: idMap(board.decorations) };
    copyImages("planning", ids.nodes);
    const mainPage = randomUUID();
    const changes = [];
    const stamp = { lastSequence: draft.sequence + 1, updatedAt: time, actor: { kind: "human", sessionId: null } };
    const put = (collection, value) => {
      draft[collection][value.id] = value;
      changes.push({ collection, id: value.id, before: null, after: copy(value) });
    };
    if (n.transferScope?.mainPage ?? true)
      put("pages", { id: mainPage, revision: 1, name: uniqueName(`${source.title} \xB7 \u4E3B\u7EBF\u89C4\u5212`, Object.values(draft.pages)), summary: "\u5BFC\u5165\u7684\u72EC\u7ACB\u89C4\u5212\u9875", deleted: false, ...stamp });
    for (const p of Object.values(board.pages || {})) put("pages", { ...copy(p), id: ids.pages.get(p.id), name: uniqueName(p.name, Object.values(draft.pages)), ...stamp });
    for (const g of Object.values(board.groups)) {
      const parentId = remap(ids.groups, g.parentId);
      put("groups", { ...copy(g), id: ids.groups.get(g.id), parentId, pageId: remap(ids.pages, g.pageId) ?? mainPage, name: uniqueName(g.name, Object.values(draft.groups).filter((other) => (other.parentId ?? null) === parentId)), ...stamp });
    }
    for (const b of Object.values(board.nodes)) put("nodes", {
      ...copy(b),
      id: ids.nodes.get(b.id),
      parentId: remap(ids.nodes, b.parentId),
      groupId: remap(ids.groups, b.groupId),
      pageId: remap(ids.pages, b.pageId) ?? mainPage,
      chapterRefs: b.chapterRefs.map((ref) => ({ ...ref, chapterId: chapterIds.get(ref.chapterId) })),
      memoryRefs: b.memoryRefs.map((id) => nodeIds.get(id)),
      ...stamp
    });
    for (const e of Object.values(board.edges)) put("edges", { ...copy(e), id: ids.edges.get(e.id), from: ids.nodes.get(e.from), to: ids.nodes.get(e.to), ...stamp });
    for (const d of Object.values(board.decorations || {})) put("decorations", {
      ...copy(d),
      id: ids.decorations.get(d.id),
      pageId: remap(ids.pages, d.pageId) ?? mainPage,
      groupId: remap(ids.groups, d.groupId),
      ...d.members !== void 0 ? { members: d.members.flatMap((id) => {
        const mapped = ids.nodes.get(id) ?? ids.decorations.get(id);
        return mapped ? [mapped] : [];
      }) } : {},
      ...stamp
    });
    for (const [key, order] of Object.entries(n.directoryOrder || {})) if (key.startsWith("planning:")) {
      const oldPage = key.slice("planning:".length), newPage = oldPage ? ids.pages.get(oldPage) : mainPage;
      if (newPage) target.directoryOrder = { ...target.directoryOrder, [directoryKey("planning", newPage)]: order.flatMap((id) => {
        const mapped = ids.nodes.get(id);
        return mapped ? [mapped] : [];
      }) };
    }
    draft.sequence++;
    draft.transactions.push({ id: randomUUID(), sequence: draft.sequence, ...stamp, reason: `\u5BFC\u5165\u201C${source.title}\u201D\u7684\u89C4\u5212`, changes });
  }
  target.revision++;
  target.updatedAt = time;
}
function mergePreset(target, preset, policy) {
  const previous = target.preset, value = copy(preset), append = policy === "append" && previous;
  const used = new Set(append ? previous.blocks.map((b) => b.identifier) : []);
  for (const b of value.blocks) {
    if (used.has(b.identifier)) b.identifier = randomUUID();
    used.add(b.identifier);
  }
  target.preset = {
    ...value,
    id: previous?.id || randomUUID(),
    name: append ? previous.name : value.name,
    blocks: append ? [...copy(previous.blocks), ...value.blocks] : value.blocks,
    enabled: append ? previous.enabled : false,
    revision: (previous?.revision || 0) + 1,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    ...append && previous.raw !== void 0 ? { raw: { previous: previous.raw, imported: value.raw ?? null } } : {}
  };
  validatePreset(target.preset);
}
function copyWork(source, options, memoryLimit) {
  const result = newNovel(options.title?.trim() || source.title);
  result.description = source.description || "";
  if (options.intent === "creativeMemory") {
    copyInto(source, result, { ...options, presetPolicy: "replace" }, memoryLimit);
    return result;
  }
  if (typeof source.creativeMemory === "string") {
    if (source.memoryCollection) result.memoryCollection = copy(source.memoryCollection);
    result.creativeMemory = source.creativeMemory;
    result.creativeMemoryRevision = source.creativeMemoryRevision ?? 0;
  }
  copyInto(source, result, options, memoryLimit);
  return result;
}
export {
  copyInto,
  copyWork,
  extractCreativeMemory
};
