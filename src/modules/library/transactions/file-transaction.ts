import {committedProjection,type Head} from '../../../platform/files/storage-head.ts';
import { mkdir, readFile, rename, unlink, rm, open, readdir, lstat } from 'node:fs/promises';
import { resolve, join, dirname, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {directoryKey, validProjectDirectory, type ProjectDirectoryMove} from '../records/project-directories.ts';
import {underRoot} from '../../../platform/files/root-lock.ts';
import {assertWritableHead,damaged,nextStamp,shardDigests,optionalText,phase,publishHead,snapshot,publish,sharingRetry,type Stamp} from '../../../platform/files/storage-head.ts';
import {parseJsonFile} from '../../../platform/files/json-file.ts';

type Entry = { path: string; stage: string | null; sha256: string | null };
export type ProjectDirectoryRemoval = {path: string; novelId: string};
type Journal = { stamp?:Stamp; version: 1 | 2 | 3; id: string; entries: Entry[]; moves?: ProjectDirectoryMove[]; removals?: ProjectDirectoryRemoval[] };
export type FileChanges = Map<string, string | null>;
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const errorCode = (error: unknown) => error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
const corrupt = (message: string): never => { throw Object.assign(new Error(message), { code: 'CORRUPT_STORE' }); };

/** Writers hold the physical-root lock. Snapshot readers resolve each changed path
 * from the checksummed journal until the complete generation has been installed. */
export class FileTransaction {
  readonly root: string;
  readonly journal: string;
  private readonly mayCreate:()=>boolean;
  constructor(root: string,mayCreate=()=>true) {
    this.mayCreate=mayCreate;
    this.root = resolve(root);
    this.journal = join(this.root, 'transaction.pending.json');
  }

  private path(relative: string) {
    if (!relative || relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':'))) corrupt('事务文件路径无效');
    const target = resolve(this.root, relative);
    if (!target.startsWith(this.root + sep)) corrupt('事务路径超出小说数据目录');
    return target;
  }

  private async barrier(directory: string) {
    try {
      const handle = await open(directory, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
    } catch (error) {
      if (process.platform === 'win32' && ['EBADF', 'EISDIR', 'EINVAL', 'ENOSYS', 'ENOTSUP', 'EPERM'].includes(errorCode(error))) return;
      throw error;
    }
  }

  private async write(target:string,content:string){await publish(target,content);}

  protected async applyEntry(entry: Entry, content: string | null) {
    const target = this.path(entry.path);
    if (content === null) {
      await sharingRetry(()=>unlink(target)).catch(error => { if (errorCode(error) !== 'ENOENT') throw error; });
      await this.barrier(dirname(target));
      return;
    }
    try { if (digest(await readFile(target, 'utf8')) === entry.sha256) return; }
    catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
    await this.write(target, content);
  }

  private async directoryExists(relative: string, novelId: string) {
    try {
      const info = await lstat(this.path(relative));
      if (!info.isDirectory() || info.isSymbolicLink()) corrupt('作品目录不能是文件或符号链接');
      const project = parseJsonFile(await readFile(join(this.path(relative), 'project.json'), 'utf8'), `${relative}/project.json`);
      if (project?.novel?.id !== novelId) corrupt('作品目录与内部 ID 不匹配');
      return true;
    } catch (error) { if (errorCode(error) === 'ENOENT') {
      // A directory without project.json is an occupied, invalid destination.
      try { await lstat(this.path(relative)); } catch (missing) { if (errorCode(missing) === 'ENOENT') return false; throw missing; }
      corrupt('作品目录缺少 project.json');
    } throw error; }
  }

  private async preflightMoves(moves: ProjectDirectoryMove[], recovering: boolean) {
    const from = new Set<string>(), to = new Set<string>();
    for (const move of moves) {
      if (!move || typeof move.novelId !== 'string' || !move.novelId || ![move.from, move.to].every(path => typeof path === 'string' && path.startsWith('novels/') && validProjectDirectory(path.slice(7)))) corrupt('作品目录迁移路径无效');
      this.path(move.from); this.path(move.to);
      const source = directoryKey(move.from), destination = directoryKey(move.to);
      if (source === destination || from.has(source) || to.has(destination)) corrupt('作品目录迁移目标重复');
      from.add(source); to.add(destination);
    }
    if ([...from].some(path => to.has(path))) corrupt('作品目录迁移不能覆盖其他源目录');
    for (const move of moves) {
      const source = await this.directoryExists(move.from, move.novelId), destination = await this.directoryExists(move.to, move.novelId);
      if ((source && destination) || (!source && !destination) || (!recovering && !source)) corrupt('作品目录迁移的源或目标已变化，原文件已保留');
    }
  }

  protected async applyMove(move: ProjectDirectoryMove) {
    if (!await this.directoryExists(move.from, move.novelId)) return;
    await sharingRetry(()=>rename(this.path(move.from),this.path(move.to)));
    await this.barrier(join(this.root, 'novels'));
  }

  private removalStage(id: string, index: number) {return `runtime/transactions/${id}/removed-books/${index}`;}

  private async preflightRemovals(removals: ProjectDirectoryRemoval[], moves: ProjectDirectoryMove[], id: string, recovering: boolean) {
    const paths = new Set<string>(), ids = new Set<string>();
    for (const [index, removal] of removals.entries()) {
      if (!removal || typeof removal.novelId !== 'string' || !removal.novelId || typeof removal.path !== 'string' || !removal.path.startsWith('novels/') || !validProjectDirectory(removal.path.slice(7))) corrupt('作品删除路径无效');
      this.path(removal.path);
      const key = directoryKey(removal.path);
      if (paths.has(key) || ids.has(removal.novelId) || moves.some(move => [move.from, move.to].some(path => directoryKey(path) === key))) corrupt('作品删除目标重复或与迁移冲突');
      paths.add(key); ids.add(removal.novelId);
      const source = await this.directoryExists(removal.path, removal.novelId);
      const stage = await this.directoryExists(this.removalStage(id, index), removal.novelId);
      if ((source && stage) || (!source && !stage) || (!recovering && !source)) corrupt('待删除作品的目录或内部 ID 已变化，原文件已保留');
    }
  }

  /** Keep the complete directory in the transaction until the index and binding
   * changes are durable. Recovery can finish after either side of the rename. */
  protected async applyRemoval(removal: ProjectDirectoryRemoval, id: string, index: number) {
    if (!await this.directoryExists(removal.path, removal.novelId)) return;
    const stage = this.path(this.removalStage(id, index));
    await mkdir(dirname(stage), {recursive: true, mode: 0o700});
    await sharingRetry(()=>rename(this.path(removal.path),stage));
    await this.barrier(join(this.root, 'novels'));
    await this.barrier(dirname(stage));
  }

  async recover(){return underRoot(this.root,()=>this.recoverLocked(),this.mayCreate());}
  private async recoverLocked() {
    const head=await assertWritableHead(this.root);
    let journal: Journal;
    try { journal = parseJsonFile(await readFile(this.journal, 'utf8'), 'transaction.pending.json'); }
    catch (error) { if (errorCode(error) !== 'ENOENT')throw error;
      if(head?.state==='installing'||await optionalText(join(this.root,'runtime','json-transaction.json'))!==null)throw damaged('需要先恢复对应的根事务');
      return;
    }
    if (![1, 2, 3].includes(journal?.version) || typeof journal.id !== 'string' || !/^[a-f0-9-]{36}$/.test(journal.id) || !Array.isArray(journal.entries) || !journal.entries.length || (journal.version >= 2 && !Array.isArray(journal.moves)) || (journal.version === 3 && !Array.isArray(journal.removals))) corrupt('存储事务日志无效');
    const {stamp:stored,...manifest}=journal;
    const hash=digest(JSON.stringify(manifest));
    if(!stored&&head)throw damaged('无法将旧格式事务安全回放到已升级的作品库');
    const stamp=stored??await nextStamp(this.root,head,journal.id,'project',hash,shardDigests(head,journal.entries.map(e=>[e.path,e.sha256])));
    if(stamp.txId!==journal.id||stamp.kind!=='project'||stamp.digest!==hash)throw damaged('作品库事务摘要不一致');
    const position=phase(head,stamp);
    if(position==='clean'){await this.retire(journal.id);return;}
    const moves = journal.version >= 2 ? journal.moves! : [];
    const removals = journal.version === 3 ? journal.removals! : [];
    const paths = new Set<string>();
    // Preflight every payload, before changing any destination. Staging files
    // stay in place until all destinations have been durably promoted.
    const contents: (string | null)[] = [];
    for (const entry of journal.entries) {
      // Keep retired cleanup-backup paths valid for interrupted older commits.
      if (!entry || typeof entry.path !== 'string' || paths.has(entry.path) || !/^(library\.json|activity\.json|activity\/(index|[0-9]{4})\.json|backups\/cleanup\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json|backups\/before-content-tree-[0-9]+-[a-f0-9-]{36}\/(store|library|migration)\.json|backups\/before-writing-records-[a-f0-9]{16}\/activity\.json|backups\/before-session-focus-[a-f0-9]{16}\/bindings\.json|backups\/before-index-restore-[a-f0-9-]{36}\/library\.json|runtime\/(active-runs\.json|library-index-copy\.json|bindings\.json|requests\/[^/]+\.json)|novels\/[^/]+\/(?:.+\.json|memory\.md)|audit\/[a-f0-9]{64}\.jsonl|before-planning-[a-f0-9]{64}\.json)$/.test(entry.path)) corrupt('事务目标文件无效');
      this.path(entry.path); paths.add(entry.path);
      if (entry.stage === null && entry.sha256 === null) { contents.push(null); continue; }
      if (typeof entry.stage !== 'string' || !entry.stage.startsWith(`runtime/transactions/${journal.id}/`) || !/^\d+\.part$/.test(entry.stage.split('/').at(-1) || '') || typeof entry.sha256 !== 'string') corrupt('事务暂存文件无效');
      const content = await readFile(this.path(entry.stage!), 'utf8');
      if (digest(content) !== entry.sha256) corrupt('存储事务校验失败，保留原文件与事务供恢复');
      if (!entry.path.startsWith('audit/') && !entry.path.endsWith('/memory.md')) parseJsonFile(content, entry.path);
      contents.push(content);
    }
    await this.preflightMoves(moves, true);
    await this.preflightRemovals(removals, moves, journal.id, true);
    if (journal.entries.some(entry => moves.some(move => entry.path.startsWith(move.from + '/')))) corrupt('事务不能重新写入迁移前的目录');
    if (journal.entries.some(entry => removals.some(removal => entry.path.startsWith(removal.path + '/')))) corrupt('事务不能写入待删除的作品目录');
    if (moves.length) {
      const libraryIndex = journal.entries.findIndex(entry => entry.path === 'library.json');
      const library = libraryIndex >= 0 && contents[libraryIndex] ? parseJsonFile(contents[libraryIndex]!, 'library.json') : null;
      if (!([3, 4, 5].includes(library?.storageVersion) && moves.every(move => library.directories?.[move.novelId] === move.to.slice(7)))) corrupt('目录迁移与暂存的作品索引不一致');
    }
    if (removals.length) {
      const libraryIndex = journal.entries.findIndex(entry => entry.path === 'library.json');
      const library = libraryIndex >= 0 && contents[libraryIndex] ? parseJsonFile(contents[libraryIndex]!, 'library.json') : null;
      if (!([4,5].includes(library?.storageVersion) && removals.every(removal => !Object.hasOwn(library.novels || {}, removal.novelId) && !Object.hasOwn(library.directories || {}, removal.novelId)))) corrupt('作品删除与暂存索引不一致');
    }
    if(!stored)await this.write(this.journal,JSON.stringify({...manifest,stamp}));
    if(position==='prepared')await publishHead(this.root,stamp,'installing');
    for (const move of moves) await this.applyMove(move);
    for (const [index, removal] of removals.entries()) await this.applyRemoval(removal, journal.id, index);
    // Remove renamed managed files before promoting new names. This also makes
    // a pair of colliding title changes recoverable without overwriting a
    // staged destination from the previous name.
    for (let index = 0; index < journal.entries.length; index++) if (contents[index] === null) await this.applyEntry(journal.entries[index], contents[index]);
    for (let index = 0; index < journal.entries.length; index++) if (contents[index] !== null) await this.applyEntry(journal.entries[index], contents[index]);
    await publishHead(this.root,stamp,'clean',journal.entries.map((entry,i)=>[entry.path,contents[i]]));
    await this.retire(journal.id);
    if(!head){
      const legacy=this.path('runtime/activity-publication.json'),raw=await optionalText(legacy);
      if(raw!==null){
        let marker;try{marker=JSON.parse(raw);}catch{/* Preserve an unrecognized file. */}
        if(marker&&/^[a-f0-9-]{36}$/.test(marker.id)&&typeof marker.installing==='boolean')await sharingRetry(()=>unlink(legacy));
      }
    }
  }

  private async retire(id:string){
    await sharingRetry(()=>unlink(this.journal));
    await this.barrier(this.root);
    // The UUID and resolved descendant check prevent cleanup from escaping root.
    await rm(this.path(`runtime/transactions/${id}`), { recursive: true, force: true,maxRetries:8,retryDelay:10 });
  }

  /** A narrow read view for input attribution and statistics. During installation
   * the validated, durable journal is the complete post-image of changed paths. */
  async observeActivity<T>(read:(get:(path:string)=>Promise<string>)=>Promise<T>, live:(path:string)=>Promise<string>):Promise<T> {
    return this.readSnapshot(read,live);
  }

  async readSnapshot<T>(read:(get:(path:string)=>Promise<string>,journal?:Journal,head?:Head|null)=>Promise<T>,live=(path:string)=>readFile(this.path(path),'utf8'), verifyAll=false, useProjection=false):Promise<T>{
    const materialize=async(head:Head|null,journal?:Journal)=>{
        const projection=useProjection && head?.state==='clean'?await committedProjection(this.root,head):undefined;
        const entries=new Map(journal?.entries.map(entry=>[entry.path,entry]));
        const get=async(path:string)=>{
          this.path(path);
          if(projection && Object.hasOwn(projection,path))return projection[path];
          if(journal?.moves?.some(move=>path===move.from||path.startsWith(move.from+'/'))||
             journal?.removals?.some(move=>path===move.path||path.startsWith(move.path+'/')))throw Object.assign(Error('Removed directory'),{code:'ENOENT'});
          const entry=entries.get(path);
          if(entry){
            if(entry.stage===null)throw Object.assign(Error('Removed record'),{code:'ENOENT'});
            if(!journal||!entry.stage.startsWith('runtime/transactions/'+journal.id+'/')||
                !/^\d+\.part$/.test(entry.stage.slice(('runtime/transactions/'+journal.id+'/').length)))return corrupt('活动视图暂存路径无效');
            const value=await readFile(this.path(entry.stage),'utf8');
            if(digest(value)!==entry.sha256)return corrupt('活动视图校验失败');
            return value;
          }
          try{return await live(path);}catch(error){
            const move=journal?.moves?.find(item=>path.startsWith(item.to+'/'));
            if(!move||errorCode(error)!=='ENOENT')throw error;
            const prior=move.from+path.slice(move.to.length);this.path(prior);
            try{return await live(prior);}catch(missing){
              if(errorCode(missing)!=='ENOENT')throw missing;
              return live(path); // Directory promotion can occur between the two lookups.
            }
          }
        };
        if(verifyAll && journal)for(const entry of journal.entries)if(entry.stage!==null)await get(entry.path);
        return read(get,journal,head);
    };
    return snapshot(this.root,async head=>{
      if(!head){
        const text=await optionalText(this.journal);
        if(text!==null)phase(null,parseJsonFile(text,'transaction.pending.json')?.stamp);
      }
      return materialize(head);
    },async head=>{
      const journal:Journal=parseJsonFile(await readFile(this.journal,'utf8'),'transaction.pending.json');
      if(!journal)throw damaged('缺少事务后像');
      const {stamp,...manifest}=journal;
      if(!stamp||stamp.kind!=='project'||phase(head,stamp)!=='installing'||stamp.txId!==journal.id||digest(JSON.stringify(manifest))!==stamp.digest)throw damaged('事务后像摘要不一致');
      return materialize(head,journal);
    });
  }

  async commit(changes:FileChanges,moves:ProjectDirectoryMove[]=[],removals:ProjectDirectoryRemoval[]=[]){
    return underRoot(this.root,()=>this.commitLocked(changes,moves,removals),this.mayCreate());
  }
  private async commitLocked(changes: FileChanges, moves: ProjectDirectoryMove[] = [], removals: ProjectDirectoryRemoval[] = []) {
    if (!changes.size) return;
    await this.recoverLocked();
    await this.preflightMoves(moves, false);
    const id = randomUUID(), entries: Entry[] = [];
    await this.preflightRemovals(removals, moves, id, false);
    await this.write(this.path(`runtime/transactions/${id}/owned.json`),JSON.stringify({id}));
    const uploads:{stage:string;content:string}[]=[];
    for(const [path,content] of changes){
      this.path(path);
      if(content===null){entries.push({path,stage:null,sha256:null});continue;}
      const stage=`runtime/transactions/${id}/${entries.length}.part`;
      entries.push({path,stage,sha256:digest(content)});
      uploads.push({stage,content});
    }
    for(let offset=0;offset<uploads.length;offset+=8){
      const batch=uploads.slice(offset,offset+8);
      const staged=await Promise.allSettled(batch.map(({stage,content})=>this.write(this.path(stage),content)));
      for(const result of staged)if(result.status==='rejected')throw result.reason;
    }
    await this.barrier(join(this.root, 'runtime', 'transactions'));
    const manifest:Journal={ version: removals.length ? 3 : moves.length ? 2 : 1, id, entries,
      ...((moves.length || removals.length) ? {moves} : {}), ...(removals.length ? {removals} : {}) };
    const head=await assertWritableHead(this.root);
    const stamp=await nextStamp(this.root,head,id,'project',digest(JSON.stringify(manifest)),shardDigests(head,entries.map(e=>[e.path,e.sha256])));
    await this.write(this.journal,JSON.stringify({...manifest,stamp}));
    await this.recoverLocked();
  }

  async cleanOrphans(){return underRoot(this.root,()=>this.cleanLocked(),this.mayCreate());}
  private async cleanLocked() {
    if(await optionalText(this.journal)!==null)return;
    // Called only with the cross-process lock held, after recovery has finished.
    const directory = join(this.root, 'runtime', 'transactions');
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(error => { if (errorCode(error) === 'ENOENT') return []; throw error; })) {
      if (entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name) && await optionalText(join(directory,entry.name,'owned.json'))===JSON.stringify({id:entry.name})) await rm(this.path(`runtime/transactions/${entry.name}`), { recursive: true, force: true });
    }
  }
}
