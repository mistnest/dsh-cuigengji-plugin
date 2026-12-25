import { parseBatch } from "./batch-input.js";
import { indexedSettingHistories } from "../cleanup/history.js";
async function loadChapterReferences(novel, read) {
  await read.memoryIndex();
  const summaries = read.settingHistorySummaries?.();
  if (summaries) indexedSettingHistories.set(novel, summaries);
  for (const id of Object.keys(novel.nodes)) if (!summaries?.[id]) await read.nodeHistory(id, false);
  for (const name of ["edges", "variables", "collaboration", "collaborationProgress"]) await read.section(name);
  await read.board();
  for (const transaction of novel.planning?.transactions ?? []) await read.planningTransaction(transaction.id);
}
async function loadCommitBatch(novel, args, read) {
  const items = parseBatch(args);
  const chapters = /* @__PURE__ */ new Map(), notes = /* @__PURE__ */ new Set(), cards = /* @__PURE__ */ new Set();
  const ops = [];
  let settings = false, images = false, memory = false, planWrites = 0;
  for (const { action, args: a } of items) {
    if (action === "chapter.update" && typeof a.chapterId === "string") {
      chapters.set(a.chapterId, (chapters.get(a.chapterId) ?? 0) + 1);
      notes.add(a.chapterId);
    }
    if (action.startsWith("annotation.") && typeof a.chapterId === "string") {
      notes.add(a.chapterId);
      if (action === "annotation.create" && !chapters.has(a.chapterId)) chapters.set(a.chapterId, 0);
    }
    if (action.startsWith("graph.") || action.startsWith("edge.")) settings = true;
    if (action === "graph.create" && !a.position) images = true;
    if (action === "graph.update" || action === "graph.updateMany") {
      for (const edit of a.updates ?? [a]) if (typeof edit.nodeId === "string") cards.add(edit.nodeId);
    }
    if (action === "graph.move" && Array.isArray(a.members)) {
      for (const member of a.members) if (typeof member?.id === "string") cards.add(member.id);
    }
    if (action === "creativeMemory.update") memory = true;
    if (action === "planning.apply") {
      ops.push(...a.operations);
      planWrites++;
    }
  }
  await read.chapterIndex();
  if (notes.size || items.some((i) => i.action.startsWith("annotation."))) {
    for (const id of notes) await read.annotations(id);
    if (!notes.size) await read.annotationIndex();
  }
  let references = false;
  for (const [id, writes] of chapters) {
    await read.chapter(id, writes > 0);
    const count = novel.chapters[id]?.versions?.length ?? 0;
    if (writes && (count > 1 || count + writes >= 30)) references = true;
  }
  if (references) await loadChapterReferences(novel, read);
  if (settings || ops.length) await read.memoryIndex();
  if (settings) {
    await read.section("edges");
    await read.section("memoryGroups");
  }
  for (const id of cards) {
    await read.node(id);
    await read.nodeHistory(id);
  }
  if (images || ops.some((op) => op.op === "node.create" && !op.value.position)) await read.imageIndex();
  if (memory) {
    await read.creativeMemory();
    if (typeof novel.creativeMemory !== "string" && novel.preset) await read.section("preset");
  }
  if (!ops.length) return;
  await read.board();
  if (!novel.planning) await read.section("plan");
  const board = novel.planning, pages = /* @__PURE__ */ new Set();
  const add = (id) => {
    if (typeof id === "string" && Object.hasOwn(board?.nodes ?? {}, id)) pages.add(board.nodes[id].pageId ?? null);
  };
  for (const { op, id, value } of ops) {
    if (op === "node.create") pages.add(value.pageId ?? board?.groups?.[value.groupId]?.pageId ?? null);
    if (op === "node.update") add(id);
    if (op === "edge.update" && typeof id === "string") add(board?.edges[id]?.from);
    add(value.from);
    add(value.to);
    if (value.pageId !== void 0) pages.add(value.pageId);
    if (typeof value.groupId === "string" && Object.hasOwn(board?.groups ?? {}, value.groupId)) pages.add(board.groups[value.groupId].pageId ?? null);
  }
  for (const page of pages) await read.planningPage(page);
  if (board && board.transactions.length + planWrites >= 30) for (const tx of board.transactions) await read.planningTransaction(tx.id);
}
export {
  loadChapterReferences,
  loadCommitBatch
};
