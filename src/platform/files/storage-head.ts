import {mkdir,open,readFile,readdir,rename,rmdir,unlink} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID,createHash} from 'node:crypto';
import {physicalRoot} from './root-identity.ts';
import {parseJsonFile} from './json-file.ts';
import {errorInfo} from '../errors.ts';
// Earlier project writers cannot see per-host occupancy files.
export const projectWriter=4;
export const protocol=projectWriter;
export const checksum=(value:string)=>createHash('sha256').update(value).digest('hex');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const damaged=(message:string)=>Object.assign(new Error(message),{code:'CORRUPT_STORE'});
export type Stamp={storeUUID:string;rootEpoch:string;domain:string;parentEpoch:string|null;parentTxId:string|null;generation:number;previousCleanGeneration:number;txId:string;writerProtocol:number;minWriter:number;kind:'project'|'json';digest:string;shards:Record<string,string>};
export type Head=Stamp&{state:'installing'|'clean'};
const tracked=new Set(['library.json','runtime/bindings.json','activity/index.json','store.json']);
export function shardDigests(previous:Head|null,entries:Iterable<[string,string|null]>){
  const shards={...previous?.shards};
  for(const [path,hash] of entries)if(tracked.has(path)){
    if(hash===null)delete shards[path];else shards[path]=hash;
  }
  return shards;
}
type Projection={head:Readonly<Head>;files:Readonly<Record<string,string>>};
const projectionKey=Symbol.for('cuigengji.storage.projections.v2');
const realm=globalThis as typeof globalThis&{[projectionKey]?:Map<string,Projection>};
const committed=realm[projectionKey]??=new Map<string,Projection>();
export async function barrier(dir:string){
  try{const h=await open(dir,'r');try{await h.sync();}finally{await h.close();}}
  catch(error){if(process.platform!=='win32'||!['EBADF','EISDIR','EINVAL','ENOSYS','ENOTSUP','EPERM'].includes(errorInfo(error).code))throw error;}
}
export async function sharingRetry<T>(operation:()=>Promise<T>):Promise<T>{
  const end=performance.now()+2000;
  for(let pause=2;;pause=Math.min(32,2*pause)){
    try{return await operation();}catch(error){
      if(process.platform!=='win32'||performance.now()>=end||!['EPERM','EACCES','EBUSY'].includes(errorInfo(error).code))throw error;
      await delay(pause*(0.5+Math.random()));
    }
  }
}
export async function publish(path:string,content:string,onSharing?:()=>Promise<void>){
  const dir=dirname(path);
  const first=await mkdir(dir,{recursive:true,mode:0o700});
  if(first)for(let created=dir;;created=dirname(created)){await barrier(dirname(created));if(created===first||created===dirname(created))break;}
  const stage=path+'.tmp-'+randomUUID();
  let promoted=false;
  try{
    const h=await open(stage,'wx',0o600);
    try{await h.writeFile(content);await h.sync();}finally{await h.close();}
    await sharingRetry(async()=>{
      try{await rename(stage,path);}catch(error){
        if(onSharing&&process.platform==='win32'&&['EPERM','EACCES','EBUSY'].includes(errorInfo(error).code)){
          await onSharing();onSharing=undefined;
        }
        throw error;
      }
    });
    promoted=true;
    await barrier(dir);
  }finally{if(!promoted)await unlink(stage).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
export async function optionalText(path:string){try{return await readFile(path,'utf8');}catch(error){if(errorInfo(error).code!=='ENOENT')throw error;return null;}}
function validate(s:Stamp){
  if(!s||!/^[a-f0-9]{64}$/.test(s.domain)||!(s.generation===1?s.parentEpoch===null&&s.parentTxId===null:uuid.test(s.parentEpoch??'')&&uuid.test(s.parentTxId??''))||!s.shards||Object.entries(s.shards).some(([k,v])=>!tracked.has(k)||!/^[a-f0-9]{64}$/.test(v))||!uuid.test(s.storeUUID)||!uuid.test(s.rootEpoch)||!uuid.test(s.txId)||!Number.isSafeInteger(s.generation)||s.generation<1||
    s.previousCleanGeneration!==s.generation-1||!Number.isSafeInteger(s.minWriter)||s.minWriter<1||
    !Number.isSafeInteger(s.writerProtocol)||s.writerProtocol<s.minWriter||!['project','json'].includes(s.kind)||!/^[a-f0-9]{64}$/.test(s.digest))throw damaged('存储代次或事务摘要无效');
}
function decode(raw:string|null):Head|null{
  if(raw===null)return null;
  const head=parseJsonFile(raw,'runtime/head.json') as Head;
  validate(head);if(!['installing','clean'].includes(head.state))throw damaged('存储代次状态无效');
  return head;
}
const headPath=(root:string)=>join(root,'runtime','head.json');
export async function assertWritableHead(root:string){
  const raw=await optionalText(headPath(root));
  const header=raw===null?null:parseJsonFile(raw,'runtime/head.json');
  if(header?.minWriter>protocol)throw Object.assign(new Error('此作品库需要更新版本的插件才能写入'),{code:'WRITER_UPGRADE_REQUIRED'});
  return decode(raw);
}
export async function nextStamp(root:string,previous:Head|null,txId:string,kind:Stamp['kind'],digest:string,shards:Record<string,string>):Promise<Stamp>{
  if(previous?.state==='installing')throw damaged('须先恢复正在安装的事务');
  const generation=(previous?.generation??0)+1;
  if(!Number.isSafeInteger(generation))throw damaged('存储代次已耗尽');
  const {key:domain}=await physicalRoot(root,false);
  const rootEpoch=previous?.domain===domain?previous.rootEpoch:randomUUID();
  return {storeUUID:previous?.storeUUID??randomUUID(),rootEpoch,domain,parentEpoch:previous?.rootEpoch??null,parentTxId:previous?.txId??null,generation,previousCleanGeneration:generation-1,txId,kind,digest,shards,writerProtocol:protocol,minWriter:Math.max(previous?.minWriter??2,kind==='project'?projectWriter:2)};
}
export function phase(head:Head|null,s:Stamp){
  validate(s);
  if(s.minWriter>protocol)throw Object.assign(Error('事务需要更新的写入协议'),{code:'WRITER_UPGRADE_REQUIRED'});
  if(head&&s.storeUUID!==head.storeUUID)throw damaged('事务属于其他作品库或代次');
  if(head&&s.rootEpoch===head.rootEpoch&&s.domain===head.domain&&s.generation===head.generation&&s.txId===head.txId&&s.digest===head.digest&&s.kind===head.kind&&JSON.stringify(s.shards)===JSON.stringify(head.shards)&&s.minWriter===head.minWriter&&s.writerProtocol===head.writerProtocol)return head.state;
  if((!head||head.state==='clean')&&s.previousCleanGeneration===(head?.generation??0)&&s.parentTxId===(head?.txId??null)&&s.parentEpoch===(head?.rootEpoch??null)&&(!head||(s.domain===head.domain)===(s.rootEpoch===head.rootEpoch)))return 'prepared';
  throw damaged('拒绝回放过期或冲突的事务');
}
export async function publishHead(root:string,stamp:Stamp,state:Head['state'],payloads?:Iterable<[string,string|null]>){
  const head={...stamp,state};
  const path=headPath(root);
  let gate:string|undefined;
  try{
    await publish(path,JSON.stringify(head),async()=>{
      const previous=await optionalText(path);
      if(previous===null)return;
      const directory=join(root,'runtime','head-handoff'),id=randomUUID();
      await publish(join(directory,id+'.sample'),previous);
      await mkdir(join(directory,id+'.active'));
      gate=id;await barrier(directory);
    });
  }finally{if(gate)await removeGate(root,gate);}
  if(state==='clean'){
    const key=(await physicalRoot(root,false)).key;
    const old=committed.get(key),files:Record<string,string>={};
    for(const [path,hash] of Object.entries(stamp.shards)){
      if(old?.head.shards[path]===hash&&old.files[path]!==undefined)files[path]=old.files[path];
    }
    for(const [path,value] of payloads??[])if(path!=='store.json'&&tracked.has(path)&&value!==null&&checksum(value)===stamp.shards[path])files[path]=value;
    Object.freeze(head.shards);
    committed.delete(key);
    if(committed.size>=64)committed.delete(committed.keys().next().value!);
    committed.set(key,{head:Object.freeze(head),files:Object.freeze(files)});
  }
}
export async function committedProjection(root:string,head:Head){
  const cached=committed.get((await physicalRoot(root,false)).key);
  return cached?.head.rootEpoch===head.rootEpoch&&cached.head.storeUUID===head.storeUUID&&cached.head.txId===head.txId&&cached.head.generation===head.generation?cached.files:undefined;
}
// Windows MoveFileEx may refuse to replace an open target. During a
// contended rename, readers sample an immutable copy of the PREVIOUS head.
// The writer removes the gate before mutating any payload or retiring a
// journal. Readers open the sample, never the empty gate directory itself.
const activeGate=/^([0-9a-f-]{36})\.active$/;
async function handoffFiles(directory:string){
  try{return await readdir(directory);}catch(error){if(errorInfo(error).code!=='ENOENT')throw error;return [];}
}
async function removeGate(root:string,id:string){
  const directory=join(root,'runtime','head-handoff');
  await rmdir(join(directory,id+'.active')).catch(e=>{if(e.code!=='ENOENT')throw e;});
  await barrier(directory);
  await sharingRetry(()=>unlink(join(directory,id+'.sample'))).catch(e=>{if(e.code!=='ENOENT')throw e;});
}
export async function recoverHeadHandoff(root:string){
  if(process.platform!=='win32')return;
  const directory=join(root,'runtime','head-handoff');
  for(const name of await handoffFiles(directory)){
    const match=activeGate.exec(name);
    if(match)await removeGate(root,match[1]);
    else if(/^[0-9a-f-]{36}\.sample$/.test(name))await sharingRetry(()=>unlink(join(directory,name))).catch(e=>{if(e.code!=='ENOENT')throw e;});
  }
}
async function sampleHead(path:string){
  if(process.platform==='win32'){
    const directory=join(dirname(path),'head-handoff');
    const id=(await handoffFiles(directory)).map(name=>activeGate.exec(name)).find(Boolean)?.[1];
    if(id){
      try{const sample=await sharingRetry(()=>optionalText(join(directory,id+'.sample')));if(sample!==null)return sample;}
      catch(error){
        if(!['EBUSY','EPERM','EACCES'].includes(errorInfo(error).code)||(await handoffFiles(directory)).includes(id+'.active'))throw error;
      }
    }
  }
  return sharingRetry(()=>optionalText(path));
}
export async function snapshot<T>(root:string,readClean:(head:Head|null)=>Promise<T>,readInstalling?:(head:Head)=>Promise<T>):Promise<T>{
  const path=headPath(root);
  for(let attempt=0;attempt<64;attempt++){
    const before=await sampleHead(path);
    try{
      const head=decode(before);
      if(head?.state==='installing'&&!readInstalling){await delay(2);continue;}
      const value=head?.state==='installing'?await readInstalling!(head):await readClean(head);
      if(before===await sampleHead(path))return value;
    }catch(error){if(before===await sampleHead(path))throw error;}
  }
  throw Object.assign(Error('存储代次持续变化，请重试'),{code:'STORE_BUSY'});
}
