import {clearLegacyRuns} from '../transactions/run-occupancy.ts';
import {physicalRoot} from '../../../platform/files/root-identity.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {errorInfo} from '../../../platform/errors.ts';
import {ordinaryBindings} from '../../workspace/novels/session/state.ts';
import type {ProjectStore} from '../records/project-store.ts';
import {STORAGE_VERSION} from '../records/project-layout.ts';
import {workspaceDigest, workspaceSummary} from '../records/workspace-summary.ts';
import {errorCode} from '../transactions/file-transaction.ts';
import {durableJson, optionalJson, exists} from './backup.ts';
import {newAttempt, selectOpenPath, type UpgradeReport} from './checkpoint.ts';
import {runMigration, type MigrationStore} from './migrate-workspace.ts';

export {workspaceDigest, workspaceSummary} from '../records/workspace-summary.ts';
export type {UpgradeReport} from './checkpoint.ts';

type UpgradeStore = MigrationStore & Pick<ProjectStore, 'root' | 'acquire' | 'readIndex' | 'readCatalogSummary' | 'locationKey' | 'rememberLocation' | 'adoptLocation' | 'checkLocation' | 'lockTimeoutMs'>;
export interface VerifyOptions {expectedVersion?: string; expectedDataRoot?: string; expectedNovelIds?: string[]}
const packageVersion: string = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')).version;
const stamp = () => new Date().toISOString();
const failure = (code: string, message: string): never => {throw Object.assign(new Error(message), {code});};

const registryKey=Symbol.for('cuigengji.readiness.flights');
type Flight={promise:Promise<UpgradeReport>;wake:AbortController};
type Retry={until:number;failures:number};
const realm=globalThis as typeof globalThis & {[registryKey]?:{running:Map<string,Flight>;retry:Map<string,Retry>}};
const {running:flights,retry}=realm[registryKey]??={running:new Map<string,Flight>(),retry:new Map<string,Retry>()};
const cooldown=(count:number)=>(0.5+Math.random()*0.5)*Math.min(2000,40*2**Math.min(count,6));
async function pause(until:number,signal:AbortSignal){
  const ms=until-performance.now();
  if(ms>0)try{await delay(ms,undefined,{signal});}catch(error){if(!signal.aborted)throw error;}
}
/** Runs the Store's existing migrations once, before host data operations.
 * Only this coordinator adds upgrade backups/reports. Writing prompts stay
 * stable and neither novel bodies nor reports are injected into context. */
export class UpgradeCoordinator {
  readonly store: UpgradeStore; readonly root: string; readonly pluginVersion: string;
  private report: UpgradeReport | null = null;
  private starting?: Promise<UpgradeReport>;
  private retryAt=0;
  private failures=0;
  private verified=false;
  private wake?:AbortController;
  constructor(store: UpgradeStore, options: {pluginVersion?: string} = {}) {
    this.store = store; this.root = resolve(store.root); this.pluginVersion = options.pluginVersion || packageVersion;
  }
  private get reportFile() {return join(this.root,'runtime/upgrade.json');}
  private attemptingDomain?:string;
  private async persist(report: UpgradeReport) {
    if((await physicalRoot(this.root,false)).key!==this.attemptingDomain)failure('LIBRARY_CHANGED','升级期间原作品库已离线');
    await this.store.checkLocation();
    this.report=structuredClone(report);
    await durableJson(this.reportFile,report);
  }
  /** Reopen a previously verified installation. Replay pending writes before reading the catalog. */
  private async reopen(saved: UpgradeReport, attempt: UpgradeReport) {
    if (saved.completedAt) attempt.lastSuccessfulAt = saved.completedAt;
    attempt.stage = 'recover';
    await this.store.transaction.recover();
    attempt.stage = 'open';
    if (await this.store.storedVersion() !== STORAGE_VERSION || !await exists(join(this.root, 'activity/index.json'))) return;
    const index = await this.store.readIndex();
    if (!isDeepStrictEqual(index.bindings, ordinaryBindings(index.bindings))) return;
    const previous = saved.summary;
    const sameBooks = previous && previous.books.length === Object.keys(index.novels).length &&
      previous.books.every(book => Object.hasOwn(index.novels, book.id));
    const summary = sameBooks ? previous : await this.store.readCatalogSummary();
    const ready = {...saved, summary, lastHealthySummary: summary};
    await this.store.seedIndexCopy();
    if (!sameBooks) await this.persist(ready);
    return ready;
  }

