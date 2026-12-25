import { createUpdates } from "./modules/access/dsh/updates.js";
import { exportResponse } from "./composition/export-response.js";
import { manageConnections } from "./modules/access/dsh/connections.js";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import z from "@deepseek-ai/schemastery";
import { MemoryBridge } from "./modules/access/mcp/client.js";
import { registerSkills } from "./modules/access/guidance/skills.js";
import { registerTools } from "./modules/access/dsh/tools.js";
import { registerPrompt } from "./modules/access/guidance/prompt.js";
import { readGuidance } from "./modules/access/guidance/read.js";
import { createSessionPolicy } from "./modules/access/dsh/session-policy.js";
import { registerRpcRoute } from "./modules/access/rpc/route.js";
import { ComposerQuoteBridge } from "./modules/author-ui/desktop/composer-quote-bridge.js";
import { LibraryService } from "./composition/library-runtime.js";
import { registerConversationActivity } from "./modules/access/dsh/conversation-activity.js";
import { DesktopPet } from "./modules/author-ui/desktop/desktop.js";
import { UsageService } from "./modules/usage/reports/service.js";
import { registerUsage } from "./modules/access/dsh/usage.js";
import { createExternalAccess } from "./composition/external-reader.js";
import { fileURLToPath } from "node:url";
const name = "cuigengji";
const inject = ["tools", "systemPrompt", "skills", "connection"];
const Config = z.object({
  dataRoot: z.string().default("").volatile(),
  recentLibraries: z.array(z.string()).default([]).volatile(),
  usageRoot: z.string().default("").volatile(),
  externalRoot: z.string().default("").volatile()
});
function defaultDataRoot() {
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA || homedir(), "cuigengji");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "cuigengji");
}
function configured(value) {
  if (value && typeof value === "object" && "get" in value) return value.get();
  return value;
}
async function apply(ctx, config = {}) {
  const recentLibraries = configured(config.recentLibraries) || [];
  const root = configured(config.dataRoot) || process.env.CUIGENGJI_DATA_ROOT || recentLibraries[0] || defaultDataRoot();
  const configEditor = ctx.get?.("configEditor");
  const editConfig = async (change) => {
    if (!configEditor) throw new Error("\u5BBF\u4E3B\u914D\u7F6E\u670D\u52A1\u4E0D\u53EF\u7528");
    const matches = configEditor.entries().filter((entry) => entry.options.name === "dsh-cuigengji-plugin" || entry.moduleNamespace?.apply === apply);
    if (matches.length !== 1) throw new Error("\u65E0\u6CD5\u552F\u4E00\u5B9A\u4F4D\u50AC\u66F4\u59EC\u63D2\u4EF6\u914D\u7F6E\uFF0C\u672A\u5207\u6362\u4F5C\u54C1\u5E93");
    await configEditor.edit(matches[0], change);
  };
  const libraries = new LibraryService(root, { recent: recentLibraries, persist: configEditor ? async (dataRoot, recentLibraries2) => {
    await editConfig((current) => ({ ...current, dataRoot, recentLibraries: recentLibraries2 }));
  } : void 0 });
  const store = libraries.proxy("store"), maintenance = libraries.proxy("maintenance");
  const sessionPolicy = createSessionPolicy({ store, use: (fn) => libraries.use(fn), ready: () => maintenance.ensureReady(), chatReady: () => maintenance.readyForChat(), invalidate: (error) => maintenance.invalidate(error) });
  const externalRoot = configured(config.externalRoot) || process.env.CUIGENGJI_EXTERNAL_ROOT || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "cuigengji", "external");
  const dispatch = (action, args, actor) => libraries.use(async () => {
    if (action.startsWith("external.")) {
      if (action === "external.create") await maintenance.ensureReady();
      return manageConnections(external, action, args, actor.sessionId);
    }
    return sessionPolicy.dispatch(action, args, actor);
  });
  const guidanceDispatch = (action, args, actor) => libraries.use(async () => {
    if (action !== "guidance.read") return sessionPolicy.dispatch(action, args, actor);
    return readGuidance({
      store: { dispatch: sessionPolicy.dispatch },
      actor,
      resolveBinding: sessionPolicy.resolveBinding,
      section: args?.section,
      novelId: args?.novelId
    });
  });
  const memory = new MemoryBridge(store, { dispatch: guidanceDispatch, resolveNovel: (...args) => libraries.use(() => sessionPolicy.resolveNovel(...args)), resolveBinding: (...args) => libraries.use(() => sessionPolicy.resolveBinding(...args)) });
  const workData = libraries.proxy("workData");
  const usageRoot = configured(config.usageRoot) || process.env.CUIGENGJI_USAGE_ROOT || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "cuigengji", "usage");
  const usage = new UsageService(usageRoot, ctx);
  const newExternal = () => createExternalAccess(libraries, { root: externalRoot, connectorPath: fileURLToPath(new URL("./modules/access/mcp/external-server.js", import.meta.url)), environment: process.versions["electron"] || process.env.ELECTRON_RUN_AS_NODE === "1" ? { ELECTRON_RUN_AS_NODE: "1" } : {} });
  let external = newExternal();
  ctx.effect(() => () => external.close());
  const petOptions = { usage, view: (read) => libraries.use(() => store.withPublishedView(read)) };
  let pet = new DesktopPet(store.root, dispatch, petOptions);
  const desktopPet = { sync: (args) => suspended ? Promise.resolve({ running: false }) : pet.sync(args) };
  const drainActivity = registerConversationActivity(ctx, libraries, () => maintenance.readyForChat());
  libraries.configure({ drain: drainActivity, busy: sessionPolicy.isWriting, changed: async () => {
    await Promise.all([...memory.sessions.keys()].map((id) => memory.disconnect(id)));
    await pet.close();
    pet = new DesktopPet(store.root, dispatch, petOptions);
    await sessionPolicy.clearFocusCache();
  } });
  ctx.effect(() => () => pet.close());
  const profile = ctx.get?.("profileContext");
  let disposed = false, suspended = false;
  let windowServer;
  async function openStandalone(sessionId, args, signal) {
    if (disposed || suspended) throw new Error("\u63D2\u4EF6\u6B63\u5728\u5173\u95ED\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5");
    const pending = windowServer ??= import("./modules/author-ui/desktop/standalone-window.js").then(({ StandaloneWindowServer }) => new StandaloneWindowServer(dispatchRpc, { version: () => libraries.windowVersion() }));
    const server = await pending;
    if (windowServer !== pending) throw new Error("\u63D2\u4EF6\u6B63\u5728\u5173\u95ED\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5");
    await server.open(sessionId, args, signal);
  }
  async function closeStandalone() {
    const pending = windowServer;
    windowServer = void 0;
    if (pending) await (await pending).close();
  }
  ctx.effect(() => () => {
    disposed = true;
    return closeStandalone();
  });
  const updates = createUpdates({
    get manager() {
      return ctx.get?.("pluginManager");
    },
    profile,
    isWriting: sessionPolicy.isWriting,
    release: async () => {
      suspended = true;
      await Promise.all([closeStandalone(), pet.close(), external.close()]);
    },
    resume: async () => {
      if (disposed || !suspended) return;
      suspended = false;
      pet = new DesktopPet(store.root, dispatch, petOptions);
      external = newExternal();
      await external.start();
    }
  });
  for (const type of ["update-state", "install-state", "install-log"]) {
    ctx.on("plugin-manager/" + type, (data) => updates.event(type, data));
  }
  const composerQuotes = new ComposerQuoteBridge();
  ctx.effect(() => () => composerQuotes.close());
  const dispatchRpc = registerRpcRoute(ctx, { openStandalone, updates, dispatch, exportResponse, workbenchView: (args, actor, signal) => store.workbenchView(args, actor, signal), get dataRoot() {
    return store.root;
  }, workData, transfer: libraries.proxy("transfer"), maintenance, desktopPet, libraries, usage, composerQuotes, get external() {
    return external;
  } });
  registerUsage(ctx, usage);
  const opening = maintenance.start();
  ctx.effect(() => async () => {
    await opening;
  });
  await memory.start();
  await external.start().catch((error) => ctx.logger?.warn?.("cuigengji external reader: " + error.message));
  ctx.effect(() => () => memory.close());
  ctx.provide("cuigengji", { store, dispatch, memory, maintenance, libraries, get external() {
    return external;
  } });
  registerSkills(ctx);
  registerPrompt(ctx, {
    store,
    resolveBinding: sessionPolicy.resolveBinding,
    readPromptState: sessionPolicy.readPromptState,
    use: (fn) => libraries.use(fn)
  });
  registerTools(ctx, { libraries, dispatch, guidanceDispatch, maintenance });
  sessionPolicy.register(ctx, memory);
  void opening.then((opened) => {
    if (opened.status !== "ready" || !configEditor || recentLibraries.some((path) => relative(path, opened.dataRoot) === "")) return;
    return editConfig((current) => {
      if (libraries.current.store.root !== opened.dataRoot) return current;
      const recent = [.../* @__PURE__ */ new Set([opened.dataRoot, ...current.recentLibraries || []])].slice(0, 8);
      return { ...current, recentLibraries: recent };
    });
  }).catch((error) => ctx.logger?.warn?.("\u65E0\u6CD5\u8BB0\u5F55\u6700\u8FD1\u7684\u4F5C\u54C1\u5E93\u76EE\u5F55\uFF1A" + (error instanceof Error ? error.message : String(error))));
}
export {
  Config,
  apply,
  inject,
  name
};
