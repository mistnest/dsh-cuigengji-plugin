import { isDeepStrictEqual } from "node:util";
import { annotationSummary, validNotes } from "../../workspace/annotations/model.js";
import { corrupt, isRecord } from "./book-files.js";
import { fileId } from "./file-names.js";
const indexPath = "annotations/index.json";
const pathFor = (id) => "annotations/chapters/" + fileId(id) + ".json";
function splitAnnotations(notes, put) {
  put(indexPath, Object.fromEntries(Object.entries(notes).map(([id, group]) => [id, annotationSummary(group)])));
  for (const [id, group] of Object.entries(notes)) put(pathFor(id), group);
}
class AnnotationRecords {
  index;
  loaded = /* @__PURE__ */ new Set();
  files;
  present;
  constructor(files, present) {
    this.files = files;
    this.present = present;
  }
  async readIndex(novel) {
    if (!this.index) {
      const data = this.present ? await this.files.read(indexPath) : {};
      if (!isRecord(data) || Object.entries(data).some(([key, row]) => !Object.hasOwn(novel.chapters, key) || !isRecord(row) || !Number.isSafeInteger(row.revision) || row.revision < 1 || !Number.isSafeInteger(row.count) || !Number.isSafeInteger(row.open) || row.open < 0 || row.open > row.count)) corrupt("\u6B63\u6587\u6279\u6CE8\u7D22\u5F15\u65E0\u6548");
      this.index = data;
      if (this.present) novel.annotations = /* @__PURE__ */ Object.create(null);
    }
    return this.index;
  }
  async read(novel, chapterId) {
    const index = await this.readIndex(novel);
    for (const key of chapterId === void 0 ? Object.keys(index) : [chapterId]) {
      if (this.loaded.has(key) || !Object.hasOwn(index, key)) continue;
      const notes = await this.files.read(pathFor(key));
      if (!validNotes(notes) || !isDeepStrictEqual(annotationSummary(notes), index[key])) corrupt("\u6B63\u6587\u6279\u6CE8\u548C\u7D22\u5F15\u4E0D\u4E00\u81F4");
      novel.annotations[key] = notes;
      this.loaded.add(key);
    }
  }
  async stage(novel, changes) {
    if (!this.index) return;
    const next = { ...this.index };
    for (const key of this.loaded) if (!Object.hasOwn(novel.annotations ?? {}, key)) {
      changes.remove(pathFor(key));
      delete next[key];
    }
    for (const [id, group] of Object.entries(novel.annotations ?? {})) {
      await changes.put(pathFor(id), group);
      Object.defineProperty(next, id, { value: annotationSummary(group), enumerable: true, configurable: true });
    }
    if (novel.annotations) await changes.put(indexPath, next);
    else if (this.present) changes.remove(indexPath);
  }
}
export {
  AnnotationRecords,
  splitAnnotations
};
