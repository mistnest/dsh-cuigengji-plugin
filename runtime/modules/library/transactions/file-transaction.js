import { committedProjection } from "../../../platform/files/storage-head.js";
import { mkdir, readFile, rename, unlink, rm, open, readdir, lstat } from "node:fs/promises";
import { resolve, join, dirname, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { directoryKey, validProjectDirectory } from "../records/project-directories.js";
import { underRoot } from "../../../platform/files/root-lock.js";
import { assertWritableHead, damaged, nextStamp, shardDigests, optionalText, phase, publishHead, snapshot, publish, sharingRetry } from "../../../platform/files/storage-head.js";
import { parseJsonFile } from "../../../platform/files/json-file.js";
const digest = (text) => createHash("sha256").update(text).digest("hex");
const errorCode = (error) => error && typeof error === "object" && "code" in error ? String(error.code) : "";
const corrupt = (message) => {
  throw Object.assign(new Error(message), { code: "CORRUPT_STORE" });
};
class FileTransaction {
  root;
  journal;
  mayCreate;
  constructor(root, mayCreate = () => true) {
    this.mayCreate = mayCreate;
    this.root = resolve(root);
    this.journal = join(this.root, "transaction.pending.json");
  }
  path(relative) {
    if (!relative || relative.includes("\\") || relative.split("/").some((part) => !part || part === "." || part === ".." || part.includes(":"))) corrupt("\u4E8B\u52A1\u6587\u4EF6\u8DEF\u5F84\u65E0\u6548");
    const target = resolve(this.root, relative);
    if (!target.startsWith(this.root + sep)) corrupt("\u4E8B\u52A1\u8DEF\u5F84\u8D85\u51FA\u5C0F\u8BF4\u6570\u636E\u76EE\u5F55");
    return target;
  }
  async barrier(directory) {
    try {
      const handle = await open(directory, "r");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (process.platform === "win32" && ["EBADF", "EISDIR", "EINVAL", "ENOSYS", "ENOTSUP", "EPERM"].includes(errorCode(error))) return;
      throw error;
    }
  }
  async write(target, content) {
    await publish(target, content);
  }
  async applyEntry(entry, content) {
    const target = this.path(entry.path);
    if (content === null) {
      await sharingRetry(() => unlink(target)).catch((error) => {
        if (errorCode(error) !== "ENOENT") throw error;
      });
      await this.barrier(dirname(target));
      return;
    }
    try {
      if (digest(await readFile(target, "utf8")) === entry.sha256) return;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    await this.write(target, content);
  }
  async directoryExists(relative, novelId) {
    try {
      const info = await lstat(this.path(relative));
      if (!info.isDirectory() || info.isSymbolicLink()) corrupt("\u4F5C\u54C1\u76EE\u5F55\u4E0D\u80FD\u662F\u6587\u4EF6\u6216\u7B26\u53F7\u94FE\u63A5");
      const project = parseJsonFile(await readFile(join(this.path(relative), "project.json"), "utf8"), `${relative}/project.json`);
      if (project?.novel?.id !== novelId) corrupt("\u4F5C\u54C1\u76EE\u5F55\u4E0E\u5185\u90E8 ID \u4E0D\u5339\u914D");
      return true;
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        try {
          await lstat(this.path(relative));
        } catch (missing) {
          if (errorCode(missing) === "ENOENT") return false;
          throw missing;
        }
        corrupt("\u4F5C\u54C1\u76EE\u5F55\u7F3A\u5C11 project.json");
      }
      throw error;
    }
  }
  async preflightMoves(moves, recovering) {
    const from = /* @__PURE__ */ new Set(), to = /* @__PURE__ */ new Set();
    for (const move of moves) {
      if (!move || typeof move.novelId !== "string" || !move.novelId || ![move.from, move.to].every((path) => typeof path === "string" && path.startsWith("novels/") && validProjectDirectory(path.slice(7)))) corrupt("\u4F5C\u54C1\u76EE\u5F55\u8FC1\u79FB\u8DEF\u5F84\u65E0\u6548");
      this.path(move.from);
      this.path(move.to);
      const source = directoryKey(move.from), destination = directoryKey(move.to);
      if (source === destination || from.has(source) || to.has(destination)) corrupt("\u4F5C\u54C1\u76EE\u5F55\u8FC1\u79FB\u76EE\u6807\u91CD\u590D");
      from.add(source);
      to.add(destination);
    }
    if ([...from].some((path) => to.has(path))) corrupt("\u4F5C\u54C1\u76EE\u5F55\u8FC1\u79FB\u4E0D\u80FD\u8986\u76D6\u5176\u4ED6\u6E90\u76EE\u5F55");
    for (const move of moves) {
      const source = await this.directoryExists(move.from, move.novelId), destination = await this.directoryExists(move.to, move.novelId);
      if (source && destination || !source && !destination || !recovering && !source) corrupt("\u4F5C\u54C1\u76EE\u5F55\u8FC1\u79FB\u7684\u6E90\u6216\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u539F\u6587\u4EF6\u5DF2\u4FDD\u7559");
    }
  }
  async applyMove(move) {
    if (!await this.directoryExists(move.from, move.novelId)) return;
    await sharingRetry(() => rename(this.path(move.from), this.path(move.to)));
    await this.barrier(join(this.root, "novels"));
  }
  removalStage(id, index) {
    return `runtime/transactions/${id}/removed-books/${index}`;
  }
  async preflightRemovals(removals, moves, id, recovering) {
    const paths = /* @__PURE__ */ new Set(), ids = /* @__PURE__ */ new Set();
    for (const [index, removal] of removals.entries()) {
      if (!removal || typeof removal.novelId !== "string" || !removal.novelId || typeof removal.path !== "string" || !removal.path.startsWith("novels/") || !validProjectDirectory(removal.path.slice(7))) corrupt("\u4F5C\u54C1\u5220\u9664\u8DEF\u5F84\u65E0\u6548");
      this.path(removal.path);
      const key = directoryKey(removal.path);
      if (paths.has(key) || ids.has(removal.novelId) || moves.some((move) => [move.from, move.to].some((path) => directoryKey(path) === key))) corrupt("\u4F5C\u54C1\u5220\u9664\u76EE\u6807\u91CD\u590D\u6216\u4E0E\u8FC1\u79FB\u51B2\u7A81");
      paths.add(key);
      ids.add(removal.novelId);
      const source = await this.directoryExists(removal.path, removal.novelId);
      const stage = await this.directoryExists(this.removalStage(id, index), removal.novelId);
      if (source && stage || !source && !stage || !recovering && !source) corrupt("\u5F85\u5220\u9664\u4F5C\u54C1\u7684\u76EE\u5F55\u6216\u5185\u90E8 ID \u5DF2\u53D8\u5316\uFF0C\u539F\u6587\u4EF6\u5DF2\u4FDD\u7559");
    }
  }
  /** Keep the complete directory in the transaction until the index and binding
   * changes are durable. Recovery can finish after either side of the rename. */
  async applyRemoval(removal, id, index) {
    if (!await this.directoryExists(removal.path, removal.novelId)) return;
    const stage = this.path(this.removalStage(id, index));
    await mkdir(dirname(stage), { recursive: true, mode: 448 });
    await sharingRetry(() => rename(this.path(removal.path), stage));
    await this.barrier(join(this.root, "novels"));
    await this.barrier(dirname(stage));
  }
  async recover() {
    return underRoot(this.root, () => this.recoverLocked(), this.mayCreate());
  }
  async recoverLocked() {
    const head = await assertWritableHead(this.root);
    let journal;
    try {
      journal = parseJsonFile(await readFile(this.journal, "utf8"), "transaction.pending.json");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      if (head?.state === "installing" || await optionalText(join(this.root, "runtime", "json-transaction.json")) !== null) throw damaged("\u9700\u8981\u5148\u6062\u590D\u5BF9\u5E94\u7684\u6839\u4E8B\u52A1");
      return;
    }
    if (![1, 2, 3].includes(journal?.version) || typeof journal.id !== "string" || !/^[a-f0-9-]{36}$/.test(journal.id) || !Array.isArray(journal.entries) || !journal.entries.length || journal.version >= 2 && !Array.isArray(journal.moves) || journal.version === 3 && !Array.isArray(journal.removals)) corrupt("\u5B58\u50A8\u4E8B\u52A1\u65E5\u5FD7\u65E0\u6548");
    const { stamp: stored, ...manifest } = journal;
    const hash = digest(JSON.stringify(manifest));
    if (!stored && head) throw damaged("\u65E0\u6CD5\u5C06\u65E7\u683C\u5F0F\u4E8B\u52A1\u5B89\u5168\u56DE\u653E\u5230\u5DF2\u5347\u7EA7\u7684\u4F5C\u54C1\u5E93");
    const stamp = stored ?? await nextStamp(this.root, head, journal.id, "project", hash, shardDigests(head, journal.entries.map((e) => [e.path, e.sha256])));
    if (stamp.txId !== journal.id || stamp.kind !== "project" || stamp.digest !== hash) throw damaged("\u4F5C\u54C1\u5E93\u4E8B\u52A1\u6458\u8981\u4E0D\u4E00\u81F4");
    const position = phase(head, stamp);
    if (position === "clean") {
      await this.retire(journal.id);
      return;
    }
    const moves = journal.version >= 2 ? journal.moves : [];
    const removals = journal.version === 3 ? journal.removals : [];
    const paths = /* @__PURE__ */ new Set();
    const contents = [];
    for (const entry of journal.entries) {
      if (!entry || typeof entry.path !== "string" || paths.has(entry.path) || !/^(library\.json|activity\.json|activity\/(index|[0-9]{4})\.json|backups\/cleanup\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json|backups\/before-content-tree-[0-9]+-[a-f0-9-]{36}\/(store|library|migration)\.json|backups\/before-writing-records-[a-f0-9]{16}\/activity\.json|backups\/before-session-focus-[a-f0-9]{16}\/bindings\.json|backups\/before-index-restore-[a-f0-9-]{36}\/library\.json|runtime\/(active-runs\.json|library-index-copy\.json|bindings\.json|requests\/[^/]+\.json)|novels\/[^/]+\/(?:.+\.json|memory\.md)|audit\/[a-f0-9]{64}\.jsonl|before-planning-[a-f0-9]{64}\.json)$/.test(entry.path)) corrupt("\u4E8B\u52A1\u76EE\u6807\u6587\u4EF6\u65E0\u6548");
      this.path(entry.path);
      paths.add(entry.path);
      if (entry.stage === null && entry.sha256 === null) {
        contents.push(null);
        continue;
      }
      if (typeof entry.stage !== "string" || !entry.stage.startsWith(`runtime/transactions/${journal.id}/`) || !/^\d+\.part$/.test(entry.stage.split("/").at(-1) || "") || typeof entry.sha256 !== "string") corrupt("\u4E8B\u52A1\u6682\u5B58\u6587\u4EF6\u65E0\u6548");
      const content = await readFile(this.path(entry.stage), "utf8");
      if (digest(content) !== entry.sha256) corrupt("\u5B58\u50A8\u4E8B\u52A1\u6821\u9A8C\u5931\u8D25\uFF0C\u4FDD\u7559\u539F\u6587\u4EF6\u4E0E\u4E8B\u52A1\u4F9B\u6062\u590D");
      if (!entry.path.startsWith("audit/") && !entry.path.endsWith("/memory.md")) parseJsonFile(content, entry.path);
      contents.push(content);
    }
    await this.preflightMoves(moves, true);
    await this.preflightRemovals(removals, moves, journal.id, true);
    if (journal.entries.some((entry) => moves.some((move) => entry.path.startsWith(move.from + "/")))) corrupt("\u4E8B\u52A1\u4E0D\u80FD\u91CD\u65B0\u5199\u5165\u8FC1\u79FB\u524D\u7684\u76EE\u5F55");
    if (journal.entries.some((entry) => removals.some((removal) => entry.path.startsWith(removal.path + "/")))) corrupt("\u4E8B\u52A1\u4E0D\u80FD\u5199\u5165\u5F85\u5220\u9664\u7684\u4F5C\u54C1\u76EE\u5F55");
    if (moves.length) {
      const libraryIndex = journal.entries.findIndex((entry) => entry.path === "library.json");
      const library = libraryIndex >= 0 && contents[libraryIndex] ? parseJsonFile(contents[libraryIndex], "library.json") : null;
      if (!([3, 4, 5].includes(library?.storageVersion) && moves.every((move) => library.directories?.[move.novelId] === move.to.slice(7)))) corrupt("\u76EE\u5F55\u8FC1\u79FB\u4E0E\u6682\u5B58\u7684\u4F5C\u54C1\u7D22\u5F15\u4E0D\u4E00\u81F4");
    }
    if (removals.length) {
      const libraryIndex = journal.entries.findIndex((entry) => entry.path === "library.json");
      const library = libraryIndex >= 0 && contents[libraryIndex] ? parseJsonFile(contents[libraryIndex], "library.json") : null;
      if (!([4, 5].includes(library?.storageVersion) && removals.every((removal) => !Object.hasOwn(library.novels || {}, removal.novelId) && !Object.hasOwn(library.directories || {}, removal.novelId)))) corrupt("\u4F5C\u54C1\u5220\u9664\u4E0E\u6682\u5B58\u7D22\u5F15\u4E0D\u4E00\u81F4");
    }
    if (!stored) await this.write(this.journal, JSON.stringify({ ...manifest, stamp }));
    if (position === "prepared") await publishHead(this.root, stamp, "installing");
    for (const move of moves) await this.applyMove(move);
    for (const [index, removal] of removals.entries()) await this.applyRemoval(removal, journal.id, index);
    for (let index = 0; index < journal.entries.length; index++) if (contents[index] === null) await this.applyEntry(journal.entries[index], contents[index]);
    for (let index = 0; index < journal.entries.length; index++) if (contents[index] !== null) await this.applyEntry(journal.entries[index], contents[index]);
    await publishHead(this.root, stamp, "clean", journal.entries.map((entry, i) => [entry.path, contents[i]]));
    await this.retire(journal.id);
    if (!head) {
      const legacy = this.path("runtime/activity-publication.json"), raw = await optionalText(legacy);
      if (raw !== null) {
        let marker;
        try {
          marker = JSON.parse(raw);
        } catch {
        }
        if (marker && /^[a-f0-9-]{36}$/.test(marker.id) && typeof marker.installing === "boolean") await sharingRetry(() => unlink(legacy));
      }
    }
  }
  async retire(id) {
    await sharingRetry(() => unlink(this.journal));
    await this.barrier(this.root);
    await rm(this.path(`runtime/transactions/${id}`), { recursive: true, force: true, maxRetries: 8, retryDelay: 10 });
  }
  /** A narrow read view for input attribution and statistics. During installation
   * the validated, durable journal is the complete post-image of changed paths. */
  async observeActivity(read, live) {
    return this.readSnapshot(read, live);
  }
  async readSnapshot(read, live = (path) => readFile(this.path(path), "utf8"), verifyAll = false, useProjection = false) {
    const materialize = async (head, journal) => {
      const projection = useProjection && head?.state === "clean" ? await committedProjection(this.root, head) : void 0;
      const entries = new Map(journal?.entries.map((entry) => [entry.path, entry]));
      const get = async (path) => {
        this.path(path);
        if (projection && Object.hasOwn(projection, path)) return projection[path];
        if (journal?.moves?.some((move) => path === move.from || path.startsWith(move.from + "/")) || journal?.removals?.some((move) => path === move.path || path.startsWith(move.path + "/"))) throw Object.assign(Error("Removed directory"), { code: "ENOENT" });
        const entry = entries.get(path);
        if (entry) {
          if (entry.stage === null) throw Object.assign(Error("Removed record"), { code: "ENOENT" });
          if (!journal || !entry.stage.startsWith("runtime/transactions/" + journal.id + "/") || !/^\d+\.part$/.test(entry.stage.slice(("runtime/transactions/" + journal.id + "/").length))) return corrupt("\u6D3B\u52A8\u89C6\u56FE\u6682\u5B58\u8DEF\u5F84\u65E0\u6548");
          const value = await readFile(this.path(entry.stage), "utf8");
          if (digest(value) !== entry.sha256) return corrupt("\u6D3B\u52A8\u89C6\u56FE\u6821\u9A8C\u5931\u8D25");
          return value;
        }
        try {
          return await live(path);
        } catch (error) {
          const move = journal?.moves?.find((item) => path.startsWith(item.to + "/"));
          if (!move || errorCode(error) !== "ENOENT") throw error;
          const prior = move.from + path.slice(move.to.length);
          this.path(prior);
          try {
            return await live(prior);
          } catch (missing) {
            if (errorCode(missing) !== "ENOENT") throw missing;
            return live(path);
          }
        }
      };
      if (verifyAll && journal) {
        for (const entry of journal.entries) if (entry.stage !== null) await get(entry.path);
      }
      return read(get, journal, head);
    };
    return snapshot(this.root, async (head) => {
      if (!head) {
        const text = await optionalText(this.journal);
        if (text !== null) phase(null, parseJsonFile(text, "transaction.pending.json")?.stamp);
      }
      return materialize(head);
    }, async (head) => {
      const journal = parseJsonFile(await readFile(this.journal, "utf8"), "transaction.pending.json");
      if (!journal) throw damaged("\u7F3A\u5C11\u4E8B\u52A1\u540E\u50CF");
      const { stamp, ...manifest } = journal;
      if (!stamp || stamp.kind !== "project" || phase(head, stamp) !== "installing" || stamp.txId !== journal.id || digest(JSON.stringify(manifest)) !== stamp.digest) throw damaged("\u4E8B\u52A1\u540E\u50CF\u6458\u8981\u4E0D\u4E00\u81F4");
      return materialize(head, journal);
    });
  }
  async commit(changes, moves = [], removals = []) {
    return underRoot(this.root, () => this.commitLocked(changes, moves, removals), this.mayCreate());
  }
  async commitLocked(changes, moves = [], removals = []) {
    if (!changes.size) return;
    await this.recoverLocked();
    await this.preflightMoves(moves, false);
    const id = randomUUID(), entries = [];
    await this.preflightRemovals(removals, moves, id, false);
    await this.write(this.path(`runtime/transactions/${id}/owned.json`), JSON.stringify({ id }));
    const uploads = [];
    for (const [path, content] of changes) {
      this.path(path);
      if (content === null) {
        entries.push({ path, stage: null, sha256: null });
        continue;
      }
      const stage = `runtime/transactions/${id}/${entries.length}.part`;
      entries.push({ path, stage, sha256: digest(content) });
      uploads.push({ stage, content });
    }
    for (let offset = 0; offset < uploads.length; offset += 8) {
      const batch = uploads.slice(offset, offset + 8);
      const staged = await Promise.allSettled(batch.map(({ stage, content }) => this.write(this.path(stage), content)));
      for (const result of staged) if (result.status === "rejected") throw result.reason;
    }
    await this.barrier(join(this.root, "runtime", "transactions"));
    const manifest = {
      version: removals.length ? 3 : moves.length ? 2 : 1,
      id,
      entries,
      ...moves.length || removals.length ? { moves } : {},
      ...removals.length ? { removals } : {}
    };
    const head = await assertWritableHead(this.root);
    const stamp = await nextStamp(this.root, head, id, "project", digest(JSON.stringify(manifest)), shardDigests(head, entries.map((e) => [e.path, e.sha256])));
    await this.write(this.journal, JSON.stringify({ ...manifest, stamp }));
    await this.recoverLocked();
  }
  async cleanOrphans() {
    return underRoot(this.root, () => this.cleanLocked(), this.mayCreate());
  }
  async cleanLocked() {
    if (await optionalText(this.journal) !== null) return;
    const directory = join(this.root, "runtime", "transactions");
    for (const entry of await readdir(directory, { withFileTypes: true }).catch((error) => {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    })) {
      if (entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name) && await optionalText(join(directory, entry.name, "owned.json")) === JSON.stringify({ id: entry.name })) await rm(this.path(`runtime/transactions/${entry.name}`), { recursive: true, force: true });
    }
  }
}
export {
  FileTransaction,
  digest,
  errorCode
};
