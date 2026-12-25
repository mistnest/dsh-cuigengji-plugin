import { WorkData } from "./workspace-archive.js";
import { catalog, copy, counts, fail, hash, checkIds, own } from "../../workspace/transfer/model.js";
import { dataPackage, selectProjects } from "../../workspace/transfer/packages.js";
import { recognize, inspection } from "../../workspace/transfer/recognize.js";
import { copyInto, copyWork, extractCreativeMemory } from "../../workspace/transfer/copy.js";
import { readMemoryPolicy } from "../records/memory-policy.js";
import { memoryItems, memoryText } from "../../workspace/creative-memory/document.js";
import { validateSharedPlans } from "../../workspace/novels/legacy/legacy.js";
class TransferService {
  store;
  workData;
  constructor(store, workData = new WorkData(store)) {
    this.store = store;
    this.workData = workData;
  }
  async locked(fn) {
    return this.store.withLock(async () => fn(await this.store.load()));
  }
  query(fn) {
    return this.workData.locked((state) => fn(state), true);
  }
  async catalog() {
    return this.store.withPublishedView(async () => {
      const state = await this.store.readTransferIndex();
      return {
        ...catalog(Object.values(state.novels)),
        dataRoot: this.store.root,
        bindings: Object.keys(state.bindings).length
      };
    });
  }
  validate(value) {
    if (value.workspace) this.workData.validate(value.workspace);
    value.projects = value.projects.map((n) => {
      checkIds(n);
      const validated = { novels: {} };
      this.store.importNovel(validated, { backup: { format: "cuigengji", schemaVersion: 2, novel: n } });
      for (const c of [...Object.values(n.volumes), ...Object.values(n.chapters)])
        if (typeof c.title !== "string" || !c.title.trim() || !Number.isFinite(c.order))
          fail("\u7AE0\u8282\u6216\u5377\u7684\u540D\u79F0\u4E0E\u6392\u5E8F\u65E0\u6548");
      return validated.novels[n.id];
    });
    validateSharedPlans({ novels: Object.fromEntries(value.projects.map((n) => [n.id, n])) });
    return value;
  }
  inspect({ file, options = {} }) {
    const value = this.validate(recognize(file, options));
    if (options.intent === "preset")
      return inspection({ ...value, kind: "preset", projects: value.projects.filter((n) => n.preset), restorable: false });
    if (options.intent === "creativeMemory") {
      const projects = value.projects.filter((n) => n.memoryCollection ? n.memoryCollection.items.length : typeof n.creativeMemory === "string" ? n.creativeMemory.trim() : n.preset);
      const info = inspection({ ...value, kind: "preset", projects, restorable: false });
      return { ...info, memorySources: projects.map((n) => ({ id: n.id, name: n.title, items: memoryItems(n) })) };
    }
    if (options.intent === "memory")
      return inspection({
        ...value,
        kind: "memory",
        projects: value.projects.filter(
          (n) => Object.values(n.nodes).some((m) => !m.deleted) || Object.keys(n.memoryGroups || {}).length > 0
        ),
        restorable: false
      });
    if (options.intent === "planning")
      return inspection({
        ...value,
        kind: "planning",
        projects: value.projects.filter((n) => Boolean(n.planning || n.plan)),
        restorable: false
      });
    if (options.intent === "chapters")
      return inspection({
        ...value,
        kind: "chapters",
        projects: value.projects.filter((n) => Object.values(n.chapters).some((c) => !c.deleted)),
        restorable: false
      });
    return inspection(value);
  }
  options(value, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) fail("\u5BFC\u5165\u9009\u9879\u65E0\u6548");
    const intent = input.intent;
    const presetImport = intent === "preset";
    const memoryDocImport = intent === "creativeMemory";
    const intentKind = intent === "preset" || intent === "creativeMemory" ? "preset" : intent === "memory" || intent === "planning" || intent === "chapters" ? intent : null;
    const mode = input.mode ?? (intentKind ? "copy" : value.restorable ? "restore" : "copy");
    if (!["copy", "restore"].includes(mode) || input.targetId !== void 0 && input.targetId !== null && typeof input.targetId !== "string" || input.title !== void 0 && (typeof input.title !== "string" || !input.title.trim() || input.title.length > 500) || input.presetPolicy !== void 0 && !["append", "replace"].includes(input.presetPolicy))
      fail("\u5BFC\u5165\u65B9\u5F0F\u6216\u76EE\u6807\u65E0\u6548");
    const defaultNovel = intent === "preset" ? value.projects.find((n) => n.preset) : intent === "creativeMemory" ? value.projects.find((n) => n.preset || n.memoryCollection?.items.length || typeof n.creativeMemory === "string" && n.creativeMemory.trim()) : intent === "memory" ? value.projects.find(
      (n) => Object.values(n.nodes).some((m) => !m.deleted) || Object.keys(n.memoryGroups || {}).length > 0
    ) : intent === "planning" ? value.projects.find((n) => Boolean(n.planning || n.plan)) : intent === "chapters" ? value.projects.find((n) => Object.values(n.chapters).some((c) => !c.deleted)) : value.projects[0];
    const selection = input.selection ?? {
      kind: intentKind ?? (value.kind === "workspace" && mode === "copy" ? "works" : value.kind),
      novelId: defaultNovel?.id,
      includeDependencies: !(presetImport || memoryDocImport)
    };
    if (presetImport && (mode !== "copy" || selection.kind !== "preset" || !input.targetId))
      fail("\u4ECE\u5199\u4F5C\u9884\u8BBE\u5165\u53E3\u5BFC\u5165\u65F6\uFF0C\u53EA\u80FD\u5C06\u9884\u8BBE\u4FDD\u5B58\u5230\u5DF2\u6709\u7684\u76EE\u6807\u4F5C\u54C1\u3002");
    if (memoryDocImport && (mode !== "copy" || selection.kind !== "preset"))
      fail("\u5BFC\u5165\u521B\u4F5C\u8BB0\u5FC6\u65F6\u8BF7\u9009\u62E9\u53EF\u5BFC\u5165\u7684\u521B\u4F5C\u8BB0\u5FC6\u6216\u5199\u4F5C\u9884\u8BBE\u5185\u5BB9\u3002");
    if (intent === "memory" && (mode !== "copy" || selection.kind !== "memory"))
      fail("\u4ECE\u8BBE\u5B9A\u5165\u53E3\u5BFC\u5165\u65F6\uFF0C\u53EA\u80FD\u5BFC\u5165\u8BBE\u5B9A\u8D44\u6599\u3002");
    if (intent === "planning" && (mode !== "copy" || selection.kind !== "planning"))
      fail("\u4ECE\u89C4\u5212\u5165\u53E3\u5BFC\u5165\u65F6\uFF0C\u53EA\u80FD\u5BFC\u5165\u89C4\u5212\u753B\u5E03\u3002");
    if (intent === "chapters" && (mode !== "copy" || selection.kind !== "chapters"))
      fail("\u6309\u6B63\u6587\u5BFC\u5165\u65F6\uFF0C\u53EA\u80FD\u5BFC\u5165\u6B63\u6587\u7AE0\u8282\u3002");
    if (mode === "restore" && !value.restorable) fail("\u8FD9\u4E2A\u6587\u4EF6\u662F\u53EF\u590D\u7528\u5185\u5BB9\uFF0C\u8BF7\u9009\u62E9\u6DFB\u52A0\u5230\u4F5C\u54C1");
    if (mode === "restore" && !["works", "workspace"].includes(selection.kind))
      fail("\u6062\u590D\u5907\u4EFD\u9700\u8981\u5B8C\u6574\u4F5C\u54C1\uFF1B\u5C40\u90E8\u5185\u5BB9\u8BF7\u9009\u62E9\u6DFB\u52A0\u5230\u4F5C\u54C1");
    if (mode === "copy" && selection.kind === "workspace") fail("\u6DFB\u52A0\u5230\u4F5C\u54C1\u65F6\u8BF7\u9009\u62E9\u5177\u4F53\u5185\u5BB9");
    if (mode === "restore" && input.targetId) fail("\u5907\u4EFD\u6062\u590D\u4F7F\u7528\u539F\u4F5C\u54C1 ID\uFF0C\u8BF7\u4E0D\u8981\u6307\u5B9A\u76EE\u6807\u4F5C\u54C1");
    if (mode === "copy" && selection.kind === "works" && input.targetId)
      fail("\u5B8C\u6574\u4F5C\u54C1\u4F1A\u65B0\u5EFA\u4E3A\u4F5C\u54C1\uFF1B\u6DFB\u52A0\u5C40\u90E8\u5185\u5BB9\u65F6\u8BF7\u9009\u62E9\u6B63\u6587\u3001\u8BBE\u5B9A\u6216\u89C4\u5212");
    return {
      mode,
      targetId: input.targetId || null,
      title: input.title?.trim(),
      selection: copy(selection),
      presetPolicy: input.presetPolicy || "append",
      ...intent ? { intent } : {},
      ...value.orderId ? { orderId: value.orderId } : {}
    };
  }
  async plan(state, recognized, options) {
    if (options.mode === "copy" && options.targetId && state.novels[options.targetId]?.archived)
      fail("\u76EE\u6807\u4F5C\u54C1\u5728\u56DE\u6536\u7AD9\uFF0C\u8BF7\u5148\u6062\u590D\u4F5C\u54C1", "NOVEL_RECYCLED");
    const slice = options.selection.kind === "workspace" ? { projects: recognized.projects, dependencies: [], warnings: [] } : selectProjects(recognized.projects, options.selection);
    const conflicts = [], skipped = [], warnings = [...recognized.warnings, ...slice.warnings];
    let target = options.mode === "restore" ? "\u6062\u590D\u539F\u4F5C\u54C1\u4E0E\u7248\u672C" : options.targetId ? state.novels[options.targetId]?.title ?? fail("\u76EE\u6807\u4F5C\u54C1\u5DF2\u4E0D\u5B58\u5728") : "\u65B0\u5EFA\u4F5C\u54C1";
    let workspacePlan;
    if (options.selection.kind === "workspace") {
      workspacePlan = await this.workData.plan(state, recognized.workspace);
      conflicts.push(...workspacePlan.report.conflicts);
      skipped.push(...workspacePlan.report.skipped);
      target = "\u6062\u590D\u5B8C\u6574\u5DE5\u4F5C\u5E93";
    } else if (options.mode === "restore") {
      const validated = { novels: { ...state.novels } };
      for (const n of slice.projects) {
        try {
          const result = this.store.importNovel(validated, {
            backup: { format: "cuigengji", schemaVersion: 2, novel: n }
          });
          if (!result.imported) skipped.push(n.title);
        } catch (e) {
          if (e.code === "IMPORT_CONFLICT")
            conflicts.push(`\u201C${n.title}\u201D\u5DF2\u6709\u4E0D\u540C\u5185\u5BB9\uFF0C\u4E0D\u80FD\u8986\u76D6`);
          else throw e;
        }
      }
    } else {
      if (options.intent === "creativeMemory") {
        const existingMemory = options.targetId ? memoryText(state.novels[options.targetId]).trim() : "";
        if (options.targetId) {
          target += " \xB7 \u521B\u4F5C\u8BB0\u5FC6";
          warnings.push(
            existingMemory ? options.presetPolicy === "replace" ? "\u5F53\u524D\u521B\u4F5C\u8BB0\u5FC6\u5C06\u88AB\u66FF\u6362\uFF0C\u65E7\u5185\u5BB9\u4FDD\u7559\u5728\u5BFC\u5165\u524D\u5907\u4EFD\u4E2D\u3002" : "\u5185\u5BB9\u5C06\u8FFD\u52A0\u5230\u5F53\u524D\u521B\u4F5C\u8BB0\u5FC6\u672B\u5C3E\uFF0C\u4FDD\u7559\u539F\u6709\u6761\u76EE\u3002" : "\u5185\u5BB9\u5C06\u5199\u5165\u76EE\u6807\u4F5C\u54C1\u7684\u300C\u521B\u4F5C\u8BB0\u5FC6\u300D\uFF0C\u5BFC\u5165\u540E\u7ACB\u5373\u5728\u300C\u8BB0\u5FC6\u300D\u9875\u53EF\u89C1\u5E76\u751F\u6548\u3002"
          );
        } else {
          target = `\u65B0\u5EFA\u4F5C\u54C1\uFF08\u521B\u4F5C\u8BB0\u5FC6\uFF09\uFF1A${options.title || slice.projects.map((n) => n.title).join("\u3001")}`;
          warnings.push("\u5C06\u65B0\u5EFA\u4F5C\u54C1\u5E76\u5199\u5165\u300C\u521B\u4F5C\u8BB0\u5FC6\u300D\uFF0C\u5BFC\u5165\u540E\u5728\u300C\u8BB0\u5FC6\u300D\u9875\u7ACB\u5373\u53EF\u89C1\u5E76\u751F\u6548\u3002");
        }
      } else {
        warnings.push("\u5BFC\u5165\u8BBE\u5B9A\u9700\u8981\u91CD\u65B0\u786E\u8BA4\uFF1B\u5199\u4F5C\u9884\u8BBE\u6574\u4F53\u505C\u7528\uFF0C\u6838\u5BF9\u540E\u518D\u542F\u7528\u3002");
        if (slice.projects.some((n) => n.planning || n.plan))
          warnings.push("\u89C4\u5212\u4F1A\u52A0\u5165\u4E3A\u72EC\u7ACB\u753B\u5E03\uFF0C\u4FDD\u7559\u8282\u70B9\u3001\u8FDE\u7EBF\u3001\u8BA8\u8BBA\u6846\u548C\u4FBF\u7B7E\u3002");
        if (options.targetId && slice.projects.some((n) => n.preset) && state.novels[options.targetId].preset)
          warnings.push(
            options.presetPolicy === "replace" ? "\u5F53\u524D\u9884\u8BBE\u5C06\u88AB\u66FF\u6362\uFF0C\u65E7\u5185\u5BB9\u4FDD\u7559\u5728\u5BFC\u5165\u524D\u5907\u4EFD\u4E2D\u3002" : "\u63D0\u793A\u8BCD\u5C06\u8FFD\u52A0\u5230\u5F53\u524D\u9884\u8BBE\u672B\u5C3E\uFF0C\u4FDD\u7559\u539F\u6709\u6761\u76EE\u548C\u5F00\u5173\u3002"
          );
        if (options.targetId && options.selection.kind === "preset" && typeof state.novels[options.targetId]?.creativeMemory === "string")
          warnings.push("\u76EE\u6807\u4F5C\u54C1\u5DF2\u542F\u7528\u300C\u521B\u4F5C\u8BB0\u5FC6\u300D\uFF0C\u5BFC\u5165\u5230\u65E7\u7248\u9884\u8BBE\u4E0D\u4F1A\u6CE8\u5165 AI \u4F1A\u8BDD\uFF1B\u5982\u9700\u7ACB\u5373\u751F\u6548\uFF0C\u8BF7\u6539\u9009\u5BFC\u5165\u5230\u300C\u521B\u4F5C\u8BB0\u5FC6\u300D\u3002");
        if (!options.targetId) target += `\uFF1A${options.title || slice.projects.map((n) => n.title).join("\u3001")}`;
      }
      const memoryLimit = options.intent === "creativeMemory" ? (await readMemoryPolicy(this.store.root)).maxTokens : void 0;
      try {
        if (options.targetId) {
          const candidate = copy(state.novels[options.targetId]);
          for (const n of slice.projects) copyInto(n, candidate, options, memoryLimit);
          this.store.validateProject(candidate);
        } else for (const n of slice.projects) this.store.validateProject(copyWork(n, options, memoryLimit));
      } catch (e) {
        conflicts.push(e instanceof Error ? e.message : String(e));
      }
    }
    const local = options.mode === "restore" ? slice.projects.map((n) => [n.id, state.novels[n.id] ?? null]) : options.targetId ? state.novels[options.targetId] : null;
    const proof = hash(
      JSON.stringify({
        fingerprint: recognized.fingerprint,
        options,
        local,
        conflicts,
        ...workspacePlan ? {
          bindings: state.bindings,
          requests: state.requests,
          files: await this.workData.files(state.activity)
        } : {}
      })
    );
    const preview = {
      fingerprint: recognized.fingerprint,
      proof,
      label: recognized.label,
      counts: counts(slice.projects),
      dependencies: slice.dependencies,
      warnings: [...new Set(warnings)],
      conflicts,
      skipped,
      valid: !conflicts.length,
      target,
      samples: slice.projects.flatMap(
        (n) => options.selection.kind === "chapters" ? Object.values(n.chapters).map((c) => ({ title: c.title, content: c.content })) : options.selection.kind === "memory" ? Object.values(n.nodes).map((m) => ({ title: m.name, content: m.content })) : options.selection.kind === "planning" ? Object.values(n.planning?.nodes || {}).map((b) => ({
          title: b.title,
          content: b.content || b.summary
        })) : options.selection.kind === "preset" ? options.intent === "creativeMemory" ? [{ title: n.preset?.name || n.title || "\u521B\u4F5C\u8BB0\u5FC6", content: extractCreativeMemory(n) }].filter((s) => s.content) : n.preset?.blocks.map((b) => ({ title: b.name, content: b.content })) || [] : []
      ).slice(0, 3).map((sample) => ({
        ...sample,
        content: sample.content.slice(0, 600) + (sample.content.length > 600 ? "\u2026" : "")
      }))
    };
    return { recognized, options, slice, preview, workspacePlan };
  }
  async preview({ file, options = {} }) {
    const recognized = this.validate(recognize(file, options));
    return this.query(
      async (state) => (await this.plan(state, recognized, this.options(recognized, options))).preview
    );
  }
  async import({
    file,
    options = {},
    proof,
    requestId
  }, actor = {}) {
    if (typeof proof !== "string" || !proof || typeof requestId !== "string" || !requestId.trim() || requestId.length > 512)
      fail("\u8BF7\u5148\u9884\u89C8\uFF0C\u518D\u786E\u8BA4\u5BFC\u5165");
    return this.locked(async (state) => {
      const recognized = this.validate(recognize(file, options)), normalized = this.options(recognized, options);
      const signature = hash(
        JSON.stringify({
          action: "transfer.import",
          fingerprint: recognized.fingerprint,
          options: normalized,
          sessionId: actor.sessionId || null
        })
      );
      const requestKey = hash(requestId), receiptKey = hash(`transfer:${recognized.fingerprint}:${JSON.stringify(normalized)}`);
      if (own(state.requests, requestKey)) {
        if (state.requests[requestKey].signature !== signature)
          fail("requestId \u5DF2\u7528\u4E8E\u5176\u4ED6\u8BF7\u6C42", "REQUEST_ID_REUSED");
        if (state.requests[requestKey].cleaned)
          fail("\u6B64\u5BFC\u5165\u7ED3\u679C\u5DF2\u968F\u6E05\u7406\u79FB\u9664\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u540E\u53D1\u8D77\u65B0\u7684\u5BFC\u5165", "REQUEST_EXPIRED");
        return { ...copy(state.requests[requestKey].result), repeated: true };
      }
      if (normalized.mode === "copy" && own(state.requests, receiptKey) && !state.requests[receiptKey].cleaned)
        return { ...copy(state.requests[receiptKey].result), repeated: true };
      const plan = await this.plan(state, recognized, normalized);
      if (!plan.preview.valid)
        fail("\u5B58\u5728\u51B2\u7A81\uFF0C\u672A\u5BFC\u5165\uFF1A" + plan.preview.conflicts.join("\uFF1B"), "IMPORT_CONFLICT");
      if (proof !== plan.preview.proof) fail("\u9884\u89C8\u540E\u5185\u5BB9\u6216\u76EE\u6807\u4F5C\u54C1\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u5BFC\u5165\u9884\u89C8", "CONFLICT");
      if (plan.workspacePlan) {
        const incoming = plan.workspacePlan.payload.state;
        if (own(incoming.requests, requestKey)) fail("requestId \u5DF2\u7528\u4E8E\u5907\u4EFD\u4E2D\u7684\u5176\u4ED6\u8BF7\u6C42", "REQUEST_ID_REUSED");
        const novelIds2 = Object.keys(incoming.novels);
        const added = novelIds2.filter((id) => !own(state.novels, id)).map((id) => incoming.novels[id]);
        return this.workData.restoreLocked(state, plan.workspacePlan, "transfer", (backupDir2) => {
          const result2 = { novelIds: novelIds2, counts: counts(added), skipped: plan.preview.skipped, backupDir: backupDir2 };
          state.requests[requestKey] = {
            signature,
            result: copy(result2),
            timestamp: (/* @__PURE__ */ new Date()).toISOString()
          };
          return result2;
        });
      }
      const draft = copy(state), imported = [], novelIds = [];
      const memoryLimit = plan.options.intent === "creativeMemory" ? (await readMemoryPolicy(this.store.root)).maxTokens : void 0;
      if (plan.options.mode === "restore") {
        for (const n of plan.slice.projects) {
          const result2 = this.store.importNovel(draft, {
            backup: { format: "cuigengji", schemaVersion: 2, novel: n }
          });
          novelIds.push(result2.id);
          if (result2.imported) imported.push(draft.novels[result2.id]);
        }
      } else if (plan.options.targetId) {
        const target = draft.novels[plan.options.targetId];
        for (const n of plan.slice.projects) copyInto(n, target, plan.options, memoryLimit);
        this.store.validateProject(target);
        novelIds.push(target.id);
        imported.push(...plan.slice.projects);
      } else {
        for (const source of plan.slice.projects) {
          const n = copyWork(source, plan.options, memoryLimit);
          this.store.validateProject(n);
          draft.novels[n.id] = n;
          novelIds.push(n.id);
          imported.push(source);
        }
      }
      for (const id of novelIds) this.store.validateProject(draft.novels[id]);
      const backupDir = await this.workData.backupBefore(state, "transfer");
      const result = {
        novelIds,
        counts: counts(imported),
        skipped: plan.preview.skipped,
        backupDir
      };
      draft.requests[requestKey] = { signature, result: copy(result), timestamp: (/* @__PURE__ */ new Date()).toISOString() };
      if (plan.options.mode === "copy")
        draft.requests[receiptKey] = { signature, result: copy(result), timestamp: (/* @__PURE__ */ new Date()).toISOString() };
      Object.assign(state, draft);
      await this.store.save(state);
      return result;
    });
  }
  async exportPreview({ selection, format = "package" }) {
    if (selection.kind === "workspace")
      return this.query((state) => ({
        counts: counts(Object.values(state.novels)),
        dependencies: [],
        warnings: ["\u5305\u542B\u6240\u6709\u4F5C\u54C1\u3001\u56DE\u6536\u7AD9\u4E0E\u5386\u53F2\u3001\u4F1A\u8BDD\u7ED1\u5B9A\u3001\u8BF7\u6C42\u8BB0\u5F55\u548C\u65E5\u5FD7\u3002DSH \u804A\u5929\u4E0E API \u914D\u7F6E\u4E0D\u5728\u6B64\u5907\u4EFD\u4E2D\u3002"]
      }));
    return this.query((state) => {
      this.checkFormat(selection, format);
      const slice = selectProjects(Object.values(state.novels), selection);
      return { counts: counts(slice.projects), dependencies: slice.dependencies, warnings: slice.warnings };
    });
  }
  checkFormat(selection, format) {
    if (!["package", "txt", "md"].includes(format)) fail("\u5BFC\u51FA\u683C\u5F0F\u65E0\u6548");
    if (format !== "package" && selection.kind !== "chapters") fail("\u8FD9\u4E2A\u8303\u56F4\u8BF7\u4F7F\u7528\u50AC\u66F4\u59EC\u6570\u636E\u5305\u5BFC\u51FA");
  }
  async export({
    selection,
    format = "package"
  }) {
    this.checkFormat(selection, format);
    if (selection.kind === "workspace")
      return {
        filename: `\u50AC\u66F4\u59EC\u5DE5\u4F5C\u5E93-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.json`,
        mime: "application/json",
        content: JSON.stringify(await this.workData.export(), null, 2)
      };
    return this.query((state) => {
      const slice = selectProjects(Object.values(state.novels), selection);
      const name = (slice.projects.length === 1 ? slice.projects[0].title : `${slice.projects.length}\u90E8\u4F5C\u54C1`).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 100);
      const label = { works: "\u4F5C\u54C1", chapters: "\u6B63\u6587", memory: "\u8BBE\u5B9A", planning: "\u89C4\u5212", preset: "\u5199\u4F5C\u9884\u8BBE" }[selection.kind];
      if (format === "package")
        return {
          filename: `${name}-${label}.cuigengji.json`,
          mime: "application/json",
          content: JSON.stringify(dataPackage(slice, selection.kind), null, 2)
        };
      const n = slice.projects[0], originalNovel = state.novels[n.id], fullEntries = originalNovel ? catalog([originalNovel]).books[0].chapters : catalog([n]).books[0].chapters, fullIndex = new Map(fullEntries.map((entry, idx) => [entry.id, idx + 1])), entries = catalog([n]).books[0].chapters;
      const sections = entries.map((entry, i) => {
        const ch = n.chapters[entry.id], title = ch.title.replace(/[\r\n]/g, " "), number = fullIndex.get(entry.id) ?? i + 1;
        return `${format === "md" ? "## " + title : /^第[零〇一二三四五六七八九十百千万两\d]+[章节回]/.test(title) ? title : `\u7B2C${number}\u7AE0 ${title}`}

${ch.content}`;
      });
      const content = (format === "md" ? `# ${n.title.replace(/[\r\n]/g, " ")}

` : "") + sections.join("\n\n");
      const totalActive = fullEntries.length;
      const suffix = entries.length === 1 && totalActive > 1 ? n.chapters[entries[0].id].title.replace(/[<>:"/\\|?*\u0000-\u001f\r\n]/g, "-").trim().slice(0, 60) || "\u5355\u7AE0\u6B63\u6587" : entries.length < totalActive ? `\u6B63\u6587(${entries.length}\u7AE0)` : "\u6B63\u6587";
      return {
        filename: `${name}-${suffix}.${format}`,
        mime: format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8",
        content: "\uFEFF" + content + "\n"
      };
    });
  }
}
export {
  TransferService
};
