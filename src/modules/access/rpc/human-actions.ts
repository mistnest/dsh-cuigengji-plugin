import type {Context} from '@deepseek-ai/cordis';
import type {LibraryRoots} from '../../library/roots/service.ts';
import type {Row} from '../../workspace/operations/record-reader.ts';
import type {ProjectStore} from '../../library/records/project-store.ts';
import type {WorkData} from '../../library/archives/workspace-archive.ts';
import type {TransferService} from '../../library/archives/transfer-service.ts';
import type {UpgradeCoordinator} from '../../library/upgrade/upgrade.ts';
import type {UsageService} from '../../usage/reports/service.ts';
import type {ExternalAccess} from '../../collaboration/grants/service.ts';
import type {ComposerQuoteBridge} from '../../author-ui/desktop/composer-quote-bridge.ts';

export interface HumanServices {
  openStandalone?(sessionId:string,args:Row,signal:AbortSignal): Promise<void>;
  readonly dataRoot: string;
  dispatch(action: string, args: Row, actor: Row): Promise<unknown>;
  exportResponse?(root:string,action:string,args:Row,actor:Row,rpcId:string,signal:AbortSignal):Promise<ArrayBuffer>;
  workbenchView?(view:Row,actor:Row,signal:AbortSignal):Promise<unknown>;
  workData?: Pick<WorkData, 'status' | 'export' | 'preview' | 'import'>;
  transfer?: Pick<TransferService, 'catalog' | 'inspect' | 'preview' | 'import' | 'exportPreview' | 'export'>;
  maintenance?: Pick<UpgradeCoordinator, 'status' | 'ensureReady' | 'verify'>;
  updates?: {dispatch(action:string,args:Row):Promise<unknown>};
  desktopPet?: {sync(args: Row): Promise<unknown>};
  libraries?: Pick<LibraryRoots<{store: ProjectStore; maintenance: UpgradeCoordinator; workData: WorkData}>, 'current' | 'libraryEpoch' | 'use' | 'status' | 'inspect' | 'change'>;
  usage?: Pick<UsageService, 'dispatch'>;
  external?: Pick<ExternalAccess, 'status' | 'create' | 'update' | 'revoke' | 'records'>;
  composerQuotes?: ComposerQuoteBridge;
}

import {readHistoryPolicy} from '../../library/records/history-policy.ts';
import {readMemoryPolicy} from '../../library/records/memory-policy.ts';
import { readFileSync } from 'node:fs';
import { HUMAN_ACTIONS } from '../catalog/actions.ts';
import { convertLegacyExport } from '../../workspace/transfer/formats/legacy.ts';
import { errorInfo } from '../../../platform/errors.ts';

const manifest = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));
export const record = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
export const invalid = (message: string) => Object.assign(new Error(message), { code: 'INVALID_INPUT' });

export function failure(error: unknown) {
  return {
    ok: false as const,
    error: errorInfo(error),
  };
}

