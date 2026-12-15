import { fail } from "../operations/records.js";
import { coalesceWindows, historyLimits, defaultHistoryPolicy } from "./policy-options.js";
import { defaultHistoryPolicy as defaultHistoryPolicy2 } from "./policy-options.js";
function historyPolicy(input, current = defaultHistoryPolicy) {
  const { coalesceMinutes = current.coalesceMinutes, maxVersions = current.maxVersions } = input;
  if (!coalesceWindows.some((value) => value === coalesceMinutes) || !historyLimits.some((value) => value === maxVersions))
    fail("INVALID_INPUT", "\u5386\u53F2\u7248\u672C\u7B56\u7565\u53C2\u6570\u65E0\u6548");
  return { coalesceMinutes, maxVersions };
}
function pinVersion(versions, args, actor) {
  if (actor.kind !== "human") fail("HUMAN_REQUIRED", "\u7248\u672C\u56FA\u5B9A\u7531\u4F5C\u8005\u64CD\u4F5C");
  if (typeof args.pinned !== "boolean" || !Number.isSafeInteger(args.revision) || args.revision < 1)
    fail("INVALID_INPUT", "\u8BF7\u6307\u5B9A\u6709\u6548\u7248\u672C\u548C\u56FA\u5B9A\u72B6\u6001");
  const version = versions.find((item) => item.revision === args.revision);
  if (!version) fail("NOT_FOUND", "\u5386\u53F2\u7248\u672C\u4E0D\u5B58\u5728");
  if (args.pinned) version.pinned = true;
  else delete version.pinned;
  return { revision: version.revision, pinned: args.pinned };
}
function milestoneRequested(args, actor) {
  if (args.milestone !== void 0 && args.milestone !== true)
    fail("INVALID_INPUT", "milestone \u5FC5\u987B\u4E3A true");
  if (args.milestone && actor.kind !== "human") fail("HUMAN_REQUIRED", "\u91CC\u7A0B\u7891\u7531\u4F5C\u8005\u7559\u5B58");
  return args.milestone === true;
}
function humanEditMetadata(actor) {
  return actor.kind === "human" ? { humanEdit: true, ...actor.workbench ? { workbenchEdit: true } : {} } : {};
}
function versionProtection(versions, revision) {
  let ai = versions.length - 1;
  while (ai >= 0 && versions[ai].actor?.kind !== "agent") ai--;
  return (version) => {
    if (version.pinned) return "\u5DF2\u56FA\u5B9A";
    if (version.milestone) return "\u91CC\u7A0B\u7891";
    if (version.revision === revision) return "\u5F53\u524D\u7248\u672C";
    if (version === versions[0]) return "\u521D\u59CB\u7248\u672C";
    if (ai >= 0 && version === versions[ai]) return "\u6700\u8FD1\u4E00\u6B21 AI \u4FEE\u6539";
    if (ai > 0 && version === versions[ai - 1]) return "\u6700\u8FD1\u4E00\u6B21 AI \u4FEE\u6539\u524D";
  };
}
function expiredVersions(versions, revision, limit, protect = () => false) {
  if (!limit || versions.length <= limit) return /* @__PURE__ */ new Set();
  const protectedBy = versionProtection(versions, revision);
  const expired = /* @__PURE__ */ new Set();
  for (const version of versions) {
    if (versions.length - expired.size <= limit) break;
    if (!protectedBy(version) && !protect(version)) expired.add(version.revision);
  }
  return expired;
}
function saveVersion(versions, next, policy, referenced = () => false) {
  const last = versions.at(-1);
  const elapsed = Date.parse(next.timestamp ?? "") - Date.parse(last?.timestamp ?? "");
  if (versions.length > 1 && next.humanEdit && last?.humanEdit && !last.pinned && !last.milestone && next.actor?.kind === "human" && last.actor?.kind === "human" && (next.actor.sessionId === last.actor.sessionId || next.workbenchEdit && last.workbenchEdit) && policy.coalesceMinutes > 0 && elapsed >= 0 && elapsed <= policy.coalesceMinutes * 6e4 && !referenced(last)) {
    next.editedSince = last.editedSince ?? last.timestamp;
    next.coalescedCount = (last.coalescedCount ?? 1) + 1;
    versions[versions.length - 1] = next;
  } else {
    versions.push(next);
  }
  const expired = expiredVersions(versions, next.revision, policy.maxVersions, referenced);
  return expired.size ? versions.filter((version) => !expired.has(version.revision)) : versions;
}
export {
  defaultHistoryPolicy2 as defaultHistoryPolicy,
  expiredVersions,
  historyPolicy,
  humanEditMetadata,
  milestoneRequested,
  pinVersion,
  saveVersion
};
