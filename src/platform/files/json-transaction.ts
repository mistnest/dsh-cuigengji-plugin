import {dirname,join} from 'node:path';
import {unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {assertWritableHead,barrier,checksum,damaged,nextStamp,shardDigests,optionalText,phase,publish,publishHead,sharingRetry,type Head,type Stamp} from './storage-head.ts';
import {parseJsonFile} from './json-file.ts';

export type JsonFiles=Record<string,string>;
type Journal={stamp:Stamp;files:JsonFiles};
const journalPath=(root:string)=>join(root,'runtime','json-transaction.json');
const allowed=(path:string)=>path==='store.json'||/^ledger\/(\d{4})\/\1-\d\d-\d\d\/store\.json$/.test(path);
function check(journal:Journal){
  if(!journal?.files||!Object.hasOwn(journal.files,'store.json')||Object.keys(journal.files).some(p=>!allowed(p)||typeof journal.files[p]!=='string')||
     journal.stamp?.kind!=='json'||journal.stamp.digest!==checksum(JSON.stringify(journal.files)))throw damaged('记账或配置事务校验失败');
}
export async function jsonPostImage(root:string,head:Head){
  const text=await optionalText(journalPath(root));
  if(!text)throw damaged('缺少正在安装的 JSON 事务');
  const journal:Journal=parseJsonFile(text,'json-transaction.json');check(journal);
  if(phase(head,journal.stamp)!=='installing')throw damaged('JSON 事务代次不一致');
  return journal.files;
}
async function finish(root:string,journal:Journal,head:Head|null,install?:()=>Promise<void>){
  const state=phase(head,journal.stamp);
  if(state!=='clean'){
    if(state==='prepared')await publishHead(root,journal.stamp,'installing');
    if(install)await install();
    else for(const [path,content] of Object.entries(journal.files))await publish(join(root,path),content);
    for(const path of Object.keys(journal.files)){
      const pending=join(root,path.replace(/store\.json$/,'store.pending.json'));
      const removed=await unlink(pending).then(()=>true,e=>{if(e.code!=='ENOENT')throw e;return false;});
      if(removed)await barrier(dirname(pending));
    }
    await publishHead(root,journal.stamp,'clean');
  }
  await sharingRetry(()=>unlink(journalPath(root)));await barrier(join(root,'runtime'));
}
export async function recoverJson(root:string){
  const head=await assertWritableHead(root),text=await optionalText(journalPath(root));
  if(text===null){if(head?.state==='installing'||await optionalText(join(root,'transaction.pending.json'))!==null)throw damaged('需要先恢复对应的根事务');return head;}
  const journal:Journal=parseJsonFile(text,'json-transaction.json');check(journal);
  await finish(root,journal,head);
  return {...journal.stamp,state:'clean'} as Head;
}
export async function commitJson(root:string,files:JsonFiles,install?:()=>Promise<void>){
  const head=await recoverJson(root);
  if(head)for(const path of Object.keys(files)){
    if(await optionalText(join(root,path.replace(/store\.json$/,'store.pending.json')))!==null)throw damaged('已发布代次中存在未标记的旧快照，已保留原文件');
  }
  const stamp=await nextStamp(root,head,randomUUID(),'json',checksum(JSON.stringify(files)),shardDigests(head,[['store.json',checksum(files['store.json'])]]));
  const journal={stamp,files};check(journal);
  await publish(journalPath(root),JSON.stringify(journal));
  await finish(root,journal,head,install);
}