  private async run(): Promise<UpgradeReport> {
    const attempt = newAttempt(this.root, this.pluginVersion);
    let release: Awaited<ReturnType<ProjectStore['acquire']>> | undefined;
    let checkpointStarted = false;
    try {
      release = await this.store.acquire(undefined,Math.min(this.store.lockTimeoutMs,200));
      return await release.run(async()=>{
      await clearLegacyRuns(this.root,this.attemptingDomain!);
      const path = await selectOpenPath(this.store, attempt, this.reportFile);
      if (path.kind === 'reopen') {
        const ready = await this.reopen(path.saved, attempt);
        if (ready) {
          ready.storeUUID=await this.store.rememberLocation();
          this.report = ready;
          return structuredClone(ready);
        }
      }
      checkpointStarted = true;
      const completed = await runMigration(this.store, attempt, progress => this.persist(progress));
      completed.storeUUID=await this.store.rememberLocation();
      return structuredClone(completed);
      });
    } catch (error) {
      const failed: UpgradeReport = {...attempt, status: 'failed', failedStage: attempt.stage, stage: 'failed', completedAt: stamp(),
        error: {...errorInfo(error), code: errorCode(error) || 'UPGRADE_FAILED'}};
      this.report = failed;
      // An ordinary open failure must leave the last completed checkpoint available for a retry.
      if (checkpointStarted) {
        try {await this.persist(failed);} catch { /* Keep the live diagnosis if the report cannot be written. */ }
      }
      return structuredClone(failed);
    } finally {
      if (release) await release();
    }
  }
  private async attempt(force:boolean):Promise<UpgradeReport>{
    try{
      if(this.verified && this.report?.status==='ready'){
        await this.store.checkLocation();
        if(await exists(join(this.root,'library.json')))return this.report;
      }
      const key=await this.store.locationKey();
      for(let other=flights.get(key);other;other=flights.get(key)){
        this.wake=other.wake;
        if(force)other.wake.abort();
        const result=await other.promise;
        if(result.pluginVersion===this.pluginVersion){
          if(result.status==='ready')await this.store.adoptLocation(key,result.storeUUID!);
          return {...result,dataRoot:this.root};
        }
      }
      this.attemptingDomain=key;
      const wake=new AbortController();this.wake=wake;
      const previous=retry.get(key);
      const promise=(async()=>{
        if(!force && previous)await pause(previous.until,wake.signal);
        const result=await this.run();
        if(result.error?.code==='STORE_BUSY'){
          const failures=(previous?.failures??0)+1;
          if(retry.size>=128)retry.delete(retry.keys().next().value!);
          retry.set(key,{until:performance.now()+cooldown(failures-1),failures});
        }else retry.delete(key);
        return result;
      })();
      flights.set(key,{promise,wake});
      try{return await promise;}finally{if(flights.get(key)?.promise===promise)flights.delete(key);}
    }catch(error){
      const attempt=newAttempt(this.root,this.pluginVersion);
      return {...attempt,status:'failed',stage:'failed',failedStage:'prepare',completedAt:stamp(),error:errorInfo(error)};
    }
  }
  start(force=false):Promise<UpgradeReport>{
    if(force)this.wake?.abort();
    if(this.starting)return this.starting;
    const task=(async()=>{
      const wait=this.retryAt-performance.now();
      if(!force && wait>0){
        const wake=new AbortController();this.wake=wake;
        try{await delay(wait,undefined,{signal:wake.signal});}catch(error){if(!wake.signal.aborted)throw error;}
        finally{this.wake=undefined;}
      }
      const result=await this.attempt(force);this.report=result;this.verified=result.status==='ready';
      if(result.status==='failed' && result.error?.code!=='STORE_BUSY'){
        this.retryAt=performance.now()+cooldown(this.failures++);
      }else{this.retryAt=0;this.failures=0;}
      return result;
    })().finally(()=>{if(this.starting===task){this.starting=undefined;this.wake=undefined;}});
    this.starting=task;return task;
  }
  invalidate(error:unknown){
    const info=errorInfo(error);
    if(!['CORRUPT_STORE','DATA_ROOT_MISSING','UPGRADE_SOURCE_MISSING','LIBRARY_CHANGED'].includes(info.code))return;
    this.verified=false;
    this.report={...newAttempt(this.root,this.pluginVersion),status:'failed',stage:'failed',failedStage:'open',error:info};
  }
  async readyForChat(){
    if(this.verified && this.report?.status==='ready'){
      try{await this.store.checkLocation();if(await exists(join(this.root,'library.json')))return true;}catch{/* Background readiness records the diagnosis. */}
    }
    void this.start().catch(()=>{});
    return false;
  }
  async ensureReady() {
    const report = await this.start();
    if (report.status !== 'ready') {
      const cause = report.error;
      const message = cause?.message || '请查询维护工具';
      const hint = report.failedStage === 'recover' ? '恢复上次保存时遇到问题。' : '';
      throw Object.assign(new Error(hint + message),{code:'UPGRADE_REQUIRED',details:{...cause?.details,reason:cause?.code,stage:report.failedStage,dataRoot:this.root}});
    }
    return report;
  }
  async status() {
    if (this.report) {
      const current=structuredClone(this.report);
      if (current.status==='failed' && !current.lastSuccessfulAt) {
        const saved=await optionalJson(this.reportFile).catch(()=>undefined);
        if (saved?.status==='ready' && saved.dataRoot===this.root) current.lastSuccessfulAt=saved.completedAt;
      }
      return current;
    }
    return {format:'cuigengji-upgrade',version:1,status:'pending',dataRoot:this.root,pluginVersion:this.pluginVersion};
  }
  async verify(options: VerifyOptions = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
      options.expectedVersion !== undefined && typeof options.expectedVersion !== 'string' ||
      options.expectedDataRoot !== undefined && (typeof options.expectedDataRoot !== 'string' || !options.expectedDataRoot.trim()) ||
      options.expectedNovelIds !== undefined && (!Array.isArray(options.expectedNovelIds) || options.expectedNovelIds.some(id => typeof id !== 'string'))) return failure('INVALID_INPUT','校验参数无效');
    const report = await this.start(true);
    const checks: {name: string; ok: boolean; expected?: unknown; actual?: unknown}[] = [];
    if (options.expectedVersion !== undefined) checks.push({name:'pluginVersion',ok:options.expectedVersion === this.pluginVersion,expected:options.expectedVersion,actual:this.pluginVersion});
    if (options.expectedDataRoot !== undefined) checks.push({name:'dataRoot',ok:resolve(options.expectedDataRoot) === this.root,expected:resolve(options.expectedDataRoot),actual:this.root});
    if (report.status !== 'ready') return {report,verified:false,checks};
    const release = await this.store.acquire();
    try {return await release.run(async()=>{
      await this.store.transaction.recover();
      if (await this.store.storedVersion() !== STORAGE_VERSION) return failure('UPGRADE_REQUIRED','当前存储格式已变化，请重新加载插件');
      const state = await this.store.readStoredWorkspace(), summary = workspaceSummary(state);
      if (options.expectedNovelIds) checks.push({name:'novelIds',ok:options.expectedNovelIds.every(id => Object.hasOwn(state.novels,id)),expected:options.expectedNovelIds,actual:Object.keys(state.novels)});
      checks.push({name:'fullWorkspace',ok:true});
      return {report,verified:checks.every(check => check.ok),checkedAt:stamp(),checks,summary,currentStateDigest:workspaceDigest(state)};
    });} catch (error) {
      this.invalidate(error);
      return {report,verified:false,checkedAt:stamp(),checks:[...checks,{name:'fullWorkspace',ok:false}],error:{code:errorCode(error) || 'VERIFY_FAILED',message:error instanceof Error ? error.message : String(error)}};
    } finally {await release();}
  }
}
