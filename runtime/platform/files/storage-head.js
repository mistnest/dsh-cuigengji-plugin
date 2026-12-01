import { mkdir, open, readFile, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID, createHash } from "node:crypto";
import { physicalRoot } from "./root-identity.js";
import { parseJsonFile } from "./json-file.js";
import { errorInfo } from "../errors.js";
const projectWriter = 4;
const protocol = projectWriter;
const checksum = (value) => createHash("sha256").update(value).digest("hex");
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const damaged = (message) => Object.assign(new Error(message), { code: "CORRUPT_STORE" });
const tracked = /* @__PURE__ */ new Set(["library.json", "runtime/bindings.json", "activity/index.json", "store.json"]);
function shardDigests(previous, entries) {
  const shards = { ...previous?.shards };
  for (const [path, hash] of entries) if (tracked.has(path)) {
    if (hash === null) delete shards[path];
    else shards[path] = hash;
  }
  return shards;
}
const projectionKey = Symbol.for("cuigengji.storage.projections.v2");
const realm = globalThis;
const committed = realm[projectionKey] ??= /* @__PURE__ */ new Map();
async function barrier(dir) {
  try {
    const h = await open(dir, "r");
    try {
      await h.sync();
    } finally {
      await h.close();
    }
  } catch (error) {
    if (process.platform !== "win32" || !["EBADF", "EISDIR", "EINVAL", "ENOSYS", "ENOTSUP", "EPERM"].includes(errorInfo(error).code)) throw error;
  }
}
async function sharingRetry(operation) {
  const end = performance.now() + 2e3;
  for (let pause = 2; ; pause = Math.min(32, 2 * pause)) {
    try {
      return await operation();
    } catch (error) {
      if (process.platform !== "win32" || performance.now() >= end || !["EPERM", "EACCES", "EBUSY"].includes(errorInfo(error).code)) throw error;
      await delay(pause * (0.5 + Math.random()));
    }
  }
}
async function publish(path, content, onSharing) {
  const dir = dirname(path);
  const first = await mkdir(dir, { recursive: true, mode: 448 });
  if (first) for (let created = dir; ; created = dirname(created)) {
    await barrier(dirname(created));
    if (created === first || created === dirname(created)) break;
  }
  const stage = path + ".tmp-" + randomUUID();
  let promoted = false;
  try {
    const h = await open(stage, "wx", 384);
    try {
      await h.writeFile(content);
      await h.sync();
    } finally {
      await h.close();
    }
    await sharingRetry(async () => {
      try {
        await rename(stage, path);
      } catch (error) {
        if (onSharing && process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(errorInfo(error).code)) {
          await onSharing();
          onSharing = void 0;
        }
        throw error;
      }
    });
    promoted = true;
    await barrier(dir);
  } finally {
    if (!promoted) await unlink(stage).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
  }
}
async function optionalText(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (errorInfo(error).code !== "ENOENT") throw error;
    return null;
  }
}
function validate(s) {
  if (!s || !/^[a-f0-9]{64}$/.test(s.domain) || !(s.generation === 1 ? s.parentEpoch === null && s.parentTxId === null : uuid.test(s.parentEpoch ?? "") && uuid.test(s.parentTxId ?? "")) || !s.shards || Object.entries(s.shards).some(([k, v]) => !tracked.has(k) || !/^[a-f0-9]{64}$/.test(v)) || !uuid.test(s.storeUUID) || !uuid.test(s.rootEpoch) || !uuid.test(s.txId) || !Number.isSafeInteger(s.generation) || s.generation < 1 || s.previousCleanGeneration !== s.generation - 1 || !Number.isSafeInteger(s.minWriter) || s.minWriter < 1 || !Number.isSafeInteger(s.writerProtocol) || s.writerProtocol < s.minWriter || !["project", "json"].includes(s.kind) || !/^[a-f0-9]{64}$/.test(s.digest)) throw damaged("\u5B58\u50A8\u4EE3\u6B21\u6216\u4E8B\u52A1\u6458\u8981\u65E0\u6548");
}
function decode(raw) {
  if (raw === null) return null;
  const head = parseJsonFile(raw, "runtime/head.json");
  validate(head);
  if (!["installing", "clean"].includes(head.state)) throw damaged("\u5B58\u50A8\u4EE3\u6B21\u72B6\u6001\u65E0\u6548");
  return head;
}
const headPath = (root) => join(root, "runtime", "head.json");
async function assertWritableHead(root) {
  const raw = await optionalText(headPath(root));
  const header = raw === null ? null : parseJsonFile(raw, "runtime/head.json");
  if (header?.minWriter > protocol) throw Object.assign(new Error("\u6B64\u4F5C\u54C1\u5E93\u9700\u8981\u66F4\u65B0\u7248\u672C\u7684\u63D2\u4EF6\u624D\u80FD\u5199\u5165"), { code: "WRITER_UPGRADE_REQUIRED" });
  return decode(raw);
}
async function nextStamp(root, previous, txId, kind, digest, shards) {
  if (previous?.state === "installing") throw damaged("\u987B\u5148\u6062\u590D\u6B63\u5728\u5B89\u88C5\u7684\u4E8B\u52A1");
  const generation = (previous?.generation ?? 0) + 1;
  if (!Number.isSafeInteger(generation)) throw damaged("\u5B58\u50A8\u4EE3\u6B21\u5DF2\u8017\u5C3D");
  const { key: domain } = await physicalRoot(root, false);
  const rootEpoch = previous?.domain === domain ? previous.rootEpoch : randomUUID();
  return { storeUUID: previous?.storeUUID ?? randomUUID(), rootEpoch, domain, parentEpoch: previous?.rootEpoch ?? null, parentTxId: previous?.txId ?? null, generation, previousCleanGeneration: generation - 1, txId, kind, digest, shards, writerProtocol: protocol, minWriter: Math.max(previous?.minWriter ?? 2, kind === "project" ? projectWriter : 2) };
}
function phase(head, s) {
  validate(s);
  if (s.minWriter > protocol) throw Object.assign(Error("\u4E8B\u52A1\u9700\u8981\u66F4\u65B0\u7684\u5199\u5165\u534F\u8BAE"), { code: "WRITER_UPGRADE_REQUIRED" });
  if (head && s.storeUUID !== head.storeUUID) throw damaged("\u4E8B\u52A1\u5C5E\u4E8E\u5176\u4ED6\u4F5C\u54C1\u5E93\u6216\u4EE3\u6B21");
  if (head && s.rootEpoch === head.rootEpoch && s.domain === head.domain && s.generation === head.generation && s.txId === head.txId && s.digest === head.digest && s.kind === head.kind && JSON.stringify(s.shards) === JSON.stringify(head.shards) && s.minWriter === head.minWriter && s.writerProtocol === head.writerProtocol) return head.state;
  if ((!head || head.state === "clean") && s.previousCleanGeneration === (head?.generation ?? 0) && s.parentTxId === (head?.txId ?? null) && s.parentEpoch === (head?.rootEpoch ?? null) && (!head || s.domain === head.domain === (s.rootEpoch === head.rootEpoch))) return "prepared";
  throw damaged("\u62D2\u7EDD\u56DE\u653E\u8FC7\u671F\u6216\u51B2\u7A81\u7684\u4E8B\u52A1");
}
async function publishHead(root, stamp, state, payloads) {
  const head = { ...stamp, state };
  const path = headPath(root);
  let gate;
  try {
    await publish(path, JSON.stringify(head), async () => {
      const previous = await optionalText(path);
      if (previous === null) return;
      const directory = join(root, "runtime", "head-handoff"), id = randomUUID();
      await publish(join(directory, id + ".sample"), previous);
      await mkdir(join(directory, id + ".active"));
      gate = id;
      await barrier(directory);
    });
  } finally {
    if (gate) await removeGate(root, gate);
  }
  if (state === "clean") {
    const key = (await physicalRoot(root, false)).key;
    const old = committed.get(key), files = {};
    for (const [path2, hash] of Object.entries(stamp.shards)) {
      if (old?.head.shards[path2] === hash && old.files[path2] !== void 0) files[path2] = old.files[path2];
    }
    for (const [path2, value] of payloads ?? []) if (path2 !== "store.json" && tracked.has(path2) && value !== null && checksum(value) === stamp.shards[path2]) files[path2] = value;
    Object.freeze(head.shards);
    committed.delete(key);
    if (committed.size >= 64) committed.delete(committed.keys().next().value);
    committed.set(key, { head: Object.freeze(head), files: Object.freeze(files) });
  }
}
async function committedProjection(root, head) {
  const cached = committed.get((await physicalRoot(root, false)).key);
  return cached?.head.rootEpoch === head.rootEpoch && cached.head.storeUUID === head.storeUUID && cached.head.txId === head.txId && cached.head.generation === head.generation ? cached.files : void 0;
}
const activeGate = /^([0-9a-f-]{36})\.active$/;
async function handoffFiles(directory) {
  try {
    return await readdir(directory);
  } catch (error) {
    if (errorInfo(error).code !== "ENOENT") throw error;
    return [];
  }
}
async function removeGate(root, id) {
  const directory = join(root, "runtime", "head-handoff");
  await rmdir(join(directory, id + ".active")).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  await barrier(directory);
  await sharingRetry(() => unlink(join(directory, id + ".sample"))).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
}
async function recoverHeadHandoff(root) {
  if (process.platform !== "win32") return;
  const directory = join(root, "runtime", "head-handoff");
  for (const name of await handoffFiles(directory)) {
    const match = activeGate.exec(name);
    if (match) await removeGate(root, match[1]);
    else if (/^[0-9a-f-]{36}\.sample$/.test(name)) await sharingRetry(() => unlink(join(directory, name))).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
  }
}
async function sampleHead(path) {
  if (process.platform === "win32") {
    const directory = join(dirname(path), "head-handoff");
    const id = (await handoffFiles(directory)).map((name) => activeGate.exec(name)).find(Boolean)?.[1];
    if (id) {
      try {
        const sample = await sharingRetry(() => optionalText(join(directory, id + ".sample")));
        if (sample !== null) return sample;
      } catch (error) {
        if (!["EBUSY", "EPERM", "EACCES"].includes(errorInfo(error).code) || (await handoffFiles(directory)).includes(id + ".active")) throw error;
      }
    }
  }
  return sharingRetry(() => optionalText(path));
}
async function snapshot(root, readClean, readInstalling) {
  const path = headPath(root);
  for (let attempt = 0; attempt < 64; attempt++) {
    const before = await sampleHead(path);
    try {
      const head = decode(before);
      if (head?.state === "installing" && !readInstalling) {
        await delay(2);
        continue;
      }
      const value = head?.state === "installing" ? await readInstalling(head) : await readClean(head);
      if (before === await sampleHead(path)) return value;
    } catch (error) {
      if (before === await sampleHead(path)) throw error;
    }
  }
  throw Object.assign(Error("\u5B58\u50A8\u4EE3\u6B21\u6301\u7EED\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5"), { code: "STORE_BUSY" });
}
export {
  assertWritableHead,
  barrier,
  checksum,
  committedProjection,
  damaged,
  nextStamp,
  optionalText,
  phase,
  projectWriter,
  protocol,
  publish,
  publishHead,
  recoverHeadHandoff,
  shardDigests,
  sharingRetry,
  snapshot
};
