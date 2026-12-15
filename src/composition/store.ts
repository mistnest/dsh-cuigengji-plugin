import {publish} from '../platform/files/storage-head.ts';
import {readTraces} from '../modules/library/records/read-traces.ts';
import {historyPolicyPath, readHistoryPolicy} from '../modules/library/records/history-policy.ts';
import {historyPolicy} from '../modules/workspace/cleanup/policy.ts';
import {exists} from '../modules/library/upgrade/backup.ts';
import {readPlanningSnapshot,readDecorations} from '../modules/workspace/planning/overview.ts';
import {checkOccupancy,stageRun,retireRun,type RunIntent} from '../modules/library/transactions/run-occupancy.ts';
import {isReadAction} from '../modules/access/catalog/actions.ts';
import {digest as sessionHash,type FileChanges} from '../modules/library/transactions/file-transaction.ts';
const needsCapture = Symbol('capture missing session preset');
import { loadActionRecords } from '../modules/workspace/operations/read.ts';
import type { Row, Workspace } from '../modules/workspace/operations/record-reader.ts';
import { runWorkspaceTransaction } from '../modules/library/transactions/workspace-transaction.ts';
import { ProjectStore } from '../modules/library/records/project-store.ts';
import { importNovel, validateMigration } from '../modules/workspace/novels/import.ts';
import { executeOperation } from '../modules/workspace/operations/execute.ts';
import { validateWorkspaceOperation,workspaceCommand } from '../modules/workspace/operations/command.ts';
import { fail } from '../modules/workspace/operations/records.ts';
import { readSessionPreset } from '../modules/workspace/presets/session.ts';
import { bindingAction } from '../modules/workspace/novels/session/actions.ts';
import { presetAction } from '../modules/workspace/presets/actions.ts';

export { StoreError } from '../modules/workspace/operations/records.ts';

const empty = () => ({ schemaVersion: 1, novels: {}, bindings: {}, requests: {} });

/** Lock, load, and commit one operation on a project workspace. */
export class Store extends ProjectStore {
  constructor(root: string, options = {}) {
    super(
      root,
      empty,
      (state: unknown): asserts state is Workspace => {
        const value = state as Partial<Workspace> | null;
        if (!value || value.schemaVersion !== 1 || !value.novels || !value.bindings || !value.requests)
          fail('CORRUPT_STORE', '不支持的数据格式');
      },
      options,
    );
  }

  loadForAction(action: string, args: Row, actor: Row) {
    return this.openRecords(false).then((read) => loadActionRecords(read, action, args, actor));
  }

  loadForQuery(action: string, args: Row) {
    return this.openRecords(true).then((read) => loadActionRecords(read, action, args, {}));
  }

  withQuerySnapshot<Result>(action: string, args: Row, read: (state: Workspace) => Promise<Result>) {
    return this.withPublishedView(() => this.loadForQuery(action,args)).then(read);
  }

  openSibling(root: string) {
    return new Store(root, { allowCreate: false });
  }

  validateMigration(state: Workspace) {
    validateMigration(state);
  }

  validateProject(novel: Row) {
    this.importNovel({ novels: {} }, { backup: { format: 'cuigengji', schemaVersion: 2, novel } });
  }

  importNovel(state: Pick<Workspace, 'novels'>, args: Row) {
    return importNovel(state, args);
  }

