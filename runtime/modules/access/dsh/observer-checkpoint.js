import { channel } from "node:diagnostics_channel";
import { createHmac, randomBytes } from "node:crypto";
const timing = channel("cuigengji.observer.latency");
const salt = randomBytes(32);
const checkpoints = /* @__PURE__ */ new WeakMap();
function markObserverStage(stage, id) {
  if (timing.hasSubscribers) timing.publish({ stage, at: performance.now(), session: createHmac("sha256", salt).update(id).digest("hex").slice(0, 16) });
}
function observeCheckpoint(ctx, flush) {
  let owners = checkpoints.get(ctx);
  if (!owners) {
    const callbacks = /* @__PURE__ */ new Set();
    owners = callbacks;
    checkpoints.set(ctx, callbacks);
    ctx.on("session/flush", (session) => {
      const id = String(session.id);
      markObserverStage("checkpoint-start", id);
      const pending = [];
      for (const callback of callbacks) {
        const result = callback(session);
        if (result) pending.push(result);
      }
      if (pending.length) return Promise.all(pending).then(() => markObserverStage("handoff-complete", id));
      markObserverStage("handoff-complete", id);
    });
    ctx.on("llm/stream", (options, next) => {
      if (!timing.hasSubscribers || options.sessionId === void 0) return next();
      return (async function* () {
        const id = String(options.sessionId);
        markObserverStage("adapter-dispatch", id);
        let first = true;
        for await (const chunk of next()) {
          if (first) {
            first = false;
            markObserverStage("first-chunk", id);
          }
          yield chunk;
        }
      })();
    });
  }
  owners.add(flush);
}
export {
  markObserverStage,
  observeCheckpoint
};
