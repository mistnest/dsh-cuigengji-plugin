import {snapshot} from '../platform/files/storage-head.ts';
import {readHistoryPolicy} from '../modules/library/records/history-policy.ts';
import {readMemoryPolicy} from '../modules/library/records/memory-policy.ts';
import {Store} from './store.ts';
import {WorkData} from '../modules/library/archives/workspace-archive.ts';
import {TransferService} from '../modules/library/archives/transfer-service.ts';
import {UpgradeCoordinator} from '../modules/library/upgrade/upgrade.ts';
import {QueryService} from '../modules/workspace/queries/service.ts';
import {LibraryRoots, type LibraryOptions} from '../modules/library/roots/service.ts';
export {within} from '../platform/files/paths.ts';

export function createLibraryRuntime(root:string,options:{allowCreate?:boolean}={}) {
  const store=new Store(root,options),workData=new WorkData(store),maintenance=new UpgradeCoordinator(store);
  return {store,workData,maintenance,queries:new QueryService(store),transfer:new TransferService(store,workData)};
}
export type LibraryRuntime=ReturnType<typeof createLibraryRuntime>;

export class LibraryService extends LibraryRoots<LibraryRuntime> {
  // Only short reads enter the gate. A browser launch must never own a library lease.
  windowVersion() {
    return this.use(async()=>{
      const {store,maintenance}=this.current;
      const root=store.root,epoch=this.libraryEpoch;
      await maintenance.ensureReady();
      // Library policies are published outside the project transaction journal.
      return snapshot(root,async head=>head?{
        root,epoch,stamp:JSON.stringify([head.rootEpoch,head.generation,head.txId,await readHistoryPolicy(root),await readMemoryPolicy(root)]),
      }:undefined);
    });
  }

  constructor(root: string, options: LibraryOptions = {}) {
    super(root, createLibraryRuntime, options);
  }
}