  async readSessionBinding(sessionId: string, onBinding?: (binding: Row | null) => void): Promise<Row | null> {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      const fallback = await this.dispatch('binding.get', {}, { kind: 'agent', sessionId });
      onBinding?.(fallback);
      return fallback;
    }
    const narrow = await this.withPublishedView(() => this.readNarrowSessionState(sessionId, false, ({ library, bindings }) => {
      const state = { ...library.metadata, schemaVersion: 1, novels: library.novels, bindings, requests: {} } as Workspace;
      const binding = bindingAction(state, 'binding.get', {}, { kind: 'agent', sessionId }) as Row | null;
      return binding;
    }));
    if (narrow.hit) {onBinding?.(narrow.value);return narrow.value;}
    const fallback = await this.dispatch('binding.get', {}, { kind: 'agent', sessionId });
    onBinding?.(fallback);
    return fallback;
  }

  async readSessionPrompt(
    sessionId: string,
    onBinding?: (binding: Row | null) => void,
  ): Promise<{ binding: Row | null; guidanceEnabled: boolean; preset: Row | null }> {
    const state = await this.captureIfAbsent(changes => this.promptState(sessionId, changes));
    onBinding?.(state.binding);
    return state;
  }

  private async captureIfAbsent<T>(read:(changes?:FileChanges)=>Promise<T>):Promise<T> {
    try {return await this.withPublishedView(() => read(),true);}
    catch(error){if(error !== needsCapture) throw error;}
    return this.withLock(async()=>{
      await this.transaction.recover();
      const changes:FileChanges = new Map();
      const value = await read(changes);
      await this.transaction.commit(changes);
      return value;
    });
  }

  private async promptState(sessionId: string, changes?:FileChanges,requireReady=false) {
    const actor = {kind:'agent',sessionId};
    const narrow = await this.readNarrowSessionState(sessionId,true,async ({library,bindings,novel,loadSnapshot})=>{
      const state = {...library.metadata,schemaVersion:1,novels:library.novels,bindings,requests:{}} as Workspace;
      const binding = bindingAction(state,'binding.get',{},actor) as Row|null;
      const guidanceEnabled = (bindingAction(state,'guidance.get',{},actor) as {enabled:boolean}).enabled;
      const preset = guidanceEnabled && binding && novel ? await presetAction(novel,'preset.read',{},actor,binding,
        (book,args,reader,chapter)=>readSessionPreset(book,args,reader,chapter,{loadSnapshot:loadSnapshot!,
          saveSnapshot:async(path,value)=>{if(!changes) throw needsCapture;changes.set(path,JSON.stringify(value));}})) as Row : null;
      return {binding,guidanceEnabled,preset};
    });
    if(narrow.hit)return narrow.value;
    if(requireReady)fail('UPGRADE_REQUIRED','作品库尚未就绪，请先完成维护检查');
    const state=await this.readStoredWorkspace();
    const binding=bindingAction(state,'binding.get',{},actor) as Row|null;
    const guidanceEnabled=(bindingAction(state,'guidance.get',{},actor) as {enabled:boolean}).enabled;
    return {binding,guidanceEnabled,preset:binding && guidanceEnabled ? await this.execute(state,'preset.read',{},actor,changes) as Row : null};
  }

  async dispatch(action:string,args:Row={},actor:Row={},beforeExecute?:(state:Workspace)=>void) {
    if(action==='settings.get')return readHistoryPolicy(this.root);
    if(action==='workbench.view' && actor.kind==='human')return this.workbenchView(args,actor);
    return isReadAction(action)
      ? this.dispatchQuery(action,args,actor,beforeExecute)
      : this.dispatchCommand(action,args,actor,beforeExecute);
  }

  async dispatchQuery(action:string,args:Row={},actor:Row={},guard?:(state:Workspace)=>void): Promise<any> {
    if(!isReadAction(action))fail('INVALID_INPUT','查询只接受读取操作');
    // Validate the common actor and argument contract before opening records.
    validateWorkspaceOperation(action,args,actor);
    if (action === 'context.readTrace') {
      const limit = args.limit ?? 20;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) fail('INVALID_INPUT', '轮次数量必须在 1 到 20 之间');
      const binding = args.novelId ? null : await this.readSessionBinding(actor.sessionId);
      const novelId = args.novelId || binding?.novelId;
      if (!novelId) return {rounds: [], activeSettings: 0};
      const [rounds, settings] = await Promise.all([
        readTraces(this.root).read(novelId, limit),
        this.dispatchQuery('graph.list', {novelId}, actor) as Promise<Row[]>,
      ]);
      const active = settings.filter(node => node.status === 'active' && !node.deleted)
        .map(({id, name}) => ({id, name}));
      return {activeSettings: active.length, rounds: rounds.map(round => {
        const read = new Set(round.items.filter(item => item.kind === 'setting').map(item => item.entityId));
        const unreadSettings = active.filter(node => !read.has(node.id));
        return {...round, settingsRead: active.length - unreadSettings.length, unreadSettings};
      })};
    }
    if(action==='activity.today'||action==='activity.stats'){
      const state=await this.readActivity(action,args);
      if(state){guard?.(state);return this.execute(state,action,args,actor);}
    }
    const query=async(changes?:FileChanges)=>{
      // A query has no receipt. Never short-circuit record loading on a caller's requestId.
      const {requestId:ignored,...selection}=args;
      const state=await this.storedVersion()===5
        ? await loadActionRecords(await this.openRecords(true,false),action,selection,actor)
        : await this.readStoredWorkspace();
      guard?.(state);
      return this.execute(state,action,args,actor,changes);
    };
    return action==='preset.read' && actor.kind==='agent' ? this.captureIfAbsent(query) : this.withPublishedView(query);
  }

  workbenchView(args:Row,actor:Row,signal?:AbortSignal) {
    return this.withPublishedView(async()=>{
      const query=(action:string,extra:Row={})=>{
        signal?.throwIfAborted();
        return this.dispatchQuery(action,{novelId:args.novelId,...extra},actor);
      };
      if(args.view==='library')return Promise.all([query('novel.list',{includeArchived:true}),query('binding.get'),query('guidance.get')]);
      if(args.view==='references')return Promise.all([query('chapter.list'),query('graph.list')]);
      if(args.view==='chapters')return Promise.all([query('chapter.list',{includeDeleted:true}),query('volume.list')]);
      if(args.view==='settings')return Promise.all([query('graph.list'),query('edge.list'),query('graph.groups')]);
      if(args.view==='planning'){
        const pageId=args.pageId||null;
        const [board,groups,index,decorations]=await Promise.all([
          readPlanningSnapshot(query,args.novelId,{pageId}),query('planning.groups',{pageId}),
          query('planning.pages'),readDecorations(query,args.novelId,pageId)
        ]);
        return [board,groups,index,decorations,args.pageId||''];
      }
      fail('INVALID_INPUT','未知工作台视图');
    });
  }

  async admitRun(run:RunIntent,target?:string,timeoutMs?:number){
    if(run.root!==this.root)fail('LIBRARY_CHANGED','准入期间作品库已切换');
    return this.withLock(async()=>{
      if(await exists(this.transaction.journal))await this.transaction.recover();
      const changes:FileChanges=new Map();
      const state=await this.promptState(run.sessionId,changes,true);
      if(target){
        const index=await this.readNarrowSessionState(run.sessionId,false,({library})=>library.novels[target]);
        if(!index.hit || !index.value || index.value.archived)fail('NOVEL_RECYCLED','目标作品已不存在或已回收');
      }
      if(state.binding?.novelId && !run.targetBooks.includes(state.binding.novelId))run.targetBooks.push(state.binding.novelId);
      if(changes.size)await this.transaction.commit(changes);
      await stageRun(run,target);
      if(target && !run.targetBooks.includes(target))run.targetBooks.push(target);
      return state;
    },undefined,timeoutMs);
  }

  async endRun(run:RunIntent){
    await this.withLock(async()=>{
      if(await exists(this.transaction.journal))await this.transaction.recover();
      await retireRun(run);
    });
  }

  dispatchCommand(action:string,args:Row,actor:Row,guard?:(state:Workspace)=>void,
    finish?:(result:any, state:Workspace)=>Promise<FileChanges>,run?:RunIntent) {
    const attachments:FileChanges=new Map();
    if (action === 'historyPolicy.set') {
      validateWorkspaceOperation(action, args, actor);
      return this.withLock(async () => {
        await this.transaction.recover();
        const policy = historyPolicy(args, await readHistoryPolicy(this.root));
        await publish(historyPolicyPath(this.root), JSON.stringify(policy));
        return policy;
      });
    }
    return runWorkspaceTransaction(this, workspaceCommand(this,action,args,actor,async state=>{
      await checkOccupancy(this.root,action,args,actor,state);
      guard?.(state);
    }),async(result,state)=>{
      for(const [path,text] of await finish?.(result,state)??[])attachments.set(path,text);
      if(run && action==='novel.create')await stageRun(run,(result as Row).id);
      if(run && action==='novel.focus'){
        await stageRun(run,args.novelId);
        if(state.guidance?.[sessionHash(actor.sessionId)]!==false){
          const records=await this.openRecords(true,false);
          records.state.bindings=state.bindings;
          const book=await loadActionRecords(records,'preset.read',{novelId:args.novelId},actor);
          await this.execute(book,'preset.read',{novelId:args.novelId},actor,attachments);
        }
      }
      return attachments;
    },run && action==='novel.create'?async result=>{
      await stageRun(run,(result as Row).id);
    }:undefined);
  }

  execute(state: Workspace, action: string, args: Row, actor: Row, captures?:FileChanges): any {
    const dependencies = {
      readPreset: (novel: Row, input: Row, reader: Row, chapterId?: string) =>
        readSessionPreset(novel, input, reader, chapterId, {
          loadSnapshot: (novelId: string, sessionId?: string) =>
            this.loadPresetForRead(state, novelId, sessionId),
          saveSnapshot: async(path,value) => {if(state.guidance?.[sessionHash(reader.sessionId||'')]===false)return;if(!captures)throw needsCapture;captures.set(path, JSON.stringify(value));},
        }),
      validateProject: (novel: Row) => this.validateProject(novel),
    };
    if (!isReadAction(action) && /^(chapter|volume|graph|planning)\./.test(action))
      return readHistoryPolicy(this.root).then(policy => executeOperation(state, action, args, actor, dependencies, policy));
    return executeOperation(state, action, args, actor, dependencies);
  }
}

export default Store;