export function createHumanDispatcher(ctx: Context, services: HumanServices) {
  const {dispatch,workData,transfer,maintenance,desktopPet,libraries,usage,external}=services;
  const ensureReady = () => maintenance?.ensureReady();
  const dispatchRpc = async (payload: unknown, signal: AbortSignal, admitted=false, rpcId?:string): Promise<{ok: true; value: unknown} | ReturnType<typeof failure>> => {
    if(libraries&&!admitted&&!(record(payload)&&payload.action==='standalone.open')&&!String(record(payload)?payload.action:'').startsWith('composer.quote.')&&!String(record(payload)?payload.action:'').startsWith('updates.')&&!String(record(payload) ? payload.action : '').startsWith('library.')&&!String(record(payload) ? payload.action : '').startsWith('usage.'))return libraries.use(()=>dispatchRpc(payload,signal,true,rpcId)).catch(failure);
    try {
      signal.throwIfAborted();
      if (!record(payload) || !HUMAN_ACTIONS.includes(payload.action)) throw invalid('无效的催更姬操作');
      const { action, args:input = {}, sessionId } = payload as {action: string; args?: unknown; sessionId?: string};
      const args=record(input)?{...input}:input;
      if (!record(args)) throw invalid('args 必须是对象');
      if(action.startsWith('updates.')){
        if(!services.updates)throw invalid('当前宿主暂不支持软件更新');
        return {ok:true,value:await services.updates.dispatch(action,args)};
      }
      if(action.startsWith('composer.quote.')){
        if(!services.composerQuotes)throw invalid('当前宿主暂不支持跨窗口引用');
        if(typeof sessionId!=='string'||!sessionId.trim()||sessionId.length>512)throw Object.assign(new Error('请选择一个 DSH 会话'),{code:'SESSION_REQUIRED'});
        if(action==='composer.quote.push')return {ok:true,value:services.composerQuotes.push(sessionId,args)};
        if(action==='composer.quote.pull')return {ok:true,value:await services.composerQuotes.pull(sessionId,typeof args.waitMs==='number'?args.waitMs:15_000,signal)};
        throw invalid('无效的引用操作');
      }
      if(action.startsWith('usage.')){if(!usage)throw invalid('记账服务尚未就绪');delete args.__libraryRoot;delete args.__libraryEpoch;return {ok:true,value:await usage.dispatch(action,args)};}
      if((args.__libraryRoot&&args.__libraryRoot!==services.dataRoot)||(args.__libraryEpoch!==undefined&&args.__libraryEpoch!==libraries?.libraryEpoch))throw Object.assign(new Error('作品库已切换，旧页面的编辑已保留，请刷新后继续'),{code:'LIBRARY_CHANGED'});
      delete args.__libraryRoot;delete args.__libraryEpoch;
      if(action.startsWith('external.')){
        if(!external)throw invalid('外部连接服务尚未就绪');
        if(action==='external.create')await ensureReady();
        if (action === 'external.status') return {ok: true, value: await external.status()};
        const methods = {'external.create': 'create', 'external.update': 'update', 'external.revoke': 'revoke', 'external.records': 'records'} as const;
        const method = methods[action as keyof typeof methods];
        if (!method) throw invalid('无效的外部连接操作');
        return {ok: true, value: await external[method](args)};
      }
      if (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 512)) {
        throw invalid('sessionId 必须是有效的会话标识');
      }
      if (!action.startsWith('library.')&&!action.startsWith('transfer.') && !['activity.today','activity.stats','pet.desktop','novel.list', 'novel.create', 'novel.import', 'legacy.preview', 'settings.get', 'historyPolicy.set', 'memoryPolicy.set', 'maintenance.status', 'maintenance.verify', 'workspace.status', 'workspace.export', 'workspace.preview', 'workspace.import'].includes(action) && !sessionId) {
        throw Object.assign(new Error('请选择一个 DSH 会话'), { code: 'SESSION_REQUIRED' });
      }
      if(rpcId && services.exportResponse && ['workspace.export','novel.export','transfer.export'].includes(action)){
        await ensureReady();
        return {ok:true,value:await services.exportResponse(services.dataRoot,action,args,{kind:'human',sessionId},rpcId,signal)};
      }
      if (action === 'standalone.open') {
        if (!services.openStandalone || !sessionId) throw invalid('当前宿主暂不支持独立窗口');
        // Check admission on either side of the wait, never hold a reader while Edge starts.
        const epoch=libraries?.libraryEpoch;
        const check=async()=>{
          signal.throwIfAborted();
          if(libraries?.libraryEpoch!==epoch)throw new Error('作品库已切换，请重新打开独立窗口');
        };
        if(libraries)await libraries.use(check);
        await services.openStandalone(sessionId,{...args,libraryEpoch:epoch},signal);
        if(libraries)await libraries.use(check);
        else signal.throwIfAborted();
        return {ok:true,value:{opened:true}};
      }
      if (action === 'settings.get') {
        const [historyPolicy, memoryPolicy] = await Promise.all([readHistoryPolicy(services.dataRoot), readMemoryPolicy(services.dataRoot)]);
        return { ok: true, value: { standaloneAvailable:!!services.openStandalone,dataRoot:services.dataRoot,historyPolicy,memoryPolicy,libraryEpoch:libraries?.libraryEpoch, pluginVersion: manifest.version, supportedDsh: manifest.peerDependencies['@deepseek-ai/dsh-tools'] } };
      }
      if(action.startsWith('library.')){
        if(!libraries)throw invalid('作品库管理服务未初始化');
        if(action==='library.restoreIndex')return {ok:true,value:await libraries.use(()=>libraries.current.store.restoreIndexCopy(args.confirm===true))};
        if(action==='library.pick'){
          const picker = ctx.get?.('directoryPicker') as {capability(): {kind: string; pick(signal: AbortSignal): Promise<string | null>} | undefined} | undefined;
          const capability=picker?.capability();
          return {ok:true,value:{path:capability?.kind==='native'?await capability.pick(signal):null,manual:capability?.kind!=='native'}};
        }
        return {ok:true,value:action==='library.status'?await libraries.status():action==='library.inspect'?await libraries.inspect(args.path):await libraries.change(args)};
      }
      if (action === 'legacy.preview') return { ok: true, value: convertLegacyExport(args.input) };
      if (action === 'maintenance.status') {
        if (!maintenance) throw invalid('维护服务未初始化');
        return { ok: true, value: await maintenance.status() };
      }
      if (action === 'maintenance.verify') {
        if (!maintenance) throw invalid('维护服务未初始化');
        return { ok: true, value: await maintenance.verify(args) };
      }
      if (action.startsWith('transfer.')) {
        await ensureReady();
        if (!transfer) throw invalid('导入 / 导出服务未初始化');
        // The transfer service validates each wire payload at its public entry point.
        switch (action) {
          case 'transfer.catalog': return {ok: true, value: await transfer.catalog()};
          case 'transfer.inspect': return {ok: true, value: transfer.inspect(args as Parameters<TransferService['inspect']>[0])};
          case 'transfer.preview': return {ok: true, value: await transfer.preview(args as Parameters<TransferService['preview']>[0])};
          case 'transfer.import': return {ok: true, value: await transfer.import(args as Parameters<TransferService['import']>[0], {sessionId})};
          case 'transfer.exportPreview': return {ok: true, value: await transfer.exportPreview(args as Parameters<TransferService['exportPreview']>[0])};
          case 'transfer.export': return {ok: true, value: await transfer.export(args as Parameters<TransferService['export']>[0])};
          default: throw invalid('无效的导入导出操作');
        }
      }
      if (action.startsWith('workspace.')) {
        await ensureReady();
        if (!workData) throw invalid('工作数据服务未初始化');
        if (action === 'workspace.status') return {ok: true, value: await workData.status()};
        if (action === 'workspace.export') return {ok: true, value: await workData.export()};
        return {ok: true, value: action === 'workspace.preview' ? await workData.preview(args.backup) : await workData.import(args.backup)};
      }
      await ensureReady();
      if(action==='workbench.view'){
        if(!services.workbenchView)throw invalid('工作台读取服务尚未就绪');
        return {ok:true,value:await services.workbenchView(args,{kind:'human',sessionId},signal)};
      }
      if (action === 'pet.desktop') {
        return {ok: true, value: desktopPet ? await desktopPet.sync({...args, sessionId: sessionId || ''}) : {supported: false, available: false}};
      }

      return { ok: true, value: await dispatch(action, args, {kind:'human',sessionId,workbench:true}) };
    } catch (error) {
      return failure(error);
    }
  };

  return dispatchRpc;
}
