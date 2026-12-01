import {AsyncLocalStorage} from 'node:async_hooks';
import {assertWritableHead} from '../../../platform/files/storage-head.ts';
import {checkOccupancy} from '../transactions/run-occupancy.ts';
import type {ProjectStore} from '../records/project-store.ts';
import {mkdir,readdir,lstat,realpath,cp} from 'node:fs/promises';
import {resolve,relative,isAbsolute,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {workspaceDigest} from '../records/workspace-summary.ts';
import {createUpgradeBackup,backupParent,verifyUpgradeBackup} from '../upgrade/backup.ts';
import {errorInfo} from '../../../platform/errors.ts';

type Row=Record<string,any>;
const fail=(code:string,message:string):never=>{throw Object.assign(new Error(message),{code});};
import {within} from '../../../platform/files/paths.ts';
export interface LibraryOptions {recent?: string[]; persist?: (root: string, recent: string[]) => Promise<void>}
interface RootServices {
  store: Pick<ProjectStore, 'root' | 'acquire' | 'readStoredWorkspace' | 'checkLocation' | 'transaction' | 'load'>;
  workData: {status(): Promise<Row>};
  maintenance: {ensureReady(): Promise<unknown>;invalidate?(error:unknown):void};
}

export interface LibraryAccess<T> {
  readonly current: T;
  use<Result>(work: () => Promise<Result>): Promise<Result>;
}

/** The only owner of the active library. One gate covers complete UI/tool
 * operations, so a library can never change halfway through a request. */
export class LibraryRoots<Runtime extends RootServices> implements LibraryAccess<Runtime> {
  current:Runtime;
  private readers=0;
  private changing=false;
  private generation=0;
  private readonly incarnation=randomUUID();
  get libraryEpoch(){return this.incarnation+'/'+this.generation;}
  private readonly admitted=new AsyncLocalStorage<{active:boolean}>();
  private idle?:()=>void;
  private switching?:Promise<void>;
  afterSwitch(){return this.switching;}
  private drain:()=>Promise<void>=async()=>{};
  private recent:string[];
  private busy:()=>boolean=()=>false;
  private changed:()=>Promise<void>=async()=>{};
  private options: LibraryOptions;
  private open: (root: string, options: {allowCreate?: boolean}) => Runtime;
  constructor(root: string, open: (root: string, options: {allowCreate?: boolean}) => Runtime, options: LibraryOptions = {}) {
    this.options=options;
    this.open=open;
    const resolved=resolve(root),recent=[...new Set((options.recent||[]).map(path=>resolve(path)))];
    this.current=this.open(resolved,{allowCreate:!recent.some(path=>relative(path,resolved)==='')});this.recent=[...new Set([resolved,...recent])].slice(0,8);
  }
  configure({busy,changed,drain}:{busy:()=>boolean;changed:()=>Promise<void>;drain?:()=>Promise<void>}){this.busy=busy;this.changed=changed;if(drain)this.drain=drain;}
  async use<T>(fn:()=>Promise<T>):Promise<T>{
    if(this.admitted.getStore()?.active)return fn();
    if(this.changing)fail('LIBRARY_CHANGING','作品库正在切换，请稍后重试');
    this.readers++;
    const lease={active:true};
    try{return await this.admitted.run(lease,fn);}catch(error){
      this.current.maintenance.invalidate?.(error);
      if(error instanceof Error && ['CORRUPT_STORE','DATA_ROOT_MISSING','UPGRADE_SOURCE_MISSING'].includes(errorInfo(error).code))Object.assign(error,{details:{dataRoot:this.current.store.root,stage:'operation',...errorInfo(error).details}});
      throw error;
    }finally{lease.active=false;if(--this.readers===0)this.idle?.();}
  }
  proxy<K extends keyof Runtime>(key:K):Runtime[K] {
    return new Proxy({},{get:(_target,name)=>{const service:any=this.current[key],value=service[name];return typeof value==='function'?value.bind(service):value;}}) as Runtime[K];
  }
  async status(){
    const current=this.current;
    let status;
    try{await current.store.checkLocation();status=await current.workData.status();}
    catch(error){
      const info=errorInfo(error);
      const hasIndexCopy=info.code==='UPGRADE_SOURCE_MISSING' && await lstat(join(current.store.root,'runtime/library-index-copy.json')).then(s=>s.isFile(),()=>false);
      status={dataRoot:current.store.root,novels:null,books:[],error:info,hasIndexCopy};
    }
    return {...status,recent:this.recent,changing:this.changing,generation:this.generation,libraryEpoch:this.libraryEpoch,canChange:Boolean(this.options.persist)};
  }
  async inspect(input:unknown){
    if(typeof input!=='string'||!input.trim()||!isAbsolute(input))return fail('INVALID_INPUT','请选择绝对路径的文件夹');
    const path=resolve(input);
    let names:string[];
    try {const stat=await lstat(path);if(!stat.isDirectory()||stat.isSymbolicLink())return fail('INVALID_PATH','请选择实际文件夹，不能使用文件或链接目录');names=await readdir(path);}
    catch(error:any){if(error.code==='ENOENT')return {path,kind:'empty',exists:false};throw error;}
    if(!names.length)return {path,kind:'empty',exists:true};
    if(!names.includes('library.json')&&!names.includes('store.json')&&!names.includes('store.pending.json'))return fail('INVALID_LIBRARY','这个文件夹不是作品库，也不是空文件夹');
    const {store}=this.open(path, {allowCreate:false}),release=await store.acquire();
    try{
      // Preview is read-only: a partially published transaction is recovered
      // only after the author chooses to open this library.
      if((await readdir(path)).includes('transaction.pending.json'))return {path,kind:'existing',exists:true,recoveryPending:true};
      const state=await store.readStoredWorkspace();
      return {path,kind:'existing',exists:true,books:Object.values(state.novels).map((row:any)=>({id:row.id,title:row.title,archived:Boolean(row.archived)}))};
    }finally{await release();}
  }
  async change(args:Row){
    if(!['switch','create','migrate'].includes(args.mode)||args.confirm!==true)return fail('INVALID_INPUT','请先检查目标目录并确认操作');
    if(!this.options.persist)return fail('CONFIG_UNAVAILABLE','当前 DSH 未提供插件配置保存能力，请更新 DSH 后重试');
    if(this.changing||this.busy()||this.admitted.getStore()?.active)return fail('LIBRARY_BUSY','请先保存编辑，等待正在进行的写作或数据操作结束后再切换作品库');
    this.changing=true;
    let done!:()=>void;this.switching=new Promise(resolve=>{done=resolve;});
    try{
      if(this.readers)await new Promise<void>(resolve=>{this.idle=resolve;});
      await this.drain();
      const old=this.current;
      // Switching away does not read or alter the damaged source. Only a
      // migration needs it to be healthy enough to copy and verify.
      if(args.mode==='migrate')await old.maintenance.ensureReady();
      const source=await realpath(old.store.root).catch(error=>{if(error.code==='ENOENT')return resolve(old.store.root);throw error;}),target=await this.inspect(args.path);
      if(args.mode==='switch'&&target.kind!=='existing')return fail('INVALID_LIBRARY','切换作品库需要选择已有作品库');
      if(args.mode!=='switch'&&target.kind!=='empty')return fail('DIRECTORY_NOT_EMPTY','新建或迁移需要空文件夹，已有内容会保留');
      if(within(source,target.path)||within(target.path,source))return fail('INVALID_PATH','新旧作品库不能是相同目录或互相嵌套的目录');
      const sourceExists=()=>lstat(source).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
      if(await sourceExists()){
        const lock=await old.store.acquire();
        try{await lock.run(()=>checkOccupancy(source,'library.change'));}finally{await lock();}
      }
      if(args.mode!=='switch')await mkdir(target.path,{recursive:true});
      const destination=await realpath(target.path);
      if(within(source,destination)||within(destination,source))return fail('INVALID_PATH','新旧作品库不能是相同目录或互相嵌套的目录');
      let expected:string|undefined,activity:string|undefined,sourceCommit:string|undefined;
      if(args.mode==='migrate'){
        const release=await old.store.acquire();
        try{await release.run(async()=>{
          await old.store.transaction.recover();
          await checkOccupancy(source,'library.change');
          const state=await old.store.load();expected=workspaceDigest(state);activity=JSON.stringify(state.activity);sourceCommit=(await assertWritableHead(source))?.txId;
          const backup=join(backupParent(source),`${Date.now()}-${randomUUID()}`);
          const manifest=await createUpgradeBackup(source,backup);await verifyUpgradeBackup(source,backup);
          if(manifest.entries.some(entry=>entry.kind==='link'))return fail('LINKED_LIBRARY','作品库中含链接文件，请先将其整理为实际文件后迁移');
          // Copy the verified, quiescent snapshot; never move/delete the old library.
          if((await readdir(destination)).length)return fail('DIRECTORY_NOT_EMPTY','目标文件夹已有内容，迁移已停止；原作品库和备份保留');
          for(const name of await readdir(join(backup,'data')))await cp(join(backup,'data',name),join(destination,name),{recursive:true,errorOnExist:true,force:false});
        });}finally{await release();}
      }
      const next=this.open(destination,{allowCreate:args.mode==='create'});
      await next.maintenance.ensureReady();
      if(expected){const release=await next.store.acquire();try{await release.run(async()=>{const state=await next.store.load();if(workspaceDigest(state)!==expected||JSON.stringify(state.activity)!==activity)return fail('MIGRATION_MISMATCH','迁移校验未通过，继续使用原作品库；新目录和备份均已保留');});}finally{await release();}}
      const recent=[...new Set([destination,...this.recent])].slice(0,8);
      const switchRoot=async()=>{
        if(this.busy())fail('LIBRARY_BUSY','会话正在运行，请先停止后切换作品库');
        await this.options.persist!(destination,recent);
        this.current=next;this.recent=recent;this.generation++;
      };
      if(await sourceExists()){
        const lock=await old.store.acquire();
        try{await lock.run(async()=>{
          await checkOccupancy(source,'library.change');
          if(expected && sourceCommit!==(await assertWritableHead(source))?.txId)fail('LIBRARY_CHANGED','复制期间原作品库已更新，请重新迁移');
          await switchRoot();
        });}finally{await lock();}
      }else await switchRoot();
      let warning:string|undefined;
      try{await this.changed();}catch{warning='作品库已切换，部分连接需要刷新后重新连接。';}
      return {...await this.status(),changing:false,...(warning?{warning}:{})};
    }finally{this.changing=false;this.idle=undefined;this.switching=undefined;done();}
  }
}
