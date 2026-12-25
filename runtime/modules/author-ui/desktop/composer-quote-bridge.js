const MAX_QUEUE_PER_SESSION = 20;
const ITEM_TTL_MS = 12e4;
const LISTENER_ACTIVE_MS = 25e3;
const MAX_WAIT_MS = 2e4;
const MAX_TEXT_CHARS = 24e3;
function trimString(value, maxLength) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  if (!trimmed) return void 0;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}
function parseComposerQuoteInput(args) {
  const text = trimString(args.text, MAX_TEXT_CHARS);
  if (!text) return null;
  let summary;
  if (args.summary && typeof args.summary === "object" && !Array.isArray(args.summary)) {
    const raw = args.summary;
    const label = trimString(raw.label, 120);
    const title = trimString(raw.title, 240);
    const body = trimString(raw.body, 2e3);
    const detail = trimString(raw.detail, 500);
    if (label && title && body) {
      summary = detail ? { label, title, detail, body } : { label, title, body };
    }
  }
  return {
    text,
    ...summary ? { summary } : {},
    ...typeof args.focusComposer === "boolean" ? { focusComposer: args.focusComposer } : {}
  };
}
class ComposerQuoteBridge {
  buckets = /* @__PURE__ */ new Map();
  seq = 0;
  bucket(sessionId) {
    let entry = this.buckets.get(sessionId);
    if (!entry) {
      entry = { items: [], waiters: /* @__PURE__ */ new Set(), lastSeenPull: 0 };
      this.buckets.set(sessionId, entry);
    }
    return entry;
  }
  prune(sessionId, now = Date.now()) {
    const entry = this.buckets.get(sessionId);
    if (!entry) return;
    entry.items = entry.items.filter((item) => now - item.createdAt < ITEM_TTL_MS);
    if (!entry.items.length && !entry.waiters.size && now - entry.lastSeenPull > ITEM_TTL_MS) {
      this.buckets.delete(sessionId);
    }
  }
  push(sessionId, args, now = Date.now()) {
    const parsed = parseComposerQuoteInput(args);
    if (!parsed) throw Object.assign(new Error("\u5F15\u7528\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A"), { code: "INVALID_INPUT" });
    this.prune(sessionId, now);
    const entry = this.bucket(sessionId);
    const listenerActive = entry.waiters.size > 0 || now - entry.lastSeenPull <= LISTENER_ACTIVE_MS;
    if (!listenerActive) {
      return { delivered: false, queued: 0 };
    }
    const item = {
      id: `q-${++this.seq}`,
      ...parsed,
      createdAt: now
    };
    entry.items.push(item);
    if (entry.items.length > MAX_QUEUE_PER_SESSION) {
      entry.items.splice(0, entry.items.length - MAX_QUEUE_PER_SESSION);
    }
    for (const wake of [...entry.waiters]) wake();
    return { delivered: true, queued: entry.items.length };
  }
  async pull(sessionId, waitMs = 15e3, signal) {
    signal?.throwIfAborted();
    const now = Date.now();
    this.prune(sessionId, now);
    const entry = this.bucket(sessionId);
    entry.lastSeenPull = now;
    if (entry.items.length > 0) {
      const items2 = entry.items.splice(0);
      return { items: items2 };
    }
    const boundedWait = Math.max(0, Math.min(MAX_WAIT_MS, Number.isFinite(waitMs) ? waitMs : 0));
    if (boundedWait === 0) {
      return { items: [] };
    }
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        entry.waiters.delete(done);
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        entry.waiters.delete(done);
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      };
      const timer = setTimeout(done, boundedWait);
      timer.unref?.();
      entry.waiters.add(done);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    entry.lastSeenPull = Date.now();
    this.prune(sessionId, entry.lastSeenPull);
    const items = entry.items.splice(0);
    return { items };
  }
  close() {
    for (const entry of this.buckets.values()) {
      for (const wake of [...entry.waiters]) wake();
      entry.waiters.clear();
      entry.items.length = 0;
    }
    this.buckets.clear();
  }
}
export {
  ComposerQuoteBridge,
  parseComposerQuoteInput
};
