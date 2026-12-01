import {channel} from 'node:diagnostics_channel';
import {randomUUID} from 'node:crypto';
import {writeFile,rename,unlink,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {hostCredential} from '../../../platform/files/root-lock.ts';
import {physicalRoot} from '../../../platform/files/root-identity.ts';
import {optionalText,damaged,assertWritableHead,sharingRetry,projectWriter} from '../../../platform/files/storage-head.ts';
import {parseJsonFile} from '../../../platform/files/json-file.ts';
import {digest} from './file-transaction.ts';
import type {Row,Workspace} from '../../workspace/operations/record-reader.ts';
import {recyclesNovel} from '../../workspace/novels/lifecycle.ts';

const legacyPath='runtime/active-runs.json';
const control=(id:string)=>'runtime/active-runs-'+id+'.json';
interface Occupancy {clientEpoch:string;runEpoch:string;libraryEpoch:string;domain:string;sessionId:string;targetBooks:string[]}
export interface RunIntent extends Occupancy {root:string;active:boolean;pendingBooks:Set<string>;credential:()=>Promise<void>}
const key=Symbol.for('cuigengji.active-runs.v1');
const realm=globalThis as typeof globalThis & {[key]?:Set<RunIntent>};
const intents=realm[key]??=new Set<RunIntent>();
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
async function rows(root:string,path:string,owner?:string):Promise<Occupancy[]>{
  const text=await optionalText(join(root,path));
  if(text===null)return [];
  const value=parseJsonFile(text,path);
  if(!Array.isArray(value)||value.some(r=>!r||(owner!==undefined&&r.clientEpoch!==owner)||!uuid.test(r.clientEpoch)||!uuid.test(r.runEpoch)||typeof r.sessionId!=='string'||!uuid.test(r.libraryEpoch)||!/^[a-f0-9]{64}$/.test(r.domain)||!Array.isArray(r.targetBooks)||r.targetBooks.some((v:unknown)=>typeof v!=='string')))throw damaged('运行占用记录损坏');
  return value;
}

export class HostRuns {
  readonly clientEpoch=randomUUID();
  private owner?:Promise<()=>Promise<void>>;
  private root?:string;
  start(root:string,sessionId:string):RunIntent {
    const credential=async()=>{
      if(this.root && this.root!==root)throw Error('Host credential belongs to another library');
      this.root=root;
      this.owner??=hostCredential(root,this.clientEpoch).then(release=>{
        if(!release)throw Error('Host credential collision');
        return release;
      }).catch(error=>{this.owner=undefined;throw error;});
      await this.owner;
    };
    const run:RunIntent={clientEpoch:this.clientEpoch,runEpoch:randomUUID(),libraryEpoch:'',domain:'',pendingBooks:new Set(),root,sessionId,targetBooks:[],active:true,credential};
    intents.add(run);
    return run;
  }
  end(run:RunIntent){run.active=false;intents.delete(run);}
  async close(){const owner=this.owner;this.owner=undefined;this.root=undefined;if(owner)await (await owner)();}
}

// Every reader and writer holds the physical root lock. A crashed process can
// leave a staging file, which the next writer can safely discard under that lock.
const timing=channel('cuigengji.occupancy.publish');
async function replaceRuns(root:string,path:string,list:Occupancy[]){
  const started=timing.hasSubscribers?performance.now():undefined;
  const file=join(root,path),stage=file+'.next';
  const remove=(name:string)=>unlink(name).catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(!list.length)await sharingRetry(()=>remove(file));
  else{
    const write=()=>writeFile(stage,JSON.stringify(list),{flag:'wx',mode:0o600});
    try{await write();}catch(error:any){if(error.code!=='EEXIST')throw error;await remove(stage);await write();}
    try{await sharingRetry(()=>rename(stage,file));}catch(error){await remove(stage);throw error;}
  }
  if(started!==undefined)timing.publish({milliseconds:performance.now()-started});
}
export async function stageRun(run:RunIntent,target?:string){
  if(!run.active)throw Object.assign(Error('会话运行已结束'),{code:'RUN_ENDED'});
  await run.credential();
  const [identity,head]=await Promise.all([physicalRoot(run.root,false),assertWritableHead(run.root)]);
  if(run.libraryEpoch && (run.domain!==identity.key || run.libraryEpoch!==head?.rootEpoch))
    throw Object.assign(Error('本轮会话的作品库已更换'),{code:'LIBRARY_CHANGED'});
  if(!head || head.minWriter<projectWriter || head.domain!==identity.key || head.state!=='clean')throw Object.assign(Error('请先完成作品库就绪检查'),{code:'UPGRADE_REQUIRED'});
  run.domain=identity.key;
  run.libraryEpoch=head.rootEpoch;
  const path=control(run.clientEpoch),list=await rows(run.root,path,run.clientEpoch),entry=list.find(r=>r.runEpoch===run.runEpoch);
  const books=[...new Set([...(entry?.targetBooks??[]),...run.targetBooks,...(target?[target]:[])])];
  if(!run.active)throw Object.assign(Error('会话运行已结束'),{code:'RUN_ENDED'});
  if(entry && books.length===entry.targetBooks.length)return;
  const record={clientEpoch:run.clientEpoch,runEpoch:run.runEpoch,libraryEpoch:run.libraryEpoch,domain:run.domain,sessionId:run.sessionId,targetBooks:books};
  await replaceRuns(run.root,path,[...list.filter(r=>r.runEpoch!==run.runEpoch),record]);
}

export async function retireRun({root,clientEpoch,runEpoch:id}:RunIntent){
  const path=control(clientEpoch),list=await rows(root,path,clientEpoch);
  const rest=list.filter(r=>r.runEpoch!==id);
  if(rest.length!==list.length)await replaceRuns(root,path,rest);
}

export async function checkOccupancy(root:string,action:string,args:Row={},actor:Row={},state?:Workspace):Promise<void>{
  const all=action==='library.change'||action==='workspace.import';
  const trash=action==='cleanup.apply'&&args.scope==='novel-trash';
  if(!all && !trash && action!=='binding.set' && !recyclesNovel(action,args))return;
  const book=args.novelId||state?.bindings[digest(actor.sessionId||'')]?.novelId;
  const targets=trash?Object.values(state!.novels).filter(n=>n.archived && (!Array.isArray(args.ids)||args.ids.includes(n.id))).map(n=>n.id):[book];
  const conflicts=(r:Occupancy)=>all || (action==='binding.set'?r.sessionId===(actor.sessionId||args.sessionId):
    targets.some(t=>t && (r.targetBooks.includes(t)||state?.bindings[digest(r.sessionId)]?.novelId===t)));
  const busy=()=>{throw Object.assign(Error(action==='binding.set'?'会话正在运行，请停止后切换小说或章节':'这部作品仍有 AI 写作任务在运行，请先停止相关会话'),{code:all?'LIBRARY_BUSY':'NOVEL_BUSY'});};
  const [{key:domain},head]=await Promise.all([physicalRoot(root,false),assertWritableHead(root)]);
  // Without a head there is no evidence that a live record is from an older epoch.
  const admittedHere=(r:Occupancy)=>r.domain===domain && (!head || r.libraryEpoch===head.rootEpoch);
  await clearLegacyRuns(root,domain);
  const directory=join(root,'runtime');
  for(const file of await readdir(directory,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;})){
    const match=/^active-runs-([a-f0-9-]{36})\.json(\.next)?$/.exec(file.name);
    if(!match || !uuid.test(match[1]))continue;
    if(!file.isFile())throw damaged('运行占用路径不是普通文件');
    const path='runtime/'+file.name;
    // The root writer excludes in-flight renames. Stages have never been published.
    if(match[2]){await unlink(join(root,path));continue;}
    const proof=await hostCredential(root,match[1]);
    if(proof){
      try{await unlink(join(root,path));}finally{await proof();}
      continue;
    }
    for(const r of await rows(root,path,match[1]))if(admittedHere(r) && conflicts(r))busy();
  }
  for(const r of intents){
    if(!r.active || !(conflicts(r)||targets.some(t=>r.pendingBooks.has(t))))continue;
    if(r.libraryEpoch){
      if(admittedHere(r))busy();
      continue;
    }
    // Pending admission still protects aliases before the first record is written.
    const same=r.root===root || await physicalRoot(r.root,false).then(identity=>identity.key===domain,error=>{if(error.code==='DATA_ROOT_MISSING')return false;throw error;});
    if(same && r.active)busy();
  }

}

/** Protocol 3 kept a durable table. A live older host must finish before adopting protocol 4. */
export async function clearLegacyRuns(root:string,domain:string){
  const old=await rows(root,legacyPath);
  for(const row of old){
    if(row.domain!==domain)continue;
    const proof=await hostCredential(root,row.clientEpoch);
    if(!proof)throw Object.assign(Error('旧版宿主仍有写作会话，请先停止后重试'),{code:'STORE_BUSY'});
    await proof();
  }
  if(old.length)await unlink(join(root,legacyPath));
}
