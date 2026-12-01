import { join, resolve } from "node:path";
import { parseJsonFile } from "./json-file.js";
import { acquireRoot, underRoot } from "./root-lock.js";
import { damaged, optionalText, publish, snapshot } from "./storage-head.js";
import { commitJson, jsonPostImage, recoverJson } from "./json-transaction.js";
class AtomicStore {
  root;
  file;
  pending;
  lockTimeoutMs;
  allowCreate;
  empty;
  validate;
  constructor(root, empty, validate, options = {}) {
    this.root = resolve(root);
    this.file = join(this.root, "store.json");
    this.pending = join(this.root, "store.pending.json");
    this.lockTimeoutMs = options.lockTimeoutMs ?? 1e4;
    this.allowCreate = options.allowCreate ?? true;
    this.empty = empty;
    this.validate = validate;
  }
  acquire(signal, timeoutMs = this.lockTimeoutMs) {
    return acquireRoot(this.root, this.allowCreate, timeoutMs, signal);
  }
  async withLock(operation, signal, timeoutMs = this.lockTimeoutMs) {
    const release = await this.acquire(signal, timeoutMs);
    try {
      return await release.run(operation);
    } finally {
      await release();
    }
  }
  decode(text) {
    if (text === null) return this.empty();
    const value = parseJsonFile(text, "store.json");
    this.validate(value);
    return value;
  }
  async load() {
    return underRoot(this.root, async () => {
      const head = await recoverJson(this.root);
      const pending = await optionalText(this.pending);
      if (pending !== null) {
        if (head) throw damaged("\u62D2\u7EDD\u56DE\u653E\u6CA1\u6709\u4EE3\u6B21\u7684\u65E7\u5FEB\u7167");
        const value = this.decode(pending);
        await commitJson(this.root, { "store.json": pending });
        return value;
      }
      return this.decode(await optionalText(this.file));
    }, this.allowCreate);
  }
  async readPublished() {
    return snapshot(this.root, async () => this.decode(await optionalText(this.file)), async (head) => this.decode((await jsonPostImage(this.root, head))["store.json"]));
  }
  async save(state) {
    await underRoot(this.root, () => commitJson(this.root, { "store.json": JSON.stringify(state) }), this.allowCreate);
  }
}
class JournalPage extends AtomicStore {
  async save(state) {
    await publish(this.file, JSON.stringify(state));
  }
  async load() {
    return this.decode(await optionalText(this.pending) ?? await optionalText(this.file));
  }
  async readPublished() {
    return this.decode(await optionalText(this.file));
  }
}
export {
  AtomicStore,
  JournalPage
};
