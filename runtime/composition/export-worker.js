import { workerData, parentPort } from "node:worker_threads";
import { Store } from "./store.js";
import { WorkData } from "../modules/library/archives/workspace-archive.js";
import { TransferService } from "../modules/library/archives/transfer-service.js";
import { errorInfo } from "../platform/errors.js";
const { root, action, args, actor, rpcId } = workerData;
try {
  const store = new Store(root, { allowCreate: false }), archive = new WorkData(store);
  let value;
  switch (action) {
    case "workspace.export":
      value = await archive.export();
      break;
    case "transfer.export":
      value = await new TransferService(store, archive).export(args);
      break;
    case "novel.export":
      value = await store.dispatchQuery(action, args, actor);
      break;
    default:
      throw Error("\u672A\u77E5\u5BFC\u51FA\u64CD\u4F5C");
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ type: "server-response", rpcId, result: { ok: true, value } })).buffer;
  parentPort.postMessage({ bytes }, [bytes]);
} catch (error) {
  parentPort.postMessage({ error: errorInfo(error) });
}
