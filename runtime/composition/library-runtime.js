import { snapshot } from "../platform/files/storage-head.js";
import { readHistoryPolicy } from "../modules/library/records/history-policy.js";
import { readMemoryPolicy } from "../modules/library/records/memory-policy.js";
import { Store } from "./store.js";
import { WorkData } from "../modules/library/archives/workspace-archive.js";
import { TransferService } from "../modules/library/archives/transfer-service.js";
import { UpgradeCoordinator } from "../modules/library/upgrade/upgrade.js";
import { QueryService } from "../modules/workspace/queries/service.js";
import { LibraryRoots } from "../modules/library/roots/service.js";
import { within } from "../platform/files/paths.js";
function createLibraryRuntime(root, options = {}) {
  const store = new Store(root, options), workData = new WorkData(store), maintenance = new UpgradeCoordinator(store);
  return { store, workData, maintenance, queries: new QueryService(store), transfer: new TransferService(store, workData) };
}
class LibraryService extends LibraryRoots {
  // Only short reads enter the gate. A browser launch must never own a library lease.
  windowVersion() {
    return this.use(async () => {
      const { store, maintenance } = this.current;
      const root = store.root, epoch = this.libraryEpoch;
      await maintenance.ensureReady();
      return snapshot(root, async (head) => head ? {
        root,
        epoch,
        stamp: JSON.stringify([head.rootEpoch, head.generation, head.txId, await readHistoryPolicy(root), await readMemoryPolicy(root)])
      } : void 0);
    });
  }
  constructor(root, options = {}) {
    super(root, createLibraryRuntime, options);
  }
}
export {
  LibraryService,
  createLibraryRuntime,
  within
};
