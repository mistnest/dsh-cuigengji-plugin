import { observeCheckpoint } from "./observer-checkpoint.js";
import { resolve } from "node:path";
import { realpathSync } from "node:fs";
import { createHash } from "node:crypto";
const IMMEDIATE_EVENTS = /* @__PURE__ */ new Set(["assistant/message", "assistant/attempt", "turn/end", "session/title", "approval/asked", "approval/decided", "user-questions/asked", "user-questions/resolved"]);
const CURSOR_STEP_EVENTS = /* @__PURE__ */ new Set(["turn/start", "step/start", "llm/retry-started"]);
function extractUsageSample(data) {
  if (data?.usage) return data.usage;
  const stream = Array.isArray(data?.stream) ? data.stream : data?.stream?.chunks;
  if (Array.isArray(stream)) for (let i = stream.length - 1; i >= 0; i--) {
    const chunk = stream[i]?.chunk ?? stream[i];
    if (chunk?.type === "usage") return chunk.usage;
  }
  return void 0;
}
function slimEvent(event) {
  const type = event?.type, d = event?.data || {};
  let data = {};
  if (type === "session/title") data = { title: d.title };
  else if (CURSOR_STEP_EVENTS.has(type)) data = { turn: d.turn, step: d.step };
  else if (type === "assistant/message" || type === "assistant/attempt") {
    const usage = extractUsageSample(d), route = d.message?.source || d.source;
    data = {
      turn: d.turn,
      step: d.step,
      ...typeof d.usageIdentity === "string" ? { usageIdentity: d.usageIdentity } : {},
      ...usage !== void 0 ? { usage } : {},
      ...route && (route.provider || route.model) ? { message: { source: { provider: route.provider, model: route.model } } } : {}
    };
  } else if (type === "turn/end") data = { turn: d.turn, reason: typeof d.reason === "string" ? d.reason : d.reason?.kind };
  else if (type === "approval/asked" || type === "approval/decided" || type === "user-questions/asked" || type === "user-questions/resolved" || type === "user/message") {
    if (typeof d.id === "string") data.id = d.id;
  }
  return { seq: event.seq, time: event.time, type, data, noop: !IMMEDIATE_EVENTS.has(type) && !CURSOR_STEP_EVENTS.has(type) && type !== "user/message" };
}
const firstSeq = (event) => event.fromSeq ?? event.seq;
function registerUsage(ctx, usage) {
  const persistence = ctx.get?.("sessionPersistence");
  const root = persistence?.rootPath ?? persistence?.root ?? ctx.get?.("profileContext")?.dir ?? process.env.DSH_PROFILE_DIR;
  let profile;
  if (typeof root === "string") {
    try {
      profile = realpathSync.native(root);
    } catch {
      profile = resolve(root);
    }
  }
  const source = profile ? "dsh:" + createHash("sha256").update(profile).digest("hex") : "dsh";
  const sessions = /* @__PURE__ */ new Map(), initialized = /* @__PURE__ */ new Set();
  let closed = false, catchup;
  const warn = (error) => ctx.logger?.warn?.("cuigengji usage: " + error.message);
  function receiver(id, inherited = 0) {
    let state = sessions.get(id);
    if (!state) {
      state = { entry: { sessionId: id, source, inherited, events: [] }, dirty: false, through: -1, handed: -1, failures: 0 };
      sessions.set(id, state);
    }
    state.entry.inherited = Math.max(state.entry.inherited, inherited);
    return state;
  }
  function snapshot() {
    return [...sessions.values()].filter((s) => s.entry.events.length).map((s) => ({ ...s.entry, events: [...s.entry.events] }));
  }
  async function replay(state) {
    const id = state.entry.sessionId;
    const cursor = await usage.claimObserverCursor(id, source);
    if (!persistence?.open) return;
    const handle = await persistence.open(id, "read");
    try {
      state.entry.inherited = Math.max(state.entry.inherited, handle.inheritedEventCount || 0);
      let offset = Math.max(cursor + 1, state.entry.inherited);
      for (; ; ) {
        const batch = await handle.read(offset, 500);
        if (!batch.events.length) break;
        const firstLive = state.entry.events[0];
        const old = batch.events.filter((e) => !firstLive || e.seq < firstSeq(firstLive));
        if (old.some((e, i) => e.seq !== offset + i)) throw Error("\u5386\u53F2\u4F1A\u8BDD\u4E8B\u4EF6\u5E8F\u53F7\u4E0D\u8FDE\u7EED");
        if (old.length) await usage.ingest(id, old.map(slimEvent), source, handle.inheritedEventCount || 0, false, { background: true });
        if (old.length < batch.events.length) break;
        offset = old.at(-1).seq + 1;
      }
    } finally {
      await handle.close();
    }
  }
  function handoff(state) {
    if (persistence?.open) return;
    if (!state.dirty || state.through <= state.handed) return state.handoff;
    const events = state.entry.events.filter((e) => e.seq > state.handed && e.seq <= state.through);
    if (!events.length) return state.handoff;
    const high = events.at(-1).seq, batch = { ...state.entry, events };
    const previous = state.handoff;
    if (previous) return previous.then(() => handoff(state));
    const task = usage.inbox.append(batch).then(() => {
      state.handed = high;
    }).finally(() => {
      if (state.handoff === task) state.handoff = void 0;
    });
    state.handoff = task;
    return task;
  }
  async function settle(state) {
    const id = state.entry.sessionId;
    if (!initialized.has(id)) {
      await replay(state);
      initialized.add(id);
      if (usage.hasPendingNotification(id)) {
        const clear = [...state.entry.events].reverse().find((e) => e.type === "turn/start" || e.type === "user/message");
        if (clear) {
          state.dirty = true;
          state.through = Math.max(state.through, clear.seq);
        }
      }
    }
    while (state.dirty) {
      await handoff(state);
      const ready = state.entry.events.filter((e) => e.seq <= state.through);
      if (!ready.length) break;
      const cursor = await usage.cursor(id, source);
      let next = Math.max(cursor + 1, state.entry.inherited);
      const events = [];
      for (const event of ready) {
        if (firstSeq(event) > next) break;
        events.push(event);
        next = Math.max(next, event.seq + 1);
      }
      if (!events.length) {
        await replay(state);
        if (await usage.cursor(id, source) <= cursor) throw Error("\u4F1A\u8BDD\u4E8B\u4EF6\u5E8F\u53F7\u4E0D\u8FDE\u7EED");
        continue;
      }
      const high = events.at(-1).seq;
      await usage.ingest(id, events, source, state.entry.inherited, true);
      state.entry.events = state.entry.events.filter((e) => e.seq > high);
      state.dirty = state.through > high;
    }
    state.failures = 0;
    usage.observerError(id);
  }
  function schedule(state) {
    if (state.task) return state.task;
    const task = settle(state).catch((error) => {
      usage.observerError(state.entry.sessionId, "\u4F1A\u8BDD\u7528\u91CF\u4EA4\u63A5\u6216\u7ED3\u7B97\u5931\u8D25\uFF0C\u6B63\u5728\u91CD\u8BD5");
      if (!closed && !state.retry) {
        state.retry = setTimeout(() => {
          state.retry = void 0;
          void schedule(state).catch(warn);
        }, Math.min(3e4, 100 * 2 ** Math.min(state.failures++, 8)));
        state.retry.unref();
      }
      throw error;
    }).finally(() => {
      state.task = void 0;
      if (!closed && state.dirty && !state.retry) void schedule(state).catch(warn);
    });
    state.task = task;
    return task;
  }
  async function drain(id) {
    for (const state of sessions.values()) if ((id === void 0 || id === state.entry.sessionId) && (state.dirty || state.task)) {
      if (state.task) await state.task.catch(() => {
      });
      if (state.dirty) await schedule(state);
    }
    await usage.recoverInbox();
  }
  usage.attachObserver(snapshot, drain, source);
  ctx.on("session/event", (session, event) => {
    if (closed || event.seq < (session.inheritedEventCount || 0)) return;
    const state = receiver(String(session.id), session.inheritedEventCount || 0);
    const slim = slimEvent(event), events = state.entry.events, last = events.at(-1);
    if (last?.seq === slim.seq) return;
    if (last?.noop && slim.noop && last.seq + 1 === slim.seq) events[events.length - 1] = { ...slim, fromSeq: firstSeq(last) };
    else if (!last || last.seq < slim.seq) events.push(slim);
    else if (!events.some((e) => firstSeq(e) <= slim.seq && e.seq >= slim.seq)) {
      events.push(slim);
      events.sort((a, b) => a.seq - b.seq);
    }
    if (!IMMEDIATE_EVENTS.has(event.type) && !(["turn/start", "user/message"].includes(event.type) && (usage.hasPendingNotification(state.entry.sessionId) || events.some((e) => e.type === "approval/asked" || e.type === "user-questions/asked")))) return;
    state.dirty = true;
    state.through = Math.max(state.through, event.seq);
    void handoff(state)?.catch(warn);
    usage.observed();
    if (!state.retry) void schedule(state).catch(warn);
  });
  observeCheckpoint(ctx, (session) => {
    const state = sessions.get(String(session.id));
    return state ? handoff(state) : void 0;
  });
  ctx.on("session/created", (session) => {
    void schedule(receiver(String(session.id), session.inheritedEventCount || 0)).catch(warn);
  });
  ctx.on("user-questions/request", async (request, next) => {
    const sessionId = String(request.agent?.session?.id || request.agent?.id || ""), id = "question:" + source + ":" + String(request.wait?.callId || Date.now()) + ":" + sessionId;
    void usage.notification({ id, kind: "question", sessionId, observerSource: source, time: Date.now(), text: "AI \u6709\u95EE\u9898\u60F3\u8BF7\u4F60\u51B3\u5B9A\u3002", pending: true }).catch(warn);
    try {
      return await next();
    } finally {
      void usage.resolveNotification(id).catch(warn);
    }
  });
  async function replayPage(ids) {
    const cursors = await usage.historyCursors(ids, source);
    const batch = [];
    for (const id of ids) {
      if (closed) break;
      if (sessions.has(id) || cursors.get(id) === null) {
        await schedule(receiver(id));
        continue;
      }
      const handle = await persistence.open(id, "read");
      let complete = false;
      try {
        const inherited = handle.inheritedEventCount || 0, offset = Math.max(inherited, (cursors.get(id) ?? -1) + 1);
        const { events } = await handle.read(offset, 64);
        if (events.some((e, i) => e.seq !== offset + i)) throw Error("\u5386\u53F2\u4F1A\u8BDD\u4E8B\u4EF6\u5E8F\u53F7\u4E0D\u8FDE\u7EED");
        complete = events.length === 0 || events.length < 64 && !(await handle.read(offset + events.length, 1)).events.length;
        if (complete) batch.push({ sessionId: id, source, inherited, events: events.map(slimEvent) });
      } finally {
        await handle.close();
      }
      if (!complete) await schedule(receiver(id));
    }
    const cold = (id) => !sessions.has(id);
    const consumed = await usage.ingestHistory(batch.filter((entry) => entry.events.length), cold);
    for (const entry of batch) if (cold(entry.sessionId) && (!entry.events.length || consumed.has(entry.sessionId))) initialized.add(entry.sessionId);
  }
  const scan = () => {
    if (closed || catchup) return;
    catchup = (async () => {
      await usage.recoverInbox();
      const ids = [...new Set((await persistence?.list?.() || []).map((item) => item?.header?.id).filter((id) => typeof id === "string" && !initialized.has(id)))];
      for (let i = 0; i < ids.length && !closed; i += 32) await replayPage(ids.slice(i, i + 32));
    })().catch(warn).finally(() => {
      catchup = void 0;
    });
  };
  const boot = setTimeout(scan, 200), timer = setInterval(scan, 6e4);
  boot.unref();
  timer.unref();
  usage.start();
  ctx.effect?.(() => async () => {
    closed = true;
    clearTimeout(boot);
    clearInterval(timer);
    for (const state of sessions.values()) clearTimeout(state.retry);
    await catchup;
    await drain();
    await usage.close();
  });
}
export {
  registerUsage
};
