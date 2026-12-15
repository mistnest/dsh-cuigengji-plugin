import { HostRuns } from "../../library/transactions/run-occupancy.js";
import { readTraces } from "../../library/records/read-traces.js";
import { errorInfo } from "../../../platform/errors.js";
import { isReadAction } from "../catalog/actions.js";
import { novelLifecycleActions, recyclesNovel } from "../../workspace/novels/lifecycle.js";
import { createHash, randomUUID } from "node:crypto";
const sessionKey = (id) => createHash("sha256").update(id || "").digest("hex");
function createSessionPolicy({ store, audit, ready = async () => void 0, invalidate, use = (fn) => fn(), chatReady = async () => {
  await ready();
  return true;
} }) {
  const active = /* @__PURE__ */ new Map();
  const readRoundKey = (id) => active.get(id);
  const workingBooks = /* @__PURE__ */ new Map();
  let host = new HostRuns();
  const runs = /* @__PURE__ */ new Map();
  const pendingEnds = /* @__PURE__ */ new Set();
  function running(id) {
    if (!active.has(id)) active.set(id, randomUUID());
    const previous = runs.get(id);
    if (previous && previous.intent.root !== store.root && !previous.admitted && !previous.pending) {
      host.end(previous.intent);
      runs.delete(id);
    }
    if (store.root && store.admitRun && !runs.has(id)) runs.set(id, { intent: host.start(store.root, id), admitted: false });
  }
  async function admit(id, target, chat = false) {
    const run = runs.get(id);
    if (!run || !store.admitRun) return;
    while (run.pending) await run.pending;
    if (run.admitted && (!target || run.intent.targetBooks.includes(target))) return;
    if (chat && (run.retryAt ?? 0) > performance.now()) throw Object.assign(Error("\u51C6\u5165\u7A0D\u540E\u91CD\u8BD5"), { code: "STORE_BUSY" });
    const admitRun = store.admitRun.bind(store);
    const pending = (async () => {
      const unbound = chat && store.readSessionBinding && !await store.readSessionBinding(id);
      return admitRun(run.intent, target, unbound ? 60 : void 0);
    })();
    run.pending = pending;
    try {
      const state = await pending;
      run.admitted = true;
      return state;
    } catch (error) {
      if (chat && errorInfo(error).code === "STORE_BUSY") run.retryAt = performance.now() + 150;
      throw error;
    } finally {
      if (run.pending === pending) run.pending = void 0;
    }
  }
  async function end(id) {
    active.delete(id);
    workingBooks.delete(id);
    const run = runs.get(id);
    if (!run) return;
    const owner = host, retire = store.endRun?.bind(store);
    runs.delete(id);
    owner.end(run.intent);
    if (run.pending) await run.pending.catch(() => {
    });
    if (run.admitted || run.intent.libraryEpoch) {
      try {
        await retire?.(run.intent);
      } catch (error) {
        if (!runs.size && owner === host) {
          host = new HostRuns();
          await owner.close();
        } else if (retire) {
          const retry = (ms) => {
            const timer = setTimeout(() => {
              if (owner === host) void retire(run.intent).catch(() => retry(Math.min(3e4, 2 * ms)));
            }, ms);
            timer.unref();
          };
          retry(100);
        }
        throw error;
      }
    }
  }
  const rememberTarget = (sessionId, novelId) => {
    if (!sessionId || !novelId || !active.has(sessionId)) return;
    if (!workingBooks.has(sessionId)) workingBooks.set(sessionId, /* @__PURE__ */ new Set());
    workingBooks.get(sessionId).add(novelId);
  };
  const libraryActions = /* @__PURE__ */ new Set(["binding.get", "novel.list", "novel.focus", "novel.create"]);
  const resolveBinding = async (sessionId) => {
    await ready();
    if (sessionId && store.readSessionBinding) {
      return store.readSessionBinding(sessionId, (binding) => {
        if (binding?.novelId) rememberTarget(sessionId, binding.novelId);
      });
    }
    return store.dispatch("binding.get", {}, { kind: "agent", sessionId });
  };
  const readPromptState = async (sessionId) => {
    running(sessionId);
    if (!await chatReady()) return { binding: null, guidanceEnabled: false, preset: null };
    const first = await admit(sessionId, void 0, true);
    if (first) return first;
    if (store.readSessionPrompt) {
      const state = await store.readSessionPrompt(sessionId, (binding2) => {
        if (binding2?.novelId) rememberTarget(sessionId, binding2.novelId);
      });
      return state;
    }
    const actor = { kind: "agent", sessionId };
    const binding = await store.dispatch("binding.get", {}, actor);
    if (binding?.novelId) rememberTarget(sessionId, binding.novelId);
    const guidance = await store.dispatch("guidance.get", {}, actor);
    if (!guidance?.enabled) {
      return { binding, guidanceEnabled: false, preset: null };
    }
    const preset = binding ? await store.dispatch("preset.read", {}, actor) : null;
    return { binding, guidanceEnabled: true, preset };
  };
  const resolveNovel = async (sessionId, requested) => {
    const binding = await resolveBinding(sessionId);
    const current = binding?.activeNovelId || binding?.novelId;
    if (requested) return requested;
    if (current) return current;
    throw new Error("\u6B64\u64CD\u4F5C\u9700\u8981\u76EE\u6807\u4F5C\u54C1\uFF1B\u8BF7\u63D0\u4F9B novelId\uFF0C\u6216\u5148\u7528 novel.list \u548C novel.focus \u9009\u62E9\u5F53\u524D\u4F5C\u54C1");
  };
  async function dispatch(action, args = {}, actor = { kind: "agent" }) {
    const roundKey = actor.kind === "agent" ? readRoundKey(actor.sessionId) : void 0;
    if (actor.kind === "agent" && typeof args?.novelId === "string") runs.get(actor.sessionId)?.intent.pendingBooks.add(args.novelId);
    await ready();
    if (action === "binding.set" && active.has(actor.sessionId)) throw new Error("\u4F1A\u8BDD\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u505C\u6B62\u540E\u5207\u6362\u5C0F\u8BF4\u6216\u7AE0\u8282");
    if (novelLifecycleActions.includes(action) && actor.kind !== "human") throw new Error("\u6574\u90E8\u4F5C\u54C1\u7684\u56DE\u6536\u3001\u6062\u590D\u4E0E\u6C38\u4E45\u5220\u9664\u9700\u8981\u4F5C\u8005\u64CD\u4F5C");
    if (actor.kind === "agent") {
      if (active.has(actor.sessionId)) running(actor.sessionId);
      if (!libraryActions.has(action)) args = { ...args, novelId: await resolveNovel(actor.sessionId, args.novelId) };
      rememberTarget(actor.sessionId, args.novelId);
      if (actor.sessionId) await admit(actor.sessionId, action === "novel.focus" ? void 0 : args.novelId);
    }
    const purgesWorks = action === "cleanup.apply" && args.scope === "novel-trash";
    const guard = action === "binding.set" || recyclesNovel(action, args) || purgesWorks ? (state) => {
      if (action === "binding.set" && active.has(actor.sessionId)) throw new Error("\u4F1A\u8BDD\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u505C\u6B62\u540E\u5207\u6362\u5C0F\u8BF4\u6216\u7AE0\u8282");
      if (recyclesNovel(action, args) || purgesWorks) {
        const targets = purgesWorks ? Object.values(state.novels).filter((n) => n.archived && (args.ids === void 0 || Array.isArray(args.ids) && args.ids.includes(n.id))).map((n) => n.id) : [args.novelId || state.bindings[sessionKey(actor.sessionId)]?.novelId];
        for (const sessionId of active.keys()) if (targets.some((novelId) => novelId && (state.bindings[sessionKey(sessionId)]?.novelId === novelId || workingBooks.get(sessionId)?.has(novelId)))) {
          throw Object.assign(new Error(`\u8FD9\u90E8\u4F5C\u54C1\u4ECD\u6709 AI \u5199\u4F5C\u4EFB\u52A1\u5728\u8FD0\u884C\uFF0C\u8BF7\u5148\u505C\u6B62\u76F8\u5173\u4F1A\u8BDD\uFF0C\u518D${purgesWorks || action === "novel.purge" ? "\u6C38\u4E45\u5220\u9664" : "\u79FB\u5165\u56DE\u6536\u7AD9"}`), { code: "NOVEL_BUSY" });
        }
      }
    } : void 0;
    const record = (result2) => {
      const entity = result2 && typeof result2 === "object" ? result2 : void 0;
      return {
        action,
        actor: actor.kind,
        sessionId: actor.sessionId || null,
        novelId: action === "novel.create" ? entity?.id : args.novelId || entity?.novelId,
        ...action === "graph.updateMany" && Array.isArray(entity?.items) ? { edits: entity.items.map(({ id, revision, changed }) => ({ id, revision, changed })) } : {},
        entityId: entity?.id,
        entityTitle: entity?.title || entity?.name,
        revision: entity?.revision,
        reason: args.reason || ""
      };
    };
    const command = !isReadAction(action);
    const atomic = command && store.dispatchCommand && store.sessionAudit;
    const result = atomic ? await store.dispatchCommand(action, args, actor, guard, (result2) => store.sessionAudit(actor.sessionId, record(result2)), actor.kind === "agent" ? runs.get(actor.sessionId)?.intent : void 0) : await store.dispatch(action, args, actor, guard);
    if (actor.kind === "agent" && (action === "novel.create" || action === "novel.focus")) {
      const target = action === "novel.create" ? result?.id : args.novelId;
      rememberTarget(actor.sessionId, target);
      const run = runs.get(actor.sessionId);
      if (run && target && !run.intent.targetBooks.includes(target)) run.intent.targetBooks.push(target);
    }
    if (!command && actor.kind === "agent" && store.root)
      readTraces(store.root).record(action, args.novelId, "DSH \u5BF9\u8BDD", actor.sessionId, result, void 0, roundKey);
    if (command && !atomic) await audit?.(actor.sessionId, record(result));
    return result;
  }
  function register(ctx, memory) {
    const disconnect = (sessionId) => {
      void memory.disconnect(sessionId).catch((error) => ctx.logger?.warn?.(`cuigengji memory cleanup: ${error.message}`));
    };
    ctx.on("agent/pre-step", async ({ agent }, next) => {
      const sessionId = String(agent.id);
      running(sessionId);
      try {
        await use(async () => {
          if (runs.get(sessionId)?.admitted || !await chatReady()) return;
          if (runs.has(sessionId)) await admit(sessionId, void 0, true);
          else await resolveBinding(sessionId);
        });
      } catch (error) {
        invalidate?.(error);
        if (!["CORRUPT_STORE", "UPGRADE_SOURCE_MISSING", "UPGRADE_REQUIRED", "DATA_ROOT_MISSING", "LIBRARY_CHANGED", "LIBRARY_CHANGING", "STORE_BUSY"].includes(errorInfo(error).code)) throw error;
      }
      return next();
    });
    const stop = (id) => {
      const task = end(id).catch((error) => ctx.logger?.warn?.("\u4F1A\u8BDD\u5360\u7528\u91CA\u653E\u5931\u8D25\uFF1A" + error.message));
      pendingEnds.add(task);
      void task.finally(() => pendingEnds.delete(task));
      disconnect(id);
      return task;
    };
    ctx.on("agent/status", ({ agent, status }) => {
      if (status === "running") {
        running(String(agent.id));
        return;
      }
      return stop(String(agent.id));
    });
    ctx.on("agent/disposed", ({ agent }) => stop(String(agent.id)));
    ctx.effect?.(() => async () => {
      try {
        await Promise.all([...runs.keys()].map(stop));
        await Promise.all(pendingEnds);
      } finally {
        const previous = host;
        host = new HostRuns();
        await previous.close();
      }
    });
  }
  return { dispatch, resolveBinding, readRoundKey, readPromptState: async (id) => {
    try {
      return await readPromptState(id);
    } catch (error) {
      invalidate?.(error);
      throw error;
    }
  }, resolveNovel, register, isWriting: () => active.size > 0, clearFocusCache: async () => {
    const previous = host;
    host = new HostRuns();
    workingBooks.clear();
    for (const [id, run] of runs) {
      previous.end(run.intent);
      runs.delete(id);
    }
    await Promise.all(pendingEnds);
    await previous.close();
  } };
}
export {
  createSessionPolicy
};
