import { join } from "node:path";
import { commitJson, jsonPostImage, recoverJson } from "../../../platform/files/json-transaction.js";
import { damaged, snapshot, optionalText } from "../../../platform/files/storage-head.js";
import { JournalPage } from "../../../platform/files/atomic-store.js";
import { emptyUsage, isUsageDay, usageError } from "../pricing/settings.js";
class UsageStore {
  root;
  metadata;
  constructor(root) {
    this.root = root;
    this.metadata = new JournalPage(root, emptyUsage, (v) => {
      if (!v || typeof v !== "object" || v.version !== 1 || !Array.isArray(v.days) || !v.cursors) usageError("\u8BB0\u8D26\u7D22\u5F15\u683C\u5F0F\u65E0\u6548\uFF0C\u539F\u6587\u4EF6\u5DF2\u4FDD\u7559", "CORRUPT_STORE");
    });
  }
  page(day) {
    if (!isUsageDay(day)) usageError("\u8BB0\u8D26\u65E5\u671F\u65E0\u6548");
    return new JournalPage(join(this.root, "ledger", day.slice(0, 4), day), () => ({ version: 1, records: {} }), (v) => {
      if (!v || typeof v !== "object" || v.version !== 1 || !v.records) usageError(`\u8BB0\u8D26\u660E\u7EC6\u65E0\u6CD5\u8BFB\u53D6\uFF1A${day}`, "CORRUPT_STORE");
    });
  }
  async run(fn, write = false) {
    if (!write) return this.read(fn);
    return this.metadata.withLock(async () => {
      const head = await recoverJson(this.root), legacy = await optionalText(this.metadata.pending);
      if (head && legacy !== null) throw damaged("\u62D2\u7EDD\u56DE\u653E\u6CA1\u6709\u4EE3\u6B21\u7684\u7528\u91CF\u7D22\u5F15");
      const meta = legacy === null ? await this.metadata.readPublished() : this.metadata.decode(legacy);
      if (meta.pending || legacy !== null) {
        if (head) throw damaged("\u5DF2\u53D1\u5E03\u4EE3\u6B21\u4E2D\u53D1\u73B0\u672A\u6807\u8BB0\u7684\u65E7\u8D26\u9875\u65E5\u5FD7");
        const pending = meta.pending?.pages ?? [];
        delete meta.pending;
        await commitJson(this.root, this.files(meta, pending));
      }
      const pages = /* @__PURE__ */ new Map(), initialPages = /* @__PURE__ */ new Map();
      let cancelled = false;
      const load = async (day) => {
        if (!pages.has(day)) {
          const page = this.page(day);
          if (head && await optionalText(page.pending) !== null) throw damaged("\u62D2\u7EDD\u56DE\u653E\u6CA1\u6709\u4EE3\u6B21\u7684\u65E7\u8D26\u9875");
          const loaded = await page.load();
          initialPages.set(day, JSON.stringify(loaded.records));
          pages.set(day, loaded);
        }
        return pages.get(day);
      };
      const result = await fn(meta, load, { cancelWrite: () => {
        cancelled = true;
      } });
      if (!cancelled) {
        const modifiedPages = [...pages].filter(([day, page]) => JSON.stringify(page.records) !== initialPages.get(day));
        meta.revision++;
        const changed = modifiedPages.map(([day, page]) => ({ day, records: page.records }));
        await commitJson(this.root, this.files(meta, changed), async () => {
          if (changed.length) {
            meta.pending = { pages: changed };
            await this.metadata.save(meta);
            for (const [day, page] of modifiedPages) await this.page(day).save(page);
            delete meta.pending;
          }
          await this.metadata.save(meta);
        });
      }
      return result;
    });
  }
  files(meta, pages) {
    const files = { "store.json": JSON.stringify(meta) };
    for (const page of pages) files[this.path(page.day)] = JSON.stringify({ version: 1, records: page.records });
    return files;
  }
  path(day) {
    if (!isUsageDay(day)) usageError("\u8BB0\u8D26\u65E5\u671F\u65E0\u6548");
    return "ledger/" + day.slice(0, 4) + "/" + day + "/store.json";
  }
  async read(fn) {
    const read = async (image) => {
      const meta = image ? this.metadata.decode(image["store.json"]) : await this.metadata.readPublished();
      const pages = /* @__PURE__ */ new Map();
      for (const page of meta.pending?.pages ?? []) pages.set(page.day, Promise.resolve({ version: 1, records: page.records }));
      delete meta.pending;
      const load = (day) => {
        let value = pages.get(day);
        if (!value) {
          const page = this.page(day), text = image?.[this.path(day)];
          value = text === void 0 ? page.readPublished() : Promise.resolve(page.decode(text));
          pages.set(day, value);
        }
        return value;
      };
      return fn(meta, load, { cancelWrite() {
      } });
    };
    return snapshot(this.root, () => read(), async (head) => read(await jsonPostImage(this.root, head)));
  }
}
export {
  UsageStore
};
