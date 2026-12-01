import { AsyncLocalStorage } from "node:async_hooks";
import { assertWritableHead } from "../../../platform/files/storage-head.js";
import { checkOccupancy } from "../transactions/run-occupancy.js";
import { mkdir, readdir, lstat, realpath, cp } from "node:fs/promises";
import { resolve, relative, isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { workspaceDigest } from "../records/workspace-summary.js";
import { createUpgradeBackup, backupParent, verifyUpgradeBackup } from "../upgrade/backup.js";
import { errorInfo } from "../../../platform/errors.js";
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
import { within } from "../../../platform/files/paths.js";
class LibraryRoots {
  current;
  readers = 0;
  changing = false;
  generation = 0;
  incarnation = randomUUID();
  get libraryEpoch() {
    return this.incarnation + "/" + this.generation;
  }
  admitted = new AsyncLocalStorage();
  idle;
  switching;
  afterSwitch() {
    return this.switching;
  }
  drain = async () => {
  };
  recent;
  busy = () => false;
  changed = async () => {
  };
  options;
  open;
  constructor(root, open, options = {}) {
    this.options = options;
    this.open = open;
    const resolved = resolve(root), recent = [...new Set((options.recent || []).map((path) => resolve(path)))];
    this.current = this.open(resolved, { allowCreate: !recent.some((path) => relative(path, resolved) === "") });
    this.recent = [.../* @__PURE__ */ new Set([resolved, ...recent])].slice(0, 8);
  }
  configure({ busy, changed, drain }) {
    this.busy = busy;
    this.changed = changed;
    if (drain) this.drain = drain;
  }
  async use(fn) {
    if (this.admitted.getStore()?.active) return fn();
    if (this.changing) fail("LIBRARY_CHANGING", "\u4F5C\u54C1\u5E93\u6B63\u5728\u5207\u6362\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
    this.readers++;
    const lease = { active: true };
    try {
      return await this.admitted.run(lease, fn);
    } catch (error) {
      this.current.maintenance.invalidate?.(error);
      if (error instanceof Error && ["CORRUPT_STORE", "DATA_ROOT_MISSING", "UPGRADE_SOURCE_MISSING"].includes(errorInfo(error).code)) Object.assign(error, { details: { dataRoot: this.current.store.root, stage: "operation", ...errorInfo(error).details } });
      throw error;
    } finally {
      lease.active = false;
      if (--this.readers === 0) this.idle?.();
    }
  }
  proxy(key) {
    return new Proxy({}, { get: (_target, name) => {
      const service = this.current[key], value = service[name];
      return typeof value === "function" ? value.bind(service) : value;
    } });
  }
  async status() {
    const current = this.current;
    let status;
    try {
      await current.store.checkLocation();
      status = await current.workData.status();
    } catch (error) {
      const info = errorInfo(error);
      const hasIndexCopy = info.code === "UPGRADE_SOURCE_MISSING" && await lstat(join(current.store.root, "runtime/library-index-copy.json")).then((s) => s.isFile(), () => false);
      status = { dataRoot: current.store.root, novels: null, books: [], error: info, hasIndexCopy };
    }
    return { ...status, recent: this.recent, changing: this.changing, generation: this.generation, libraryEpoch: this.libraryEpoch, canChange: Boolean(this.options.persist) };
  }
  async inspect(input) {
    if (typeof input !== "string" || !input.trim() || !isAbsolute(input)) return fail("INVALID_INPUT", "\u8BF7\u9009\u62E9\u7EDD\u5BF9\u8DEF\u5F84\u7684\u6587\u4EF6\u5939");
    const path = resolve(input);
    let names;
    try {
      const stat = await lstat(path);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return fail("INVALID_PATH", "\u8BF7\u9009\u62E9\u5B9E\u9645\u6587\u4EF6\u5939\uFF0C\u4E0D\u80FD\u4F7F\u7528\u6587\u4EF6\u6216\u94FE\u63A5\u76EE\u5F55");
      names = await readdir(path);
    } catch (error) {
      if (error.code === "ENOENT") return { path, kind: "empty", exists: false };
      throw error;
    }
    if (!names.length) return { path, kind: "empty", exists: true };
    if (!names.includes("library.json") && !names.includes("store.json") && !names.includes("store.pending.json")) return fail("INVALID_LIBRARY", "\u8FD9\u4E2A\u6587\u4EF6\u5939\u4E0D\u662F\u4F5C\u54C1\u5E93\uFF0C\u4E5F\u4E0D\u662F\u7A7A\u6587\u4EF6\u5939");
    const { store } = this.open(path, { allowCreate: false }), release = await store.acquire();
    try {
      if ((await readdir(path)).includes("transaction.pending.json")) return { path, kind: "existing", exists: true, recoveryPending: true };
      const state = await store.readStoredWorkspace();
      return { path, kind: "existing", exists: true, books: Object.values(state.novels).map((row) => ({ id: row.id, title: row.title, archived: Boolean(row.archived) })) };
    } finally {
      await release();
    }
  }
  async change(args) {
    if (!["switch", "create", "migrate"].includes(args.mode) || args.confirm !== true) return fail("INVALID_INPUT", "\u8BF7\u5148\u68C0\u67E5\u76EE\u6807\u76EE\u5F55\u5E76\u786E\u8BA4\u64CD\u4F5C");
    if (!this.options.persist) return fail("CONFIG_UNAVAILABLE", "\u5F53\u524D DSH \u672A\u63D0\u4F9B\u63D2\u4EF6\u914D\u7F6E\u4FDD\u5B58\u80FD\u529B\uFF0C\u8BF7\u66F4\u65B0 DSH \u540E\u91CD\u8BD5");
    if (this.changing || this.busy() || this.admitted.getStore()?.active) return fail("LIBRARY_BUSY", "\u8BF7\u5148\u4FDD\u5B58\u7F16\u8F91\uFF0C\u7B49\u5F85\u6B63\u5728\u8FDB\u884C\u7684\u5199\u4F5C\u6216\u6570\u636E\u64CD\u4F5C\u7ED3\u675F\u540E\u518D\u5207\u6362\u4F5C\u54C1\u5E93");
    this.changing = true;
    let done;
    this.switching = new Promise((resolve2) => {
      done = resolve2;
    });
    try {
      if (this.readers) await new Promise((resolve2) => {
        this.idle = resolve2;
      });
      await this.drain();
      const old = this.current;
      if (args.mode === "migrate") await old.maintenance.ensureReady();
      const source = await realpath(old.store.root).catch((error) => {
        if (error.code === "ENOENT") return resolve(old.store.root);
        throw error;
      }), target = await this.inspect(args.path);
      if (args.mode === "switch" && target.kind !== "existing") return fail("INVALID_LIBRARY", "\u5207\u6362\u4F5C\u54C1\u5E93\u9700\u8981\u9009\u62E9\u5DF2\u6709\u4F5C\u54C1\u5E93");
      if (args.mode !== "switch" && target.kind !== "empty") return fail("DIRECTORY_NOT_EMPTY", "\u65B0\u5EFA\u6216\u8FC1\u79FB\u9700\u8981\u7A7A\u6587\u4EF6\u5939\uFF0C\u5DF2\u6709\u5185\u5BB9\u4F1A\u4FDD\u7559");
      if (within(source, target.path) || within(target.path, source)) return fail("INVALID_PATH", "\u65B0\u65E7\u4F5C\u54C1\u5E93\u4E0D\u80FD\u662F\u76F8\u540C\u76EE\u5F55\u6216\u4E92\u76F8\u5D4C\u5957\u7684\u76EE\u5F55");
      const sourceExists = () => lstat(source).then(() => true, (error) => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      if (await sourceExists()) {
        const lock = await old.store.acquire();
        try {
          await lock.run(() => checkOccupancy(source, "library.change"));
        } finally {
          await lock();
        }
      }
      if (args.mode !== "switch") await mkdir(target.path, { recursive: true });
      const destination = await realpath(target.path);
      if (within(source, destination) || within(destination, source)) return fail("INVALID_PATH", "\u65B0\u65E7\u4F5C\u54C1\u5E93\u4E0D\u80FD\u662F\u76F8\u540C\u76EE\u5F55\u6216\u4E92\u76F8\u5D4C\u5957\u7684\u76EE\u5F55");
      let expected, activity, sourceCommit;
      if (args.mode === "migrate") {
        const release = await old.store.acquire();
        try {
          await release.run(async () => {
            await old.store.transaction.recover();
            await checkOccupancy(source, "library.change");
            const state = await old.store.load();
            expected = workspaceDigest(state);
            activity = JSON.stringify(state.activity);
            sourceCommit = (await assertWritableHead(source))?.txId;
            const backup = join(backupParent(source), `${Date.now()}-${randomUUID()}`);
            const manifest = await createUpgradeBackup(source, backup);
            await verifyUpgradeBackup(source, backup);
            if (manifest.entries.some((entry) => entry.kind === "link")) return fail("LINKED_LIBRARY", "\u4F5C\u54C1\u5E93\u4E2D\u542B\u94FE\u63A5\u6587\u4EF6\uFF0C\u8BF7\u5148\u5C06\u5176\u6574\u7406\u4E3A\u5B9E\u9645\u6587\u4EF6\u540E\u8FC1\u79FB");
            if ((await readdir(destination)).length) return fail("DIRECTORY_NOT_EMPTY", "\u76EE\u6807\u6587\u4EF6\u5939\u5DF2\u6709\u5185\u5BB9\uFF0C\u8FC1\u79FB\u5DF2\u505C\u6B62\uFF1B\u539F\u4F5C\u54C1\u5E93\u548C\u5907\u4EFD\u4FDD\u7559");
            for (const name of await readdir(join(backup, "data"))) await cp(join(backup, "data", name), join(destination, name), { recursive: true, errorOnExist: true, force: false });
          });
        } finally {
          await release();
        }
      }
      const next = this.open(destination, { allowCreate: args.mode === "create" });
      await next.maintenance.ensureReady();
      if (expected) {
        const release = await next.store.acquire();
        try {
          await release.run(async () => {
            const state = await next.store.load();
            if (workspaceDigest(state) !== expected || JSON.stringify(state.activity) !== activity) return fail("MIGRATION_MISMATCH", "\u8FC1\u79FB\u6821\u9A8C\u672A\u901A\u8FC7\uFF0C\u7EE7\u7EED\u4F7F\u7528\u539F\u4F5C\u54C1\u5E93\uFF1B\u65B0\u76EE\u5F55\u548C\u5907\u4EFD\u5747\u5DF2\u4FDD\u7559");
          });
        } finally {
          await release();
        }
      }
      const recent = [.../* @__PURE__ */ new Set([destination, ...this.recent])].slice(0, 8);
      const switchRoot = async () => {
        if (this.busy()) fail("LIBRARY_BUSY", "\u4F1A\u8BDD\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u5148\u505C\u6B62\u540E\u5207\u6362\u4F5C\u54C1\u5E93");
        await this.options.persist(destination, recent);
        this.current = next;
        this.recent = recent;
        this.generation++;
      };
      if (await sourceExists()) {
        const lock = await old.store.acquire();
        try {
          await lock.run(async () => {
            await checkOccupancy(source, "library.change");
            if (expected && sourceCommit !== (await assertWritableHead(source))?.txId) fail("LIBRARY_CHANGED", "\u590D\u5236\u671F\u95F4\u539F\u4F5C\u54C1\u5E93\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u8FC1\u79FB");
            await switchRoot();
          });
        } finally {
          await lock();
        }
      } else await switchRoot();
      let warning;
      try {
        await this.changed();
      } catch {
        warning = "\u4F5C\u54C1\u5E93\u5DF2\u5207\u6362\uFF0C\u90E8\u5206\u8FDE\u63A5\u9700\u8981\u5237\u65B0\u540E\u91CD\u65B0\u8FDE\u63A5\u3002";
      }
      return { ...await this.status(), changing: false, ...warning ? { warning } : {} };
    } finally {
      this.changing = false;
      this.idle = void 0;
      this.switching = void 0;
      done();
    }
  }
}
export {
  LibraryRoots
};
