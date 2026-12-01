import {channel} from 'node:diagnostics_channel';
import {createHmac,randomBytes} from 'node:crypto';

const timing=channel('cuigengji.observer.latency');
const salt=randomBytes(32);
type Flush=(session:any)=>Promise<unknown>|undefined|void;
const checkpoints=new WeakMap<object,Set<Flush>>();

export function markObserverStage(stage:string,id:string) {
  if(timing.hasSubscribers)timing.publish({stage,at:performance.now(),session:createHmac('sha256',salt).update(id).digest('hex').slice(0,16)});
}

export function observeCheckpoint(ctx:any,flush:Flush) {
  let owners=checkpoints.get(ctx);
  if(!owners){
    const callbacks=new Set<Flush>(); owners=callbacks;checkpoints.set(ctx,callbacks);
    ctx.on('session/flush',(session:any)=>{
      const id=String(session.id);
      markObserverStage('checkpoint-start',id);
      const pending=[];
      for(const callback of callbacks){const result=callback(session);if(result)pending.push(result);}
      if(pending.length)return Promise.all(pending).then(()=>markObserverStage('handoff-complete',id));
      markObserverStage('handoff-complete',id);
    });
    ctx.on('llm/stream',(options:any,next:()=>AsyncIterable<unknown>)=>{
      if(!timing.hasSubscribers||options.sessionId===undefined)return next();
      return (async function*(){
        const id=String(options.sessionId);
        // This is the downstream middleware boundary. A provider can mark its
        // exact entry separately without exposing its request or response.
        markObserverStage('adapter-dispatch',id);
        let first=true;
        for await(const chunk of next()){
          if(first){first=false;markObserverStage('first-chunk',id);}
          yield chunk;
        }
      })();
    });
  }
  owners.add(flush);
}
