import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { publish } from "../../../platform/files/storage-head.js";
const supported = /* @__PURE__ */ new Set([
  "chapter.get",
  "chapter.search",
  "graph.get",
  "planning.get",
  "planning.node.get",
  "planning.page.get",
  "creativeMemory.read",
  "preset.read",
  "context.get",
  "context.readMany",
  "variables.get",
  "guidance.read"
]);
const ringSize = 128;
const maxRounds = 20;
const idleWindow = 12e4;
const maxItems = 256;
const size = (value) => typeof value === "string" ? value.length : 0;
const rows = (value) => Array.isArray(value) ? value : [];
function materials(action, result) {
  const items = [];
  const add = (kind, row, fallback = "", excerpt = false) => {
    if (items.length >= maxItems || !row || row.ok === false || row.deleted) return;
    const entityId = row.id ?? row.chapterId ?? fallback;
    if (typeof entityId !== "string" || !entityId) return;
    const title = row.title || row.name || (kind === "guidance" ? "\u5199\u4F5C\u6307\u5F15" : fallback);
    const chars = size(row.renderedContent ?? row.content ?? row.excerpt);
    if (!chars) return;
    const start = excerpt && typeof row.excerpt === "string" && Number.isSafeInteger(row.start) ? Math.max(0, row.start - 80) : row.start;
    const window = Number.isSafeInteger(start) && start >= 0 && (typeof row.content === "string" || typeof row.excerpt === "string") ? [start, start + chars] : void 0;
    items.push({
      kind,
      entityId,
      title: String(title || entityId).slice(0, 200),
      ...Number.isSafeInteger(row.revision) ? { revision: row.revision } : {},
      ...window ? { windows: [window] } : {},
      ...Number.isSafeInteger(row.totalLength) ? { totalLength: row.totalLength } : {},
      chars,
      truncated: excerpt || row.truncated === true || row.start > 0 || row.nextStart != null
    });
  };
  const list = rows(Array.isArray(result) ? result : result.items);
  switch (action) {
    case "chapter.get":
      add("chapter", result);
      break;
    case "chapter.search":
      for (const row of list) add("chapter", row, "", true);
      break;
    case "graph.get":
      add("setting", result);
      break;
    case "planning.node.get":
    case "planning.get":
      add("planning", result.node ?? result);
      break;
    case "planning.page.get":
      for (const row of rows(result.items ?? result.nodes ?? result.page?.nodes)) add("planning", row);
      break;
    case "context.get":
    case "context.readMany":
      for (const row of list) {
        const kind = String(row.kind);
        if (kind.includes("chapter")) add("chapter", row);
        else if (kind === "setting" || kind === "memory") add("setting", row);
        else if (kind === "planning") add("planning", row);
      }
      break;
    case "creativeMemory.read":
      add("memory", result, result.title || "\u521B\u4F5C\u8BB0\u5FC6", Boolean(result.title));
      break;
    case "preset.read":
      if (result.enabled !== false) add("preset", result, "\u5199\u4F5C\u9884\u8BBE");
      break;
    case "variables.get":
      add("variables", { ...result, content: JSON.stringify(result) }, "\u5267\u60C5\u53D8\u91CF");
      break;
    case "guidance.read":
      for (const row of rows(result.modules)) add("guidance", row, row.id);
      if (result.preset?.enabled) add("preset", result.preset, "\u5199\u4F5C\u9884\u8BBE");
      break;
  }
  return items;
}
function mergeItem(previous, incoming) {
  const total = incoming.totalLength ?? previous.totalLength;
  const windows = [...previous.windows ?? [], ...incoming.windows ?? []].sort((a, b) => a[0] - b[0]);
  const joined = [];
  for (const window of windows) {
    const last = joined.at(-1);
    if (last && window[0] <= last[1]) last[1] = Math.max(last[1], window[1]);
    else joined.push([...window]);
  }
  if (joined.length) previous.windows = joined.slice(0, 64);
  previous.chars = Math.max(previous.chars, incoming.chars, joined.reduce((sum, [start, end]) => sum + end - start, 0));
  if (total !== void 0) previous.totalLength = total;
  previous.truncated &&= incoming.truncated && (total === void 0 || previous.chars < total);
}
class ReadTraceRecorder {
  ring = new Array(ringSize);
  head = 0;
  count = 0;
  rounds = [];
  timer;
  loading;
  writing;
  dirty = false;
  path;
  debounceMs;
  constructor(path, debounceMs = 1500) {
    this.path = path;
    this.debounceMs = debounceMs;
  }
  /** No result traversal, cloning, file work or await on the tool return path. */
  record(action, novelId, source, sessionId, result, time = Date.now(), roundKey) {
    if (!supported.has(action) || !novelId || !result || typeof result !== "object") return;
    const value = result;
    if (action === "creativeMemory.read" && !size(value.content)) return;
    this.ring[this.head] = { action, novelId, source, sessionId, roundKey, result: value, time };
    this.head = (this.head + 1) % ringSize;
    this.count = Math.min(this.count + 1, ringSize);
    if (this.timer) this.timer.refresh();
    else {
      this.timer = setTimeout(() => {
        this.timer = void 0;
        void this.flush().catch(() => {
        });
      }, this.debounceMs);
      this.timer.unref();
    }
  }
  load() {
    this.loading ??= readFile(this.path, "utf8").then((raw) => {
      const saved = JSON.parse(raw);
      if (Array.isArray(saved)) this.rounds = saved.filter(
        (round) => round && typeof round.id === "string" && typeof round.sessionId === "string" && typeof round.updatedAt === "number" && Array.isArray(round.items) && round.items.every((item) => item && typeof item.entityId === "string")
      ).map((round) => ({ ...round, items: round.items.filter((item) => !item.summaryOnly) })).filter((round) => round.items.length).slice(0, maxRounds);
    }).catch(() => {
    });
    return this.loading;
  }
  drain() {
    const first = (this.head - this.count + ringSize) % ringSize;
    for (let offset = 0; offset < this.count; offset++) {
      const index = (first + offset) % ringSize;
      const event = this.ring[index];
      this.ring[index] = void 0;
      const items = materials(event.action, event.result);
      if (!items.length) continue;
      let round = this.rounds.find((value) => value.source === event.source && value.sessionId === event.sessionId && value.novelId === event.novelId && value.roundKey === event.roundKey);
      if (!round || !event.roundKey && (event.time - round.updatedAt > idleWindow || event.time < round.updatedAt)) {
        round = {
          id: randomUUID(),
          novelId: event.novelId,
          source: event.source,
          sessionId: event.sessionId,
          roundKey: event.roundKey,
          startedAt: event.time,
          updatedAt: event.time,
          items: []
        };
        this.rounds.unshift(round);
      }
      round.startedAt = Math.min(round.startedAt, event.time);
      round.updatedAt = Math.max(round.updatedAt, event.time);
      const merged = new Map(round.items.map((item) => [JSON.stringify([item.kind, item.entityId, item.revision]), item]));
      for (const item of items) {
        const key = JSON.stringify([item.kind, item.entityId, item.revision]);
        const previous = merged.get(key);
        if (!previous) merged.set(key, item);
        else mergeItem(previous, item);
      }
      round.items = [...merged.values()].slice(0, maxItems);
      this.rounds.sort((a, b) => b.updatedAt - a.updatedAt);
      this.rounds.length = Math.min(this.rounds.length, maxRounds);
      this.dirty = true;
    }
    this.count = 0;
  }
  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = void 0;
    }
    await this.load();
    this.drain();
    if (this.writing) await this.writing;
    if (!this.dirty) return;
    this.dirty = false;
    this.writing = publish(this.path, JSON.stringify(this.rounds)).catch(() => {
      this.dirty = true;
    });
    await this.writing;
    this.writing = void 0;
  }
  async read(novelId, limit) {
    await this.load();
    this.drain();
    return this.rounds.filter((round) => round.novelId === novelId).slice(0, limit).map(({ sessionId, roundKey, items, ...round }) => ({
      ...round,
      items: items.map(({ windows, totalLength, ...item }) => item)
    }));
  }
}
const recorders = /* @__PURE__ */ new Map();
function traceStorageRoot() {
  return process.env.CUIGENGJI_TRACE_ROOT || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "cuigengji", "read-traces");
}
function readTraces(root) {
  const key = createHash("sha256").update(resolve(root)).digest("hex");
  const path = join(traceStorageRoot(), `${key}.json`);
  let recorder = recorders.get(path);
  if (!recorder) {
    recorder = new ReadTraceRecorder(path);
    recorders.set(path, recorder);
  }
  return recorder;
}
export {
  ReadTraceRecorder,
  readTraces
};
