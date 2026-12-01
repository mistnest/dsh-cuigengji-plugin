import { Worker } from "node:worker_threads";
function exportResponse(root, action, args, actor, rpcId, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./export-worker.js", import.meta.url), { workerData: { root, action, args, actor, rpcId } });
    const abort = () => {
      void worker.terminate();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.once("error", reject);
    worker.once("message", (message) => {
      if (message.error) reject(Object.assign(Error(message.error.message), message.error));
      else resolve(message.bytes);
    });
    worker.once("exit", (code) => {
      signal.removeEventListener("abort", abort);
      reject(Error("\u5BFC\u51FA\u5DE5\u4F5C\u7EBF\u7A0B\u9000\u51FA\uFF08" + code + "\uFF09"));
    });
  });
}
export {
  exportResponse
};
