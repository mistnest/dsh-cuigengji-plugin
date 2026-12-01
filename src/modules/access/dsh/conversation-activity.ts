import {join} from 'node:path';
import {countManuscript} from '../../workspace/chapters/count.ts';
import {within} from '../../../platform/files/paths.ts';
import {hash,source} from '../../workspace/operations/records.ts';
import {localDay,type ChatInputFrame} from '../../workspace/activity/activity.ts';
import type {LibraryAccess} from '../../library/roots/service.ts';
import type {ProjectStore} from '../../library/records/project-store.ts';
import {ObserverInbox} from '../../../platform/files/observer-inbox.ts';
import {observeCheckpoint} from './observer-checkpoint.ts';

type ActivityLibrary=LibraryAccess<{store:Pick<ProjectStore,'root'|'routeChatInput'|'compactChatInputs'> & Partial<Pick<ProjectStore,'checkLocation'>>}> & {afterSwitch?():Promise<void>|undefined};
type Receipt={persist:()=>Promise<void>};
export function registerConversationActivity(ctx:any,libraries:ActivityLibrary,available?:()=>Promise<boolean>){
  const pending=new Map<string,Set<Receipt>>();
  const deferred=new Map<string,Set<Promise<void>>>();
  const producers=new WeakMap<object,ObserverInbox<ChatInputFrame>>();
  const warn=(error:any)=>ctx.logger?.warn?.('cuigengji conversation activity: '+error.message);
  // Keep an attributed receipt in memory across a disconnected mount. Library switches
  // still use the strict drain so a pending receipt cannot move to a different library.
  const handoff=async(ticket:Receipt)=>{
    try{await ticket.persist();}catch(error:any){
      if(available && ['DATA_ROOT_MISSING','LIBRARY_CHANGED','ENOENT','ENODEV','EIO'].includes(error?.code) && !await available())return;
      throw error;
    }
  };
  const receive=(session:any,event:any):Promise<void>|undefined=>{
    const message=event.data;
    if(event.type!=='user/message'||event.surfaceOp!=='append'||message?.source?.kind!=='user'||session.header?.origin==='subagent'||event.seq<session.inheritedEventCount)return;
    const switching=libraries.afterSwitch?.();
    if(switching){
      const id=String(session.id),queue=deferred.get(id)??new Set<Promise<void>>();
      const task=switching.then(()=>receive(session,event)).finally(()=>{queue.delete(task);if(!queue.size)deferred.delete(id);});
      deferred.set(id,queue);queue.add(task);void task.catch(warn);return task;
    }
    const count=countManuscript((message.content||[]).filter((part:any)=>part.type==='text'&&typeof part.text==='string').map((part:any)=>part.text).join(''));
    if(!count||typeof message.id!=='string'||!message.id||!Number.isSafeInteger(event.time)||event.time<0||!Number.isFinite(new Date(event.time).getTime()))return;
    const sessionId=String(session.id),sessionKey=hash(sessionId);
    const tasks=pending.get(sessionId)??new Set<Receipt>();pending.set(sessionId,tasks);
    const store=libraries.current.store;
    let inbox=producers.get(store);
    if(!inbox){inbox=new ObserverInbox(join(store.root,'runtime','activity-inbox'),false);producers.set(store,inbox);}
    const args={count,time:event.time,sessionKey,inWorkspace:typeof session.header?.cwd==='string'&&within(store.root,session.header.cwd),requestId:'chat:'+message.id};
    const day=localDay(new Date(event.time));
    const resolveFrame=()=>store.routeChatInput(sessionKey,args.inWorkspace).then(route=>route&&({
      ...route,key:hash(args.requestId),signature:hash(JSON.stringify({action:'activity.input',args,actor:source({kind:'activity',sessionId})})),
      day,time:args.time,count
    }));
    let frame:Awaited<ReturnType<typeof resolveFrame>>|undefined;
    let attempt:Promise<void>|undefined;
    const ticket:Receipt={persist:()=>attempt??=(async()=>{
      if(frame===undefined)frame=available && !await available()?null:await resolveFrame();
      if(frame){await store.checkLocation?.();await inbox!.append(frame);}
      tasks.delete(ticket);if(!tasks.size)pending.delete(sessionId);
    })().finally(()=>{attempt=undefined;})};
    tasks.add(ticket);
    const task=libraries.use(()=>handoff(ticket));
    void task.catch(warn);
    return task;
  };
  ctx.on('session/event',receive);
  const drain=async()=>{await Promise.all([...pending.values()].flatMap(tasks=>[...tasks].map(task=>task.persist())));};
  observeCheckpoint(ctx,(session:any)=>{
    const tasks=pending.get(String(session.id)),waiting=deferred.get(String(session.id));
    if(tasks?.size||waiting?.size)return Promise.all([...(waiting??[]),...[...(tasks??[])].map(handoff)]);
  });
  ctx.effect?.(()=>{
    let archiving:Promise<void>|undefined;
    const tick=()=>{archiving??=libraries.use(async()=>{
      if(available && !await available())return;
      if(pending.size)await drain();
      await libraries.current.store.compactChatInputs();
    }).catch(warn).finally(()=>{archiving=undefined;});};
    const timer=setInterval(tick,5000);timer.unref();
    return async()=>{
      clearInterval(timer);
      await Promise.all([...deferred.values()].flatMap(group=>[...group]));
      await drain();
      await archiving;
      await libraries.use(()=>libraries.current.store.compactChatInputs());
    };
  });
  return drain;
}
