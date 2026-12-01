import { join } from "node:path";
import { countManuscript } from "../../workspace/chapters/count.js";
import { within } from "../../../platform/files/paths.js";
import { hash, source } from "../../workspace/operations/records.js";
import { localDay } from "../../workspace/activity/activity.js";
import { ObserverInbox } from "../../../platform/files/observer-inbox.js";
import { observeCheckpoint } from "./observer-checkpoint.js";
function registerConversationActivity(ctx, libraries, available) {
  const pending = /* @__PURE__ */ new Map();
  const deferred = /* @__PURE__ */ new Map();
  const producers = /* @__PURE__ */ new WeakMap();
  const warn = (error) => ctx.logger?.warn?.("cuigengji conversation activity: " + error.message);
  const handoff = async (ticket) => {
    try {
      await ticket.persist();
    } catch (error) {
      if (available && ["DATA_ROOT_MISSING", "LIBRARY_CHANGED", "ENOENT", "ENODEV", "EIO"].includes(error?.code) && !await available()) return;
      throw error;
    }
  };
  const receive = (session, event) => {
    const message = event.data;
    if (event.type !== "user/message" || event.surfaceOp !== "append" || message?.source?.kind !== "user" || session.header?.origin === "subagent" || event.seq < session.inheritedEventCount) return;
    const switching = libraries.afterSwitch?.();
    if (switching) {
      const id = String(session.id), queue = deferred.get(id) ?? /* @__PURE__ */ new Set();
      const task2 = switching.then(() => receive(session, event)).finally(() => {
        queue.delete(task2);
        if (!queue.size) deferred.delete(id);
      });
      deferred.set(id, queue);
      queue.add(task2);
      void task2.catch(warn);
      return task2;
    }
    const count = countManuscript((message.content || []).filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text).join(""));
    if (!count || typeof message.id !== "string" || !message.id || !Number.isSafeInteger(event.time) || event.time < 0 || !Number.isFinite(new Date(event.time).getTime())) return;
    const sessionId = String(session.id), sessionKey = hash(sessionId);
    const tasks = pending.get(sessionId) ?? /* @__PURE__ */ new Set();
    pending.set(sessionId, tasks);
    const store = libraries.current.store;
    let inbox = producers.get(store);
    if (!inbox) {
      inbox = new ObserverInbox(join(store.root, "runtime", "activity-inbox"), false);
      producers.set(store, inbox);
    }
    const args = { count, time: event.time, sessionKey, inWorkspace: typeof session.header?.cwd === "string" && within(store.root, session.header.cwd), requestId: "chat:" + message.id };
    const day = localDay(new Date(event.time));
    const resolveFrame = () => store.routeChatInput(sessionKey, args.inWorkspace).then((route) => route && {
      ...route,
      key: hash(args.requestId),
      signature: hash(JSON.stringify({ action: "activity.input", args, actor: source({ kind: "activity", sessionId }) })),
      day,
      time: args.time,
      count
    });
    let frame;
    let attempt;
    const ticket = { persist: () => attempt ??= (async () => {
      if (frame === void 0) frame = available && !await available() ? null : await resolveFrame();
      if (frame) {
        await store.checkLocation?.();
        await inbox.append(frame);
      }
      tasks.delete(ticket);
      if (!tasks.size) pending.delete(sessionId);
    })().finally(() => {
      attempt = void 0;
    }) };
    tasks.add(ticket);
    const task = libraries.use(() => handoff(ticket));
    void task.catch(warn);
    return task;
  };
  ctx.on("session/event", receive);
  const drain = async () => {
    await Promise.all([...pending.values()].flatMap((tasks) => [...tasks].map((task) => task.persist())));
  };
  observeCheckpoint(ctx, (session) => {
    const tasks = pending.get(String(session.id)), waiting = deferred.get(String(session.id));
    if (tasks?.size || waiting?.size) return Promise.all([...waiting ?? [], ...[...tasks ?? []].map(handoff)]);
  });
  ctx.effect?.(() => {
    let archiving;
    const tick = () => {
      archiving ??= libraries.use(async () => {
        if (available && !await available()) return;
        if (pending.size) await drain();
        await libraries.current.store.compactChatInputs();
      }).catch(warn).finally(() => {
        archiving = void 0;
      });
    };
    const timer = setInterval(tick, 5e3);
    timer.unref();
    return async () => {
      clearInterval(timer);
      await Promise.all([...deferred.values()].flatMap((group) => [...group]));
      await drain();
      await archiving;
      await libraries.use(() => libraries.current.store.compactChatInputs());
    };
  });
  return drain;
}
export {
  registerConversationActivity
};
