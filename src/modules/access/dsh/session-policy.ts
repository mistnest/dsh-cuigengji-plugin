import {HostRuns,type RunIntent} from '../../library/transactions/run-occupancy.ts';
import {readTraces} from '../../library/records/read-traces.ts';
import type {Context} from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-agent';
import type {Workspace, Row} from '../../workspace/operations/record-reader.ts';
import type {WorkspaceDispatcher} from '../../workspace/operations/command.ts';
import {errorInfo} from '../../../platform/errors.ts';
type PromptState={binding:Row|null;guidanceEnabled:boolean;preset:Row|null};
interface PolicyStore extends WorkspaceDispatcher {
  root?:string;
  admitRun?(run:RunIntent,target?:string,timeoutMs?:number):Promise<PromptState>;
  endRun?(run:RunIntent):Promise<void>;
  dispatchCommand?(action:string,args:Row,actor:Row,guard:((state:Workspace)=>void)|undefined,finish:(result:unknown,state:Workspace)=>Promise<Map<string,string|null>>,run?:RunIntent):Promise<unknown>;
  sessionAudit?(id:string|undefined,value:Row):Promise<Map<string,string|null>>;
  readSessionBinding?(sessionId: string, onBinding?: (binding: Row | null) => void): Promise<Row | null>;
  readSessionPrompt?(
    sessionId: string,
    onBinding?: (binding: Row | null) => void,
  ): Promise<{ binding: Row | null; guidanceEnabled: boolean; preset: Row | null }>;
}
interface PolicyOptions {
  store: PolicyStore;
  audit?(id: string | undefined, record: Row): Promise<void>;
  ready?(): Promise<unknown>;
  chatReady?():Promise<boolean>;
  invalidate?(error:unknown):void;
  use?<T>(fn:()=>Promise<T>):Promise<T>;
}
import { isReadAction } from '../catalog/actions.ts';
import {novelLifecycleActions, recyclesNovel} from '../../workspace/novels/lifecycle.ts';
import {createHash, randomUUID} from 'node:crypto';
const sessionKey = (id?: string) => createHash('sha256').update(id || '').digest('hex');

