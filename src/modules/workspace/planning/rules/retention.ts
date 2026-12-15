import type {Board, Change} from '../types.ts';
import {planningNodeVersions} from './history.ts';
import {expiredVersions} from '../../cleanup/policy.ts';
import {prunePlanning} from '../../cleanup/history.ts';
import type {Novel} from '../../novels/records.ts';

export function prunePlanningHistory(novel: Novel, board: Board, changes: Change[], limit: number) {
  const candidates = new Set(changes.filter(change => change.collection === 'nodes').map(change => change.id));
  const undoable = new Map<string, Set<number>>();
  for (const batch of board.transactions) {
    // An extant revert must pass CAS for every sibling in the transaction.
    // Protect both snapshots of every such batch, including mixed batches.
    if (!batch.changes.every(change => board[change.collection]?.[change.id]?.revision === change.after?.revision)) continue;
    for (const change of batch.changes) {
      if (change.collection !== 'nodes' || !candidates.has(change.id)) continue;
      const revisions = undoable.get(change.id) ?? new Set<number>();
      if (change.before) revisions.add(change.before.revision);
      revisions.add(change.after.revision);
      undoable.set(change.id, revisions);
    }
  }
  for (const id of candidates) {
    const node = board.nodes[id];
    const history = planningNodeVersions(board, node);
    const expired = expiredVersions(history, node.revision, limit, value =>
      undoable.get(id)?.has(value.revision) === true);
    if (expired.size) prunePlanning(novel, id, expired, false);
  }
}
