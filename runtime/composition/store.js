import { publish } from "../platform/files/storage-head.js";
import { readTraces } from "../modules/library/records/read-traces.js";
import { historyPolicyPath, readHistoryPolicy } from "../modules/library/records/history-policy.js";
import { historyPolicy } from "../modules/workspace/cleanup/policy.js";
import { exists } from "../modules/library/upgrade/backup.js";
import { readPlanningSnapshot, readDecorations } from "../modules/workspace/planning/overview.js";
import { checkOccupancy, stageRun, retireRun } from "../modules/library/transactions/run-occupancy.js";
import { isReadAction } from "../modules/access/catalog/actions.js";
import { digest as sessionHash } from "../modules/library/transactions/file-transaction.js";
const needsCapture = Symbol("capture missing session preset");
import { loadActionRecords } from "../modules/workspace/operations/read.js";
import { runWorkspaceTransaction } from "../modules/library/transactions/workspace-transaction.js";
import { ProjectStore } from "../modules/library/records/project-store.js";
import { importNovel, validateMigration } from "../modules/workspace/novels/import.js";
import { executeOperation } from "../modules/workspace/operations/execute.js";
import { validateWorkspaceOperation, workspaceCommand } from "../modules/workspace/operations/command.js";
import { fail } from "../modules/workspace/operations/records.js";
import { readSessionPreset } from "../modules/workspace/presets/session.js";
import { bindingAction } from "../modules/workspace/novels/session/actions.js";
import { presetAction } from "../modules/workspace/presets/actions.js";
import { StoreError } from "../modules/workspace/operations/records.js";
const empty = () => ({ schemaVersion: 1, novels: {}, bindings: {}, requests: {} });
class Store extends ProjectStore {
  constructor(root, options = {}) {
    super(
      root,
      empty,
      (state) => {
        const value = state;
        if (!value || value.schemaVersion !== 1 || !value.novels || !value.bindings || !value.requests)
          fail("CORRUPT_STORE", "\u4E0D\u652F\u6301\u7684\u6570\u636E\u683C\u5F0F");
      },
      options
    );
  }
  loadForAction(action, args, actor) {
    return this.openRecords(false).then((read) => loadActionRecords(read, action, args, actor));
  }
  loadForQuery(action, args) {
    return this.openRecords(true).then((read) => loadActionRecords(read, action, args, {}));
  }
  withQuerySnapshot(action, args, read) {
    return this.withPublishedView(() => this.loadForQuery(action, args)).then(read);
  }
  openSibling(root) {
    return new Store(root, { allowCreate: false });
  }
  validateMigration(state) {
    validateMigration(state);
  }
  validateProject(novel) {
    this.importNovel({ novels: {} }, { backup: { format: "cuigengji", schemaVersion: 2, novel } });
  }
  importNovel(state, args) {
    return importNovel(state, args);
  }
  async readSessionBinding(sessionId, onBinding) {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      const fallback2 = await this.dispatch("binding.get", {}, { kind: "agent", sessionId });
      onBinding?.(fallback2);
      return fallback2;
    }
    const narrow = await this.withPublishedView(() => this.readNarrowSessionState(sessionId, false, ({ library, bindings }) => {
      const state = { ...library.metadata, schemaVersion: 1, novels: library.novels, bindings, requests: {} };
      const binding = bindingAction(state, "binding.get", {}, { kind: "agent", sessionId });
      return binding;
    }));
    if (narrow.hit) {
      onBinding?.(narrow.value);
      return narrow.value;
    }
    const fallback = await this.dispatch("binding.get", {}, { kind: "agent", sessionId });
    onBinding?.(fallback);
    return fallback;
  }
  async readSessionPrompt(sessionId, onBinding) {
    const state = await this.captureIfAbsent((changes) => this.promptState(sessionId, changes));
    onBinding?.(state.binding);
    return state;
  }
  async captureIfAbsent(read) {
    try {
      return await this.withPublishedView(() => read(), true);
    } catch (error) {
      if (error !== needsCapture) throw error;
    }
    return this.withLock(async () => {
      await this.transaction.recover();
      const changes = /* @__PURE__ */ new Map();
      const value = await read(changes);
      await this.transaction.commit(changes);
      return value;
    });
  }
  async promptState(sessionId, changes, requireReady = false) {
    const actor = { kind: "agent", sessionId };
    const narrow = await this.readNarrowSessionState(sessionId, true, async ({ library, bindings, novel, loadSnapshot }) => {
      const state2 = { ...library.metadata, schemaVersion: 1, novels: library.novels, bindings, requests: {} };
      const binding2 = bindingAction(state2, "binding.get", {}, actor);
      const guidanceEnabled2 = bindingAction(state2, "guidance.get", {}, actor).enabled;
      const preset = guidanceEnabled2 && binding2 && novel ? await presetAction(
        novel,
        "preset.read",
        {},
        actor,
        binding2,
        (book, args, reader, chapter) => readSessionPreset(book, args, reader, chapter, {
          loadSnapshot,
          saveSnapshot: async (path, value) => {
            if (!changes) throw needsCapture;
            changes.set(path, JSON.stringify(value));
          }
        })
      ) : null;
      return { binding: binding2, guidanceEnabled: guidanceEnabled2, preset };
    });
    if (narrow.hit) return narrow.value;
    if (requireReady) fail("UPGRADE_REQUIRED", "\u4F5C\u54C1\u5E93\u5C1A\u672A\u5C31\u7EEA\uFF0C\u8BF7\u5148\u5B8C\u6210\u7EF4\u62A4\u68C0\u67E5");
    const state = await this.readStoredWorkspace();
    const binding = bindingAction(state, "binding.get", {}, actor);
    const guidanceEnabled = bindingAction(state, "guidance.get", {}, actor).enabled;
    return { binding, guidanceEnabled, preset: binding && guidanceEnabled ? await this.execute(state, "preset.read", {}, actor, changes) : null };
  }
  async dispatch(action, args = {}, actor = {}, beforeExecute) {
    if (action === "settings.get") return readHistoryPolicy(this.root);
    if (action === "workbench.view" && actor.kind === "human") return this.workbenchView(args, actor);
    return isReadAction(action) ? this.dispatchQuery(action, args, actor, beforeExecute) : this.dispatchCommand(action, args, actor, beforeExecute);
  }
  async dispatchQuery(action, args = {}, actor = {}, guard) {
    if (!isReadAction(action)) fail("INVALID_INPUT", "\u67E5\u8BE2\u53EA\u63A5\u53D7\u8BFB\u53D6\u64CD\u4F5C");
    validateWorkspaceOperation(action, args, actor);
    if (action === "context.readTrace") {
      const limit = args.limit ?? 20;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) fail("INVALID_INPUT", "\u8F6E\u6B21\u6570\u91CF\u5FC5\u987B\u5728 1 \u5230 20 \u4E4B\u95F4");
      const binding = args.novelId ? null : await this.readSessionBinding(actor.sessionId);
      const novelId = args.novelId || binding?.novelId;
      if (!novelId) return { rounds: [], activeSettings: 0 };
      const [rounds, settings] = await Promise.all([
        readTraces(this.root).read(novelId, limit),
        this.dispatchQuery("graph.list", { novelId }, actor)
      ]);
      const active = settings.filter((node) => node.status === "active" && !node.deleted).map(({ id, name }) => ({ id, name }));
      return { activeSettings: active.length, rounds: rounds.map((round) => {
        const read = new Set(round.items.filter((item) => item.kind === "setting").map((item) => item.entityId));
        const unreadSettings = active.filter((node) => !read.has(node.id));
        return { ...round, settingsRead: active.length - unreadSettings.length, unreadSettings };
      }) };
    }
    if (action === "activity.today" || action === "activity.stats") {
      const state = await this.readActivity(action, args);
      if (state) {
        guard?.(state);
        return this.execute(state, action, args, actor);
      }
    }
    const query = async (changes) => {
      const { requestId: ignored, ...selection } = args;
      const state = await this.storedVersion() === 5 ? await loadActionRecords(await this.openRecords(true, false), action, selection, actor) : await this.readStoredWorkspace();
      guard?.(state);
      return this.execute(state, action, args, actor, changes);
    };
    return action === "preset.read" && actor.kind === "agent" ? this.captureIfAbsent(query) : this.withPublishedView(query);
  }
  workbenchView(args, actor, signal) {
    return this.withPublishedView(async () => {
      const query = (action, extra = {}) => {
        signal?.throwIfAborted();
        return this.dispatchQuery(action, { novelId: args.novelId, ...extra }, actor);
      };
      if (args.view === "library") return Promise.all([query("novel.list", { includeArchived: true }), query("binding.get"), query("guidance.get")]);
      if (args.view === "references") return Promise.all([query("chapter.list"), query("graph.list")]);
      if (args.view === "chapters") return Promise.all([query("chapter.list", { includeDeleted: true }), query("volume.list")]);
      if (args.view === "settings") return Promise.all([query("graph.list"), query("edge.list"), query("graph.groups")]);
      if (args.view === "planning") {
        const pageId = args.pageId || null;
        const [board, groups, index, decorations] = await Promise.all([
          readPlanningSnapshot(query, args.novelId, { pageId }),
          query("planning.groups", { pageId }),
          query("planning.pages"),
          readDecorations(query, args.novelId, pageId)
        ]);
        return [board, groups, index, decorations, args.pageId || ""];
      }
      fail("INVALID_INPUT", "\u672A\u77E5\u5DE5\u4F5C\u53F0\u89C6\u56FE");
    });
  }
  async admitRun(run, target, timeoutMs) {
    if (run.root !== this.root) fail("LIBRARY_CHANGED", "\u51C6\u5165\u671F\u95F4\u4F5C\u54C1\u5E93\u5DF2\u5207\u6362");
    return this.withLock(async () => {
      if (await exists(this.transaction.journal)) await this.transaction.recover();
      const changes = /* @__PURE__ */ new Map();
      const state = await this.promptState(run.sessionId, changes, true);
      if (target) {
        const index = await this.readNarrowSessionState(run.sessionId, false, ({ library }) => library.novels[target]);
        if (!index.hit || !index.value || index.value.archived) fail("NOVEL_RECYCLED", "\u76EE\u6807\u4F5C\u54C1\u5DF2\u4E0D\u5B58\u5728\u6216\u5DF2\u56DE\u6536");
      }
      if (state.binding?.novelId && !run.targetBooks.includes(state.binding.novelId)) run.targetBooks.push(state.binding.novelId);
      if (changes.size) await this.transaction.commit(changes);
      await stageRun(run, target);
      if (target && !run.targetBooks.includes(target)) run.targetBooks.push(target);
      return state;
    }, void 0, timeoutMs);
  }
  async endRun(run) {
    await this.withLock(async () => {
      if (await exists(this.transaction.journal)) await this.transaction.recover();
      await retireRun(run);
    });
  }
  dispatchCommand(action, args, actor, guard, finish, run) {
    const attachments = /* @__PURE__ */ new Map();
    if (action === "historyPolicy.set") {
      validateWorkspaceOperation(action, args, actor);
      return this.withLock(async () => {
        await this.transaction.recover();
        const policy = historyPolicy(args, await readHistoryPolicy(this.root));
        await publish(historyPolicyPath(this.root), JSON.stringify(policy));
        return policy;
      });
    }
    return runWorkspaceTransaction(this, workspaceCommand(this, action, args, actor, async (state) => {
      await checkOccupancy(this.root, action, args, actor, state);
      guard?.(state);
    }), async (result, state) => {
      for (const [path, text] of await finish?.(result, state) ?? []) attachments.set(path, text);
      if (run && action === "novel.create") await stageRun(run, result.id);
      if (run && action === "novel.focus") {
        await stageRun(run, args.novelId);
        if (state.guidance?.[sessionHash(actor.sessionId)] !== false) {
          const records = await this.openRecords(true, false);
          records.state.bindings = state.bindings;
          const book = await loadActionRecords(records, "preset.read", { novelId: args.novelId }, actor);
          await this.execute(book, "preset.read", { novelId: args.novelId }, actor, attachments);
        }
      }
      return attachments;
    }, run && action === "novel.create" ? async (result) => {
      await stageRun(run, result.id);
    } : void 0);
  }
  execute(state, action, args, actor, captures) {
    const dependencies = {
      readPreset: (novel, input, reader, chapterId) => readSessionPreset(novel, input, reader, chapterId, {
        loadSnapshot: (novelId, sessionId) => this.loadPresetForRead(state, novelId, sessionId),
        saveSnapshot: async (path, value) => {
          if (state.guidance?.[sessionHash(reader.sessionId || "")] === false) return;
          if (!captures) throw needsCapture;
          captures.set(path, JSON.stringify(value));
        }
      }),
      validateProject: (novel) => this.validateProject(novel)
    };
    if (!isReadAction(action) && /^(chapter|volume|graph|planning)\./.test(action))
      return readHistoryPolicy(this.root).then((policy) => executeOperation(state, action, args, actor, dependencies, policy));
    return executeOperation(state, action, args, actor, dependencies);
  }
}
var store_default = Store;
export {
  Store,
  StoreError,
  store_default as default
};
