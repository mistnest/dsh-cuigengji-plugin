import {Worker} from 'node:worker_threads';
import type {Row} from '../modules/workspace/operations/record-reader.ts';

/** Keep JSON encoding and digesting a portable archive off the host event loop.
 * Only the finished byte buffer crosses the thread boundary. */
export function exportResponse(root:string,action:string,args:Row,actor:Row,rpcId:string,signal:AbortSignal){
  signal.throwIfAborted();
  return new Promise<ArrayBuffer>((resolve,reject)=>{
    const worker=new Worker(new URL('./export-worker.ts',import.meta.url),{workerData:{root,action,args,actor,rpcId}});
    const abort=()=>{void worker.terminate();reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    worker.once('error',reject);
    worker.once('message',message=>{
      if(message.error)reject(Object.assign(Error(message.error.message),message.error));
      else resolve(message.bytes);
    });
    worker.once('exit',code=>{
      signal.removeEventListener('abort',abort);
      reject(Error('导出工作线程退出（'+code+'）'));
    });
  });
}