export function createSessionPolicy({ store, audit, ready = async () => undefined, invalidate, use=fn=>fn(), chatReady=async()=>{await ready();return true;} }: PolicyOptions) {
  const active = new Map<string, string>();
  const readRoundKey = (id: string) => active.get(id);
  const workingBooks = new Map<string,Set<string>>();
  let host=new HostRuns();
  const runs=new Map<string,{intent:RunIntent;admitted:boolean;retryAt?:number;pending?:Promise<PromptState>}>();
  const pendingEnds=new Set<Promise<void>>();
  function running(id:string){
    if (!active.has(id)) active.set(id, randomUUID());
    const previous=runs.get(id);
    if(previous && previous.intent.root!==store.root && !previous.admitted && !previous.pending){
      host.end(previous.intent);runs.delete(id);
    }
    if(store.root && store.admitRun && !runs.has(id))runs.set(id,{intent:host.start(store.root,id),admitted:false});
  }
  async function admit(id:string,target?:string,chat=false):Promise<PromptState|undefined>{
    const run=runs.get(id);if(!run || !store.admitRun)return;
    while(run.pending)await run.pending;
    if(run.admitted && (!target || run.intent.targetBooks.includes(target)))return;
    if(chat && (run.retryAt??0)>performance.now())throw Object.assign(Error('准入稍后重试'),{code:'STORE_BUSY'});
    // A bound writer needs the pinned template even when two editors autosave.
    // Only an ordinary, unbound chat may retire the plugin on brief contention.
    const admitRun=store.admitRun.bind(store);
    const pending=(async()=>{
      const unbound=chat && store.readSessionBinding && !await store.readSessionBinding(id);
      return admitRun(run.intent,target,unbound?60:undefined);
    })();
    run.pending=pending;
    try{const state=await pending;run.admitted=true;return state;}
    catch(error){if(chat && errorInfo(error).code==='STORE_BUSY')run.retryAt=performance.now()+150;throw error;}
    finally{if(run.pending===pending)run.pending=undefined;}
  }
  async function end(id:string){
    active.delete(id);workingBooks.delete(id);
    const run=runs.get(id);if(!run)return;
    const owner=host,retire=store.endRun?.bind(store);
    runs.delete(id);owner.end(run.intent);
    if(run.pending)await run.pending.catch(()=>{});
    // Publication can succeed even when retiring the journal reports an I/O error.
    if(run.admitted || run.intent.libraryEpoch){
      try{await retire?.(run.intent);}
      catch(error){
        // A new host incarnation must never make an abandoned row live again.
        if(!runs.size && owner===host){host=new HostRuns();await owner.close();}
        else if(retire){
          const retry=(ms:number)=>{
            const timer=setTimeout(()=>{
              if(owner===host)void retire(run.intent).catch(()=>retry(Math.min(30000,2*ms)));
            },ms);
            timer.unref();
          };
          retry(100);
        }
        throw error;
      }
    }
  }
  const rememberTarget = (sessionId: string | undefined, novelId?: string) => {
    if (!sessionId || !novelId || !active.has(sessionId)) return;
    if (!workingBooks.has(sessionId)) workingBooks.set(sessionId, new Set());
    workingBooks.get(sessionId)!.add(novelId);
  };
  const libraryActions = new Set(['binding.get', 'novel.list', 'novel.focus', 'novel.create']);
  const resolveBinding = async (sessionId?: string) => {
    await ready();
    if (sessionId && store.readSessionBinding) {
      return store.readSessionBinding(sessionId, binding => {
        if (binding?.novelId) rememberTarget(sessionId, binding.novelId);
      });
    }
    return store.dispatch('binding.get', {}, { kind: 'agent', sessionId });
  };
  const readPromptState = async (sessionId: string) => {
    // system-prompt/assemble runs immediately before agent/pre-step inside DSH's
    // preStep(). Mark the session active before I/O and remember its bound book
    // inside the Store lock so concurrent recycle checks see it immediately.
    running(sessionId);
    if(!await chatReady())return {binding:null,guidanceEnabled:false,preset:null};
    const first=await admit(sessionId,undefined,true);
    if(first)return first;
    if (store.readSessionPrompt) {
      const state = await store.readSessionPrompt(sessionId, binding => {
        if (binding?.novelId) rememberTarget(sessionId, binding.novelId);
      });
      return state;
    }
    const actor = { kind: 'agent', sessionId };
    const binding = await store.dispatch('binding.get', {}, actor);
    if (binding?.novelId) rememberTarget(sessionId, binding.novelId);
    const guidance = await store.dispatch('guidance.get', {}, actor);
    if (!guidance?.enabled) {
      return { binding, guidanceEnabled: false, preset: null };
    }
    const preset = binding ? await store.dispatch('preset.read', {}, actor) : null;
    return { binding, guidanceEnabled: true, preset };
  };
  const resolveNovel = async (sessionId?: string, requested?: string) => {
    const binding = await resolveBinding(sessionId);
    const current = binding?.activeNovelId || binding?.novelId;
    // Every conversation is library-scoped. Explicit novelId is a
    // temporary focus for this call; novel.focus persists it for later calls.
    if (requested) return requested;
    if (current) return current;
    throw new Error('此操作需要目标作品；请提供 novelId，或先用 novel.list 和 novel.focus 选择当前作品');
  };

  async function dispatch(action: string, args: Row = {}, actor: Row = { kind: 'agent' }) {
    const roundKey = actor.kind === 'agent' ? readRoundKey(actor.sessionId) : undefined;
    if(actor.kind==='agent' && typeof args?.novelId==='string')runs.get(actor.sessionId)?.intent.pendingBooks.add(args.novelId);
    await ready();
    if (action === 'binding.set' && active.has(actor.sessionId)) throw new Error('会话正在运行，请停止后切换小说或章节');
    if (novelLifecycleActions.includes(action) && actor.kind !== 'human') throw new Error('整部作品的回收、恢复与永久删除需要作者操作');
    if (actor.kind === 'agent') {
      if(active.has(actor.sessionId))running(actor.sessionId);
      if (!libraryActions.has(action)) args = {...args, novelId: await resolveNovel(actor.sessionId, args.novelId)};
      // Explicit cross-book calls do not rebind a conversation. Protect all
      // books used during this turn, including while a tool awaits the lock.
      rememberTarget(actor.sessionId, args.novelId);
      if(actor.sessionId)await admit(actor.sessionId,action==='novel.focus'?undefined:args.novelId);
    }
    const purgesWorks=action==='cleanup.apply'&&args.scope==='novel-trash';
    const guard = action === 'binding.set' || recyclesNovel(action, args) || purgesWorks ? (state: Workspace) => {
      if (action === 'binding.set' && active.has(actor.sessionId)) throw new Error('会话正在运行，请停止后切换小说或章节');
      if (recyclesNovel(action, args)||purgesWorks) {
        const targets=purgesWorks?Object.values(state.novels).filter(n=>n.archived&&(args.ids===undefined||Array.isArray(args.ids)&&args.ids.includes(n.id))).map(n=>n.id):[args.novelId || state.bindings[sessionKey(actor.sessionId)]?.novelId];
        for (const sessionId of active.keys()) if (targets.some(novelId=>novelId&&(state.bindings[sessionKey(sessionId)]?.novelId===novelId||workingBooks.get(sessionId)?.has(novelId)))) {
          throw Object.assign(new Error(`这部作品仍有 AI 写作任务在运行，请先停止相关会话，再${purgesWorks||action==='novel.purge'?'永久删除':'移入回收站'}`), {code: 'NOVEL_BUSY'});
        }
      }
    } : undefined;
    const record = (result:unknown) => {
      const entity=result && typeof result==='object' ? result as Row : undefined;
      return {
      action, actor: actor.kind, sessionId:actor.sessionId||null,
      novelId:action==='novel.create'?entity?.id:args.novelId||entity?.novelId,
      ...(action==='graph.updateMany' && Array.isArray(entity?.items) ? {edits:entity.items.map(({id,revision,changed}:Row)=>({id,revision,changed}))} : {}),
      entityId: entity?.id, entityTitle:entity?.title||entity?.name, revision: entity?.revision, reason: args.reason || '',
      };
    };
    const command=!isReadAction(action);
    const atomic=command && store.dispatchCommand && store.sessionAudit;
    const result=atomic ? await store.dispatchCommand!(action,args,actor,guard,(result)=>store.sessionAudit!(actor.sessionId,record(result)),actor.kind==='agent'?runs.get(actor.sessionId)?.intent:undefined)
      : await store.dispatch(action,args,actor,guard);
    if(actor.kind==='agent' && (action==='novel.create'||action==='novel.focus')){
      const target=action==='novel.create'?(result as Row)?.id:args.novelId;
      rememberTarget(actor.sessionId,target);
      const run=runs.get(actor.sessionId);
      if(run && target && !run.intent.targetBooks.includes(target))run.intent.targetBooks.push(target);
    }
    if (!command && actor.kind === 'agent' && store.root)
      readTraces(store.root).record(action, args.novelId, 'DSH 对话', actor.sessionId, result, undefined, roundKey);
    if(command && !atomic)await audit?.(actor.sessionId,record(result));
    return result;
  }

  function register(ctx: Context, memory: {disconnect(id: string): Promise<unknown>}) {
    const disconnect = (sessionId: string) => {
      // Status/disposal are emit events; do not leave an unhandled rejection.
      void memory.disconnect(sessionId).catch(error => ctx.logger?.warn?.(`cuigengji memory cleanup: ${error.message}`));
    };
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      const sessionId = String(agent.id);
      // DSH only emits pre-step for running agents. Record this before any I/O
      // so a simultaneous recycle sees the active session inside the lock.
      running(sessionId);
      try{await use(async()=>{
        if(runs.get(sessionId)?.admitted || !await chatReady())return;
        if(runs.has(sessionId))await admit(sessionId,undefined,true);else await resolveBinding(sessionId);
      });}
      catch(error){invalidate?.(error);if(!['CORRUPT_STORE','UPGRADE_SOURCE_MISSING','UPGRADE_REQUIRED','DATA_ROOT_MISSING','LIBRARY_CHANGED','LIBRARY_CHANGING','STORE_BUSY'].includes(errorInfo(error).code))throw error;}
      return next();
    });
    const stop=(id:string)=>{
      const task=end(id).catch(error=>ctx.logger?.warn?.('会话占用释放失败：'+error.message));
      pendingEnds.add(task);void task.finally(()=>pendingEnds.delete(task));
      disconnect(id);return task;
    };
    ctx.on('agent/status',({agent,status})=>{if(status==='running'){running(String(agent.id));return;}return stop(String(agent.id));});
    ctx.on('agent/disposed',({agent})=>stop(String(agent.id)));
    ctx.effect?.(()=>async()=>{
      try{await Promise.all([...runs.keys()].map(stop));await Promise.all(pendingEnds);}
      finally{const previous=host;host=new HostRuns();await previous.close();}
    });
  }
  return {dispatch,resolveBinding,readRoundKey,readPromptState:async(id:string)=>{try{return await readPromptState(id);}catch(error){invalidate?.(error);throw error;}},resolveNovel,register,isWriting:()=>active.size>0,clearFocusCache:async()=>{
    const previous=host;host=new HostRuns();workingBooks.clear();
    for(const [id,run] of runs){previous.end(run.intent);runs.delete(id);}
    await Promise.all(pendingEnds);await previous.close();
  }};
}
