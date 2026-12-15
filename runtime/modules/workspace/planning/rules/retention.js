import { planningNodeVersions } from "./history.js";
import { expiredVersions } from "../../cleanup/policy.js";
import { prunePlanning } from "../../cleanup/history.js";
function prunePlanningHistory(novel, board, changes, limit) {
  const candidates = new Set(changes.filter((change) => change.collection === "nodes").map((change) => change.id));
  const undoable = /* @__PURE__ */ new Map();
  for (const batch of board.transactions) {
    if (!batch.changes.every((change) => board[change.collection]?.[change.id]?.revision === change.after?.revision)) continue;
    for (const change of batch.changes) {
      if (change.collection !== "nodes" || !candidates.has(change.id)) continue;
      const revisions = undoable.get(change.id) ?? /* @__PURE__ */ new Set();
      if (change.before) revisions.add(change.before.revision);
      revisions.add(change.after.revision);
      undoable.set(change.id, revisions);
    }
  }
  for (const id of candidates) {
    const node = board.nodes[id];
    const history = planningNodeVersions(board, node);
    const expired = expiredVersions(history, node.revision, limit, (value) => undoable.get(id)?.has(value.revision) === true);
    if (expired.size) prunePlanning(novel, id, expired, false);
  }
}
export {
  prunePlanningHistory
};
