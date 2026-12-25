import { settingEdits } from "./batch.js";
async function loadSettingIndexes(action, read) {
  const graph = action.startsWith("graph.");
  const relations = graph || action.startsWith("edge.") || ["novel.get", "context.get"].includes(action);
  if (relations || action.startsWith("planning.") || action.startsWith("variables.") || ["novel.handoff", "tavern.import"].includes(action)) {
    await read.memoryIndex();
  }
  if (relations) await read.section("edges");
  if (graph || ["novel.get", "tavern.import"].includes(action)) await read.section("memoryGroups");
}
async function loadSettingRecords(novel, action, args, read) {
  const nodeIds = /* @__PURE__ */ new Set();
  if (action === "graph.updateMany") for (const edit of settingEdits(args)) nodeIds.add(edit.nodeId);
  if (action === "graph.workspace.ensure" && Object.keys(novel.memoryPages || {}).length) {
    for (const [id, node] of Object.entries(novel.nodes)) {
      if (node.pageId) nodeIds.add(id);
    }
  }
  if (["graph.get", "graph.update", "graph.delete", "graph.restore", "graph.history", "graph.version.pin", "graph.version.pin", "graph.continue", "graph.directory.move"].includes(action)) {
    nodeIds.add(args.nodeId);
  }
  if (["graph.duplicate", "graph.remove"].includes(action) && Array.isArray(args.members)) {
    for (const member of args.members) if (member?.id) nodeIds.add(member.id);
  }
  if (["graph.layout", "graph.arrange"].includes(action) && Array.isArray(args.positions)) {
    for (const position of args.positions) if (position?.nodeId) nodeIds.add(position.nodeId);
  }
  if (["graph.arrange", "graph.layout.get", "graph.move", "graph.group.create"].includes(action) && Array.isArray(args.members)) {
    for (const member of args.members) if (member?.id) nodeIds.add(member.id);
  }
  if (action === "graph.group.delete") {
    for (const node of Object.values(novel.nodes)) if (node.groupId === args.groupId) nodeIds.add(node.id);
  }
  if (action === "graph.arrange" && !Array.isArray(args.members) || action === "graph.list" && args.query) {
    for (const id of Object.keys(novel.nodes)) nodeIds.add(id);
  }
  for (const id of nodeIds) await read.node(id);
  if ([
    "graph.workspace.ensure",
    "graph.update",
    "graph.updateMany",
    "graph.delete",
    "graph.remove",
    "graph.restore",
    "graph.history",
    "graph.version.pin",
    "graph.layout",
    "graph.arrange",
    "graph.move",
    "graph.directory.move",
    "graph.group.create",
    "graph.group.delete"
  ].includes(action)) {
    for (const id of nodeIds) await read.nodeHistory(id);
  }
}
export {
  loadSettingIndexes,
  loadSettingRecords
};
