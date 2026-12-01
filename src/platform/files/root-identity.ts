import {mkdir,realpath,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {errorInfo} from '../errors.ts';
const code=(error:unknown)=>errorInfo(error).code;
const fail=(code:string,message:string)=>Object.assign(Error(message),{code});
export async function physicalRoot(root:string,allowCreate:boolean){
  let path:string;
  try{path=await realpath(root);}catch(error){
    if(code(error)!=='ENOENT')throw error;
    if(!allowCreate)throw fail('DATA_ROOT_MISSING','作品库目录不存在，请重新定位原作品库或选择新目录');
    await mkdir(root,{recursive:true,mode:0o700});path=await realpath(root);
  }
  const info=await stat(path,{bigint:true});
  if(!info.isDirectory()||!info.ino)throw fail('UNSUPPORTED_STORAGE','无法识别作品库物理目录');
  const key=createHash('sha256').update(info.dev+':'+info.ino).digest('hex');
  return {path,key,birthtimeNs:info.birthtimeNs};
}
