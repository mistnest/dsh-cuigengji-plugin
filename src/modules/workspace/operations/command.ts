import type { Row, Workspace } from './record-reader.ts';
import { fail, hash, source } from './records.ts';
import {batchSignature} from './commit-batch.ts';
import {parseBatch} from './batch-input.ts';
import { executeTrackedOperation } from '../activity/activity.ts';
import { novelLifecycleActions } from '../novels/lifecycle.ts';

/** The actions observed by the DSH session adapter. Other action results pass through the protocol. */
export interface WorkspaceDispatcher {
  dispatch(action: 'binding.get', args?: Row, actor?: Row): Promise<Row | null>;
  dispatch(action: 'guidance.get', args?: Row, actor?: Row): Promise<{ enabled: boolean }>;
  dispatch(action: 'preset.read', args?: Row, actor?: Row): Promise<{ enabled: boolean; content: string }>;
  dispatch(action: string, args?: Row, actor?: Row, guard?: (state: Workspace) => void): Promise<unknown>;
}

interface CommandHost<Result> {
  loadForAction(action: string, args: Row, actor: Row): Promise<Workspace>;
  hydrateNovel(state: Workspace, id: string): Promise<unknown>;
  collectLegacyPlanBackup(id: string, novel: Row): Promise<Map<string, string | null>>;
  execute(state: Workspace, action: string, args: Row, actor: Row): Result | Promise<Result>;
}

export function validateWorkspaceOperation(action:string,args:Row,actor:Row) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('INVALID_INPUT', '参数必须是对象');
  if (action === 'chapter.replace' && actor.kind !== 'human')
    fail('HUMAN_REQUIRED', '批量替换由作者在查找面板确认');
  if ((action.endsWith('.version.pin') || action === 'historyPolicy.set' || action === 'memoryPolicy.set') && actor.kind !== 'human')
    fail('HUMAN_REQUIRED', '此操作由作者执行');
  if (action.startsWith('cleanup.') && actor.kind !== 'human')
    fail('HUMAN_REQUIRED', '永久清理由作者在面板确认');
  if (novelLifecycleActions.includes(action) && actor.kind !== 'human')
    fail('HUMAN_REQUIRED', '整部作品的回收、恢复与永久删除需要作者操作');
  if (action.startsWith('collaboration.') || action === 'binding.inherit')
    fail('FEATURE_RETIRED', '实验性多agent协作已撤出；请使用 DSH 原生子 Agent 和普通作品工具');
}

/** The work, author restrictions and accounting for one locked transaction. */
export function workspaceCommand<Result>(
  host: CommandHost<Result>,
  action: string,
  args: Row,
  actor: Row,
  beforeExecute?: (state: Workspace) => void,
) {
  validateWorkspaceOperation(action,args,actor);
  const batch=action==='context.commitBatch'?parseBatch(args):undefined;
  let targetId:string|undefined;
  return {
    load: () => host.loadForAction(action, args, actor),
    guard: async(state:Workspace)=>{
      await beforeExecute?.(state);
      if(batch){
        const binding=state.bindings[hash(actor.sessionId||'')];
        targetId=args.novelId||binding?.activeNovelId||binding?.novelId;
        if(!targetId||!Object.hasOwn(state.novels,targetId))fail('NOVEL_REQUIRED','请指定有效作品');
        if(state.novels[targetId].archived)fail('NOVEL_RECYCLED','作品已在回收站');
      }
    },
    requestId: args.requestId,
    signature: () => batch?batchSignature({action,args:{...args,novelId:targetId},actor:source(actor)}):hash(JSON.stringify({ action, args, actor: source(actor) })),
    prepare: async (state: Workspace) => {
      const binding = state.bindings[hash(actor.sessionId || '')];
      const novelId: string | undefined = args.novelId || binding?.activeNovelId || binding?.novelId;
      const novel = novelId && state.novels[novelId];
      let attachments: Map<string, string | null> | undefined;
      if (
        novelId &&
        novel &&
        (action.startsWith('planning.') || batch?.some(i=>i.action==='planning.apply') || action === 'novel.export') &&
        novel.plan &&
        !novel.planning
      ) {
        await host.hydrateNovel(state, novelId);
        attachments = await host.collectLegacyPlanBackup(novelId, novel);
      }
      return {novelId, attachments};
    },
    apply: async (state: Workspace, {novelId, attachments}: {novelId?:string; attachments?: Map<string, string | null>}) => {
      const result = await executeTrackedOperation(state, novelId, action, args, actor,
        () => host.execute(state, action, args, actor));
      return {
        result, attachments,
        novelId: ['novel.create', 'novel.import'].includes(action) ? (result as { id: string }).id : novelId,
      };
    },
  };
}
