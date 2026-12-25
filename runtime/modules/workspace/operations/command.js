import { fail, hash, source } from "./records.js";
import { batchSignature } from "./commit-batch.js";
import { parseBatch } from "./batch-input.js";
import { executeTrackedOperation } from "../activity/activity.js";
import { novelLifecycleActions } from "../novels/lifecycle.js";
function validateWorkspaceOperation(action, args, actor) {
  if (!args || typeof args !== "object" || Array.isArray(args)) fail("INVALID_INPUT", "\u53C2\u6570\u5FC5\u987B\u662F\u5BF9\u8C61");
  if (action === "chapter.replace" && actor.kind !== "human")
    fail("HUMAN_REQUIRED", "\u6279\u91CF\u66FF\u6362\u7531\u4F5C\u8005\u5728\u67E5\u627E\u9762\u677F\u786E\u8BA4");
  if ((action.endsWith(".version.pin") || action === "historyPolicy.set" || action === "memoryPolicy.set") && actor.kind !== "human")
    fail("HUMAN_REQUIRED", "\u6B64\u64CD\u4F5C\u7531\u4F5C\u8005\u6267\u884C");
  if (action.startsWith("cleanup.") && actor.kind !== "human")
    fail("HUMAN_REQUIRED", "\u6C38\u4E45\u6E05\u7406\u7531\u4F5C\u8005\u5728\u9762\u677F\u786E\u8BA4");
  if (novelLifecycleActions.includes(action) && actor.kind !== "human")
    fail("HUMAN_REQUIRED", "\u6574\u90E8\u4F5C\u54C1\u7684\u56DE\u6536\u3001\u6062\u590D\u4E0E\u6C38\u4E45\u5220\u9664\u9700\u8981\u4F5C\u8005\u64CD\u4F5C");
  if (action.startsWith("collaboration.") || action === "binding.inherit")
    fail("FEATURE_RETIRED", "\u5B9E\u9A8C\u6027\u591Aagent\u534F\u4F5C\u5DF2\u64A4\u51FA\uFF1B\u8BF7\u4F7F\u7528 DSH \u539F\u751F\u5B50 Agent \u548C\u666E\u901A\u4F5C\u54C1\u5DE5\u5177");
}
function workspaceCommand(host, action, args, actor, beforeExecute) {
  validateWorkspaceOperation(action, args, actor);
  const batch = action === "context.commitBatch" ? parseBatch(args) : void 0;
  let targetId;
  return {
    load: () => host.loadForAction(action, args, actor),
    guard: async (state) => {
      await beforeExecute?.(state);
      if (batch) {
        const binding = state.bindings[hash(actor.sessionId || "")];
        targetId = args.novelId || binding?.activeNovelId || binding?.novelId;
        if (!targetId || !Object.hasOwn(state.novels, targetId)) fail("NOVEL_REQUIRED", "\u8BF7\u6307\u5B9A\u6709\u6548\u4F5C\u54C1");
        if (state.novels[targetId].archived) fail("NOVEL_RECYCLED", "\u4F5C\u54C1\u5DF2\u5728\u56DE\u6536\u7AD9");
      }
    },
    requestId: args.requestId,
    signature: () => batch ? batchSignature({ action, args: { ...args, novelId: targetId }, actor: source(actor) }) : hash(JSON.stringify({ action, args, actor: source(actor) })),
    prepare: async (state) => {
      const binding = state.bindings[hash(actor.sessionId || "")];
      const novelId = args.novelId || binding?.activeNovelId || binding?.novelId;
      const novel = novelId && state.novels[novelId];
      let attachments;
      if (novelId && novel && (action.startsWith("planning.") || batch?.some((i) => i.action === "planning.apply") || action === "novel.export") && novel.plan && !novel.planning) {
        await host.hydrateNovel(state, novelId);
        attachments = await host.collectLegacyPlanBackup(novelId, novel);
      }
      return { novelId, attachments };
    },
    apply: async (state, { novelId, attachments }) => {
      const result = await executeTrackedOperation(
        state,
        novelId,
        action,
        args,
        actor,
        () => host.execute(state, action, args, actor)
      );
      return {
        result,
        attachments,
        novelId: ["novel.create", "novel.import"].includes(action) ? result.id : novelId
      };
    }
  };
}
export {
  validateWorkspaceOperation,
  workspaceCommand
};
