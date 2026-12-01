import { channel } from "node:diagnostics_channel";
import { randomUUID } from "node:crypto";
import { writeFile, rename, unlink, readdir } from "node:fs/promises";
import { join } from "node:path";
import { hostCredential } from "../../../platform/files/root-lock.js";
import { physicalRoot } from "../../../platform/files/root-identity.js";
import { optionalText, damaged, assertWritableHead, sharingRetry, projectWriter } from "../../../platform/files/storage-head.js";
import { parseJsonFile } from "../../../platform/files/json-file.js";
import { digest } from "./file-transaction.js";
import { recyclesNovel } from "../../workspace/novels/lifecycle.js";
const legacyPath = "runtime/active-runs.json";
const control = (id) => "runtime/active-runs-" + id + ".json";
const key = Symbol.for("cuigengji.active-runs.v1");
const realm = globalThis;
const intents = realm[key] ??= /* @__PURE__ */ new Set();
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
async function rows(root, path, owner) {
  const text = await optionalText(join(root, path));
  if (text === null) return [];
  const value = parseJsonFile(text, path);
  if (!Array.isArray(value) || value.some((r) => !r || owner !== void 0 && r.clientEpoch !== owner || !uuid.test(r.clientEpoch) || !uuid.test(r.runEpoch) || typeof r.sessionId !== "string" || !uuid.test(r.libraryEpoch) || !/^[a-f0-9]{64}$/.test(r.domain) || !Array.isArray(r.targetBooks) || r.targetBooks.some((v) => typeof v !== "string"))) throw damaged("\u8FD0\u884C\u5360\u7528\u8BB0\u5F55\u635F\u574F");
  return value;
}
class HostRuns {
  clientEpoch = randomUUID();
  owner;
  root;
  start(root, sessionId) {
    const credential = async () => {
      if (this.root && this.root !== root) throw Error("Host credential belongs to another library");
      this.root = root;
      this.owner ??= hostCredential(root, this.clientEpoch).then((release) => {
        if (!release) throw Error("Host credential collision");
        return release;
      }).catch((error) => {
        this.owner = void 0;
        throw error;
      });
      await this.owner;
    };
    const run = { clientEpoch: this.clientEpoch, runEpoch: randomUUID(), libraryEpoch: "", domain: "", pendingBooks: /* @__PURE__ */ new Set(), root, sessionId, targetBooks: [], active: true, credential };
    intents.add(run);
    return run;
  }
  end(run) {
    run.active = false;
    intents.delete(run);
  }
  async close() {
    const owner = this.owner;
    this.owner = void 0;
    this.root = void 0;
    if (owner) await (await owner)();
  }
}
const timing = channel("cuigengji.occupancy.publish");
async function replaceRuns(root, path, list) {
  const started = timing.hasSubscribers ? performance.now() : void 0;
  const file = join(root, path), stage = file + ".next";
  const remove = (name) => unlink(name).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!list.length) await sharingRetry(() => remove(file));
  else {
    const write = () => writeFile(stage, JSON.stringify(list), { flag: "wx", mode: 384 });
    try {
      await write();
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await remove(stage);
      await write();
    }
    try {
      await sharingRetry(() => rename(stage, file));
    } catch (error) {
      await remove(stage);
      throw error;
    }
  }
  if (started !== void 0) timing.publish({ milliseconds: performance.now() - started });
}
async function stageRun(run, target) {
  if (!run.active) throw Object.assign(Error("\u4F1A\u8BDD\u8FD0\u884C\u5DF2\u7ED3\u675F"), { code: "RUN_ENDED" });
  await run.credential();
  const [identity, head] = await Promise.all([physicalRoot(run.root, false), assertWritableHead(run.root)]);
  if (run.libraryEpoch && (run.domain !== identity.key || run.libraryEpoch !== head?.rootEpoch))
    throw Object.assign(Error("\u672C\u8F6E\u4F1A\u8BDD\u7684\u4F5C\u54C1\u5E93\u5DF2\u66F4\u6362"), { code: "LIBRARY_CHANGED" });
  if (!head || head.minWriter < projectWriter || head.domain !== identity.key || head.state !== "clean") throw Object.assign(Error("\u8BF7\u5148\u5B8C\u6210\u4F5C\u54C1\u5E93\u5C31\u7EEA\u68C0\u67E5"), { code: "UPGRADE_REQUIRED" });
  run.domain = identity.key;
  run.libraryEpoch = head.rootEpoch;
  const path = control(run.clientEpoch), list = await rows(run.root, path, run.clientEpoch), entry = list.find((r) => r.runEpoch === run.runEpoch);
  const books = [.../* @__PURE__ */ new Set([...entry?.targetBooks ?? [], ...run.targetBooks, ...target ? [target] : []])];
  if (!run.active) throw Object.assign(Error("\u4F1A\u8BDD\u8FD0\u884C\u5DF2\u7ED3\u675F"), { code: "RUN_ENDED" });
  if (entry && books.length === entry.targetBooks.length) return;
  const record = { clientEpoch: run.clientEpoch, runEpoch: run.runEpoch, libraryEpoch: run.libraryEpoch, domain: run.domain, sessionId: run.sessionId, targetBooks: books };
  await replaceRuns(run.root, path, [...list.filter((r) => r.runEpoch !== run.runEpoch), record]);
}
async function retireRun({ root, clientEpoch, runEpoch: id }) {
  const path = control(clientEpoch), list = await rows(root, path, clientEpoch);
  const rest = list.filter((r) => r.runEpoch !== id);
  if (rest.length !== list.length) await replaceRuns(root, path, rest);
}
async function checkOccupancy(root, action, args = {}, actor = {}, state) {
  const all = action === "library.change" || action === "workspace.import";
  const trash = action === "cleanup.apply" && args.scope === "novel-trash";
  if (!all && !trash && action !== "binding.set" && !recyclesNovel(action, args)) return;
  const book = args.novelId || state?.bindings[digest(actor.sessionId || "")]?.novelId;
  const targets = trash ? Object.values(state.novels).filter((n) => n.archived && (!Array.isArray(args.ids) || args.ids.includes(n.id))).map((n) => n.id) : [book];
  const conflicts = (r) => all || (action === "binding.set" ? r.sessionId === (actor.sessionId || args.sessionId) : targets.some((t) => t && (r.targetBooks.includes(t) || state?.bindings[digest(r.sessionId)]?.novelId === t)));
  const busy = () => {
    throw Object.assign(Error(action === "binding.set" ? "\u4F1A\u8BDD\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u505C\u6B62\u540E\u5207\u6362\u5C0F\u8BF4\u6216\u7AE0\u8282" : "\u8FD9\u90E8\u4F5C\u54C1\u4ECD\u6709 AI \u5199\u4F5C\u4EFB\u52A1\u5728\u8FD0\u884C\uFF0C\u8BF7\u5148\u505C\u6B62\u76F8\u5173\u4F1A\u8BDD"), { code: all ? "LIBRARY_BUSY" : "NOVEL_BUSY" });
  };
  const [{ key: domain }, head] = await Promise.all([physicalRoot(root, false), assertWritableHead(root)]);
  const admittedHere = (r) => r.domain === domain && (!head || r.libraryEpoch === head.rootEpoch);
  await clearLegacyRuns(root, domain);
  const directory = join(root, "runtime");
  for (const file of await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  })) {
    const match = /^active-runs-([a-f0-9-]{36})\.json(\.next)?$/.exec(file.name);
    if (!match || !uuid.test(match[1])) continue;
    if (!file.isFile()) throw damaged("\u8FD0\u884C\u5360\u7528\u8DEF\u5F84\u4E0D\u662F\u666E\u901A\u6587\u4EF6");
    const path = "runtime/" + file.name;
    if (match[2]) {
      await unlink(join(root, path));
      continue;
    }
    const proof = await hostCredential(root, match[1]);
    if (proof) {
      try {
        await unlink(join(root, path));
      } finally {
        await proof();
      }
      continue;
    }
    for (const r of await rows(root, path, match[1])) if (admittedHere(r) && conflicts(r)) busy();
  }
  for (const r of intents) {
    if (!r.active || !(conflicts(r) || targets.some((t) => r.pendingBooks.has(t)))) continue;
    if (r.libraryEpoch) {
      if (admittedHere(r)) busy();
      continue;
    }
    const same = r.root === root || await physicalRoot(r.root, false).then((identity) => identity.key === domain, (error) => {
      if (error.code === "DATA_ROOT_MISSING") return false;
      throw error;
    });
    if (same && r.active) busy();
  }
}
async function clearLegacyRuns(root, domain) {
  const old = await rows(root, legacyPath);
  for (const row of old) {
    if (row.domain !== domain) continue;
    const proof = await hostCredential(root, row.clientEpoch);
    if (!proof) throw Object.assign(Error("\u65E7\u7248\u5BBF\u4E3B\u4ECD\u6709\u5199\u4F5C\u4F1A\u8BDD\uFF0C\u8BF7\u5148\u505C\u6B62\u540E\u91CD\u8BD5"), { code: "STORE_BUSY" });
    await proof();
  }
  if (old.length) await unlink(join(root, legacyPath));
}
export {
  HostRuns,
  checkOccupancy,
  clearLegacyRuns,
  retireRun,
  stageRun
};
