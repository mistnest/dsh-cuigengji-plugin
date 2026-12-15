import type {Row} from '../operations/record-reader.ts';
import {fail} from '../operations/records.ts';

import {coalesceWindows, historyLimits, defaultHistoryPolicy, type HistoryPolicy} from './policy-options.ts';
export {defaultHistoryPolicy, type HistoryPolicy} from './policy-options.ts';

export interface HistoryMetadata {
  pinned?: true;
  milestone?: true;
  editedSince?: string;
  coalescedCount?: number;
  humanEdit?: true;
  workbenchEdit?: true;
}
type Snapshot = HistoryMetadata & {
  revision: number;
  timestamp?: string;
  actor?: {kind: string; sessionId?: string | null};
};

export function historyPolicy(input: Row, current = defaultHistoryPolicy): HistoryPolicy {
  const {coalesceMinutes = current.coalesceMinutes, maxVersions = current.maxVersions} = input;
  if (!coalesceWindows.some(value => value === coalesceMinutes) ||
      !historyLimits.some(value => value === maxVersions))
    fail('INVALID_INPUT', '历史版本策略参数无效');
  return {coalesceMinutes, maxVersions};
}

export function pinVersion(versions: Snapshot[], args: Row, actor: Row) {
  if (actor.kind !== 'human') fail('HUMAN_REQUIRED', '版本固定由作者操作');
  if (typeof args.pinned !== 'boolean' || !Number.isSafeInteger(args.revision) || args.revision < 1)
    fail('INVALID_INPUT', '请指定有效版本和固定状态');
  const version = versions.find(item => item.revision === args.revision);
  if (!version) fail('NOT_FOUND', '历史版本不存在');
  if (args.pinned) version.pinned = true;
  else delete version.pinned;
  return {revision: version.revision, pinned: args.pinned};
}

export function milestoneRequested(args: Row, actor: Row) {
  if (args.milestone !== undefined && args.milestone !== true)
    fail('INVALID_INPUT', 'milestone 必须为 true');
  if (args.milestone && actor.kind !== 'human') fail('HUMAN_REQUIRED', '里程碑由作者留存');
  return args.milestone === true;
}

export function humanEditMetadata(actor: Row): HistoryMetadata {
  return actor.kind === 'human' ? {humanEdit: true, ...(actor.workbench ? {workbenchEdit:true} : {})} : {};
}

function versionProtection(versions: Snapshot[], revision: number) {
  let ai = versions.length - 1;
  while (ai >= 0 && versions[ai].actor?.kind !== 'agent') ai--;
  return (version: Snapshot): string | undefined => {
    if (version.pinned) return '已固定';
    if (version.milestone) return '里程碑';
    if (version.revision === revision) return '当前版本';
    if (version === versions[0]) return '初始版本';
    if (ai >= 0 && version === versions[ai]) return '最近一次 AI 修改';
    if (ai > 0 && version === versions[ai - 1]) return '最近一次 AI 修改前';
  };
}

export function expiredVersions<T extends Snapshot>(
  versions: T[], revision: number, limit: number, protect: (version: T) => boolean = () => false,
) {
  if (!limit || versions.length <= limit) return new Set<number>();
  const protectedBy = versionProtection(versions, revision);
  const expired = new Set<number>();
  for (const version of versions) {
    if (versions.length - expired.size <= limit) break;
    if (!protectedBy(version) && !protect(version)) expired.add(version.revision);
  }
  return expired;
}

export function saveVersion<T extends Snapshot>(
  versions: T[], next: T, policy: HistoryPolicy, referenced: (version: T) => boolean = () => false,
) {
  const last = versions.at(-1);
  const elapsed = Date.parse(next.timestamp ?? '') - Date.parse(last?.timestamp ?? '');
  if (versions.length > 1 && next.humanEdit && last?.humanEdit && !last.pinned && !last.milestone &&
      next.actor?.kind === 'human' && last.actor?.kind === 'human' &&
      (next.actor.sessionId === last.actor.sessionId || next.workbenchEdit && last.workbenchEdit) &&
      policy.coalesceMinutes > 0 && elapsed >= 0 && elapsed <= policy.coalesceMinutes * 60_000 &&
      !referenced(last)) {
    next.editedSince = last.editedSince ?? last.timestamp;
    next.coalescedCount = (last.coalescedCount ?? 1) + 1;
    versions[versions.length - 1] = next;
  } else {
    versions.push(next);
  }
  const expired = expiredVersions(versions, next.revision, policy.maxVersions, referenced);
  return expired.size ? versions.filter(version => !expired.has(version.revision)) : versions;
}
