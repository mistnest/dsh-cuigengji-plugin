import { AsyncLocalStorage } from "node:async_hooks";
import { physicalRoot } from "./root-identity.js";
import { mkdir, readdir, lstat, readFile, unlink, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { errorInfo } from "../errors.js";
import { assertWritableHead, recoverHeadHandoff } from "./storage-head.js";
function ancestor(key) {
  for (let owner = context.getStore(); owner; owner = owner.parent) if (owner.key === key) return owner;
}
const registryKey = Symbol.for("cuigengji.storage.lock.v2");
const realm = globalThis;
const { context, operations, queues, swept } = realm[registryKey] ??= {
  context: new AsyncLocalStorage(),
  operations: new AsyncLocalStorage(),
  queues: /* @__PURE__ */ new Map(),
  swept: /* @__PURE__ */ new Set()
};
function serial(owner, work) {
  if (!owner.active) throw Error("Expired storage lock");
  if (operations.getStore() === owner) throw fail("LOCK_REENTRANT", "\u4E0D\u80FD\u5728\u5B89\u88C5\u540C\u4E00\u6839\u4E8B\u52A1\u671F\u95F4\u542F\u52A8\u53E6\u4E00\u4E8B\u52A1");
  const task = owner.tail.then(() => operations.run(owner, work));
  owner.tail = task.then(() => {
  }, () => {
  });
  return task;
}
const code = (e) => errorInfo(e).code;
const fail = (code2, message, details) => Object.assign(new Error(message), { code: code2, details });
const busy = (key, start, backend) => fail("STORE_BUSY", "\u4F5C\u54C1\u5E93\u6B63\u88AB\u5360\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5", { domain: key, backend, waitMs: Math.round(performance.now() - start) });
async function admit(key, start, timeout, signal) {
  const queue = queues.get(key) ?? [];
  queues.set(key, queue);
  let grant;
  await new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      finish();
      const i = queue.indexOf(grant);
      if (i >= 0) queue.splice(i, 1);
      reject(signal?.aborted ? signal.reason : busy(key, start, "fifo"));
    };
    grant = () => {
      finish();
      resolve();
    };
    const timer = setTimeout(cancel, Math.max(0, start + timeout - performance.now()));
    signal?.addEventListener("abort", cancel, { once: true });
    queue.push(grant);
    if (queue.length === 1) grant();
  });
  return () => {
    queue.shift();
    if (queue.length) queue[0]();
    else queues.delete(key);
  };
}
function socketLock(path, unref = false) {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", reject);
    server.listen({ path, exclusive: true }, () => {
      if (unref) server.unref();
      resolve(() => new Promise((done, failed) => server.close((error) => error ? failed(error) : done())));
    });
  });
}
async function trySqliteWriter(root) {
  const { DatabaseSync } = await import("node:sqlite");
  await mkdir(join(root, "runtime"), { recursive: true, mode: 448 });
  const db = new DatabaseSync(join(root, "runtime", "control.sqlite"), { timeout: 0 });
  try {
    db.exec("BEGIN IMMEDIATE");
  } catch (error) {
    db.close();
    throw error;
  }
  return async () => {
    try {
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  };
}
async function hostCredential(root, epoch) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(epoch)) throw Error("Invalid host epoch");
  try {
    if (process.platform === "win32" || process.platform === "linux") {
      const prefix = process.platform === "win32" ? "\\\\.\\pipe\\" : "\0";
      return await socketLock(prefix + "cuigengji-host-" + epoch, true);
    }
    return await trySqliteWriter(join(root, "runtime", "clients", epoch));
  } catch (error) {
    if (code(error) === "EADDRINUSE" || [5, 6].includes(error.errcode ?? -1)) return void 0;
    throw error;
  }
}
const retired = /^\.dead-lock-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
async function removeLegacy(path) {
  try {
    if (!(await lstat(path)).isDirectory()) return false;
    const entries = await readdir(path, { withFileTypes: true });
    if (entries.some((e) => !(e.name === "owner" && e.isFile() || e.name === "reclaim" && e.isDirectory()))) return false;
    const owner = entries.some((e) => e.name === "owner"), claim = entries.some((e) => e.name === "reclaim");
    if (claim && (await readdir(join(path, "reclaim"))).length) return false;
    if (owner) {
      const raw = await readFile(join(path, "owner"), "utf8");
      const pid = Number(raw);
      if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(pid)) return false;
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        if (code(error) !== "ESRCH") return false;
      }
      if (await readFile(join(path, "owner"), "utf8") !== raw) return false;
      if (claim) await rmdir(join(path, "reclaim"));
      await unlink(join(path, "owner"));
    } else if (claim) await rmdir(join(path, "reclaim"));
    await rmdir(path);
    return true;
  } catch (error) {
    if (code(error) === "ENOENT") return !await lstat(path).catch((e) => {
      if (code(e) !== "ENOENT") throw e;
    });
    if (["ENOTEMPTY", "EEXIST", "EPERM", "EACCES", "EBUSY"].includes(code(error))) return false;
    throw error;
  }
}
async function acquireRoot(root, allowCreate, timeout, signal) {
  const start = performance.now();
  signal?.throwIfAborted();
  const { path, key, birthtimeNs } = await physicalRoot(root, allowCreate);
  signal?.throwIfAborted();
  if (ancestor(key)?.active) throw fail("LOCK_REENTRANT", "\u5F53\u524D\u4E8B\u52A1\u5DF2\u6301\u6709\u6B64\u4F5C\u54C1\u5E93\u7684\u5199\u9501");
  const leave = await admit(key, start, timeout, signal);
  let release;
  const backend = process.platform === "win32" ? "pipe" : process.platform === "linux" ? "abstract" : "sqlite";
  try {
    let wait = 2;
    let head;
    for (; ; ) {
      signal?.throwIfAborted();
      try {
        release ??= backend === "sqlite" ? await trySqliteWriter(path) : await socketLock((backend === "pipe" ? "\\\\.\\pipe\\" : "\0") + "cuigengji-lock-" + key);
        head = await assertWritableHead(path);
        if (await removeLegacy(join(path, ".lock"))) break;
      } catch (error) {
        if (!["EADDRINUSE", "EACCES"].includes(code(error)) && ![5, 6].includes(error.errcode ?? -1)) throw error;
      }
      const left = start + timeout - performance.now();
      if (left <= 0) throw busy(key, start, backend);
      await sleep(Math.min(left, wait * (0.5 + Math.random() * 0.5)), void 0, { signal });
      wait = Math.min(64, wait * 2);
    }
    await recoverHeadHandoff(path);
    const sweepKey = head && `${key}:${birthtimeNs}:${path}:${head.storeUUID}`;
    if (!sweepKey || !swept.has(sweepKey)) {
      let remaining = false;
      for (const name of await readdir(path)) if (retired.test(name) && !await removeLegacy(join(path, name))) remaining = true;
      if (sweepKey && !remaining) {
        if (swept.size >= 128) swept.delete(swept.values().next().value);
        swept.add(sweepKey);
      }
    }
    signal?.throwIfAborted();
    const owner = { key, active: true, tail: Promise.resolve(), parent: context.getStore() };
    return Object.assign(async () => {
      if (!owner.active) return;
      owner.active = false;
      try {
        await owner.tail;
        await release();
      } finally {
        leave();
      }
    }, { run: (operation) => {
      if (!owner.active) throw Error("Expired storage lock");
      return context.run(owner, operation);
    } });
  } catch (error) {
    try {
      await release?.();
    } finally {
      leave();
    }
    throw error;
  }
}
async function underRoot(root, work, allowCreate = true) {
  if (context.getStore()) {
    const owner = ancestor((await physicalRoot(root, allowCreate)).key);
    if (owner) return serial(owner, work);
  }
  const lock = await acquireRoot(root, allowCreate, 1e4);
  try {
    return await lock.run(() => serial(context.getStore(), work));
  } finally {
    await lock();
  }
}
export {
  acquireRoot,
  hostCredential,
  trySqliteWriter,
  underRoot
};
