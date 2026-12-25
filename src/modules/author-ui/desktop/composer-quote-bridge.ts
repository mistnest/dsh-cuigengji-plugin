export interface QueuedComposerQuote {
  readonly id: string;
  readonly text: string;
  readonly summary?: {
    readonly label: string;
    readonly title: string;
    readonly detail?: string;
    readonly body: string;
  };
  readonly focusComposer?: boolean;
  readonly createdAt: number;
}

interface SessionBucket {
  items: QueuedComposerQuote[];
  waiters: Set<() => void>;
  lastSeenPull: number;
}

const MAX_QUEUE_PER_SESSION = 20;
const ITEM_TTL_MS = 120_000;
const LISTENER_ACTIVE_MS = 25_000;
const MAX_WAIT_MS = 20_000;
const MAX_TEXT_CHARS = 24_000;

function trimString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

export function parseComposerQuoteInput(args: Record<string, unknown>): Omit<QueuedComposerQuote, 'id' | 'createdAt'> | null {
  const text = trimString(args.text, MAX_TEXT_CHARS);
  if (!text) return null;
  let summary: QueuedComposerQuote['summary'];
  if (args.summary && typeof args.summary === 'object' && !Array.isArray(args.summary)) {
    const raw = args.summary as Record<string, unknown>;
    const label = trimString(raw.label, 120);
    const title = trimString(raw.title, 240);
    const body = trimString(raw.body, 2000);
    const detail = trimString(raw.detail, 500);
    if (label && title && body) {
      summary = detail ? { label, title, detail, body } : { label, title, body };
    }
  }
  return {
    text,
    ...(summary ? { summary } : {}),
    ...(typeof args.focusComposer === 'boolean' ? { focusComposer: args.focusComposer } : {}),
  };
}

/**
 * In-memory bridge that delivers quote cards pushed from a standalone browser
 * window straight into the live DSH composer for the same session.
 */
export class ComposerQuoteBridge {
  private readonly buckets = new Map<string, SessionBucket>();
  private seq = 0;

  private bucket(sessionId: string): SessionBucket {
    let entry = this.buckets.get(sessionId);
    if (!entry) {
      entry = { items: [], waiters: new Set(), lastSeenPull: 0 };
      this.buckets.set(sessionId, entry);
    }
    return entry;
  }

  private prune(sessionId: string, now = Date.now()) {
    const entry = this.buckets.get(sessionId);
    if (!entry) return;
    entry.items = entry.items.filter(item => now - item.createdAt < ITEM_TTL_MS);
    if (!entry.items.length && !entry.waiters.size && now - entry.lastSeenPull > ITEM_TTL_MS) {
      this.buckets.delete(sessionId);
    }
  }

  push(sessionId: string, args: Record<string, unknown>, now = Date.now()): { delivered: boolean; queued: number } {
    const parsed = parseComposerQuoteInput(args);
    if (!parsed) throw Object.assign(new Error('引用内容不能为空'), { code: 'INVALID_INPUT' });
    this.prune(sessionId, now);
    const entry = this.bucket(sessionId);
    const listenerActive = entry.waiters.size > 0 || (now - entry.lastSeenPull <= LISTENER_ACTIVE_MS);
    if (!listenerActive) {
      return { delivered: false, queued: 0 };
    }
    const item: QueuedComposerQuote = {
      id: `q-${++this.seq}`,
      ...parsed,
      createdAt: now,
    };
    entry.items.push(item);
    if (entry.items.length > MAX_QUEUE_PER_SESSION) {
      entry.items.splice(0, entry.items.length - MAX_QUEUE_PER_SESSION);
    }
    for (const wake of [...entry.waiters]) wake();
    return { delivered: true, queued: entry.items.length };
  }

  async pull(
    sessionId: string,
    waitMs = 15_000,
    signal?: AbortSignal,
  ): Promise<{ items: QueuedComposerQuote[] }> {
    signal?.throwIfAborted();
    const now = Date.now();
    this.prune(sessionId, now);
    const entry = this.bucket(sessionId);
    entry.lastSeenPull = now;

    if (entry.items.length > 0) {
      const items = entry.items.splice(0);
      return { items };
    }

    const boundedWait = Math.max(0, Math.min(MAX_WAIT_MS, Number.isFinite(waitMs) ? waitMs : 0));
    if (boundedWait === 0) {
      return { items: [] };
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        entry.waiters.delete(done);
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        entry.waiters.delete(done);
        reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(done, boundedWait);
      timer.unref?.();
      entry.waiters.add(done);
      signal?.addEventListener('abort', onAbort, { once: true });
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
