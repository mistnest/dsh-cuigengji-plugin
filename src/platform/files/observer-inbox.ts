import {createHash, randomUUID} from 'node:crypto';
import {mkdir, open, readdir, readFile, rename, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {errorInfo} from '../errors.ts';
import {hostname} from 'node:os';
const errorCode=(error:unknown)=>errorInfo(error).code;
const host=createHash('sha256').update(hostname()).digest('hex').slice(0,16);

const segmentName = /^[a-f0-9-]{36}-\d{12}-\d+\.sealed$/;
const checksum = (body: Buffer) => createHash('sha256').update(body).digest();
async function syncDirectory(path: string) {
  try {
    const handle = await open(path, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
  } catch (error) {
    if (process.platform !== 'win32' || !['EBADF','EISDIR','EINVAL','ENOSYS','ENOTSUP','EPERM'].includes(errorCode(error))) throw error;
  }
}
export interface InboxSegment<T> { name: string; frames: T[] }

/** Each producer seals its current group before acknowledging it. The final name
 * publishes both the segment and its complete byte offset in one rename. */
export class ObserverInbox<T> {
  private readonly producer = randomUUID();
  private sequence = 0;
  private tail = Promise.resolve();
  private group: {value: T; resolve:()=>void; reject:(error:unknown)=>void}[] = [];
  readonly directory:string;
  private readonly createParents:boolean;
  constructor(directory:string,createParents=true) { this.directory=directory;this.createParents=createParents; }

  append(value: T): Promise<void> {
    const done = new Promise<void>((resolve,reject)=>this.group.push({value,resolve,reject}));
    if (this.group.length === 1) queueMicrotask(() => {
      const group = this.group.splice(0);
      const publish = this.tail.then(() => this.publish(group.map(item => item.value)));
      this.tail = publish.then(() => { for (const item of group) item.resolve(); },
        error => { for (const item of group) item.reject(error); });
    });
    return done;
  }

  private async publish(values: T[]) {
    const frames = values.map((value, index) => {
      const body = Buffer.from(JSON.stringify(value));
      const header = Buffer.alloc(40);
      header.writeUInt32BE(body.length);
      header.writeUInt32BE(index, 4);
      checksum(body).copy(header, 8);
      return Buffer.concat([header, body]);
    });
    const length = frames.reduce((sum, frame) => sum + frame.length, 0);
    const name = this.producer + '-' + String(++this.sequence).padStart(12, '0') + '-' + length;
    await mkdir(this.directory,{recursive:this.createParents,mode:0o700}).catch(error=>{if(errorCode(error)!=='EEXIST')throw error;});
    const stage = join(this.directory, name + '.' + host + '.' + process.pid + '.part');
    const handle = await open(stage, 'ax', 0o600);
    try {
      for (const frame of frames) await handle.writeFile(frame);
      await handle.datasync();
    } finally { await handle.close(); }
    await rename(stage, join(this.directory, name + '.sealed'));
    await syncDirectory(this.directory);
  }

  async list(): Promise<string[]> {
    try { return (await readdir(this.directory)).filter(name => segmentName.test(name)).sort(); }
    catch (error) { if (errorCode(error) === 'ENOENT') return []; throw error; }
  }
  async read(name: string): Promise<InboxSegment<T> | undefined> {
    if (!segmentName.test(name)) throw Error('Invalid observer segment name');
    let bytes: Buffer;
    try { bytes = await readFile(join(this.directory, name)); }
    catch (error) { if (errorCode(error) === 'ENOENT') return undefined; throw error; }
    if(bytes.length!==Number(name.slice(name.lastIndexOf('-')+1,-7)))throw Error('Incomplete published observer segment');
    const {frames}=this.decode(bytes,false);
    return {name, frames};
  }
  private decode(bytes:Buffer,allowTail:boolean) {
    let complete=0;
    const frames: T[] = [];
    for (let offset = 0; offset < bytes.length;) {
      if(bytes.length-offset<40){if(allowTail)break;throw Error('Truncated observer frame');}
      const end = offset + 40 + bytes.readUInt32BE(offset);
      if(end>bytes.length&&allowTail)break;
      const body = bytes.subarray(offset + 40, end);
      if (end > bytes.length || bytes.readUInt32BE(offset + 4) !== frames.length ||
          !checksum(body).equals(bytes.subarray(offset + 8, offset + 40))) {
        if(allowTail)break;
        throw Error('Invalid observer frame');
      }
      frames.push(JSON.parse(body.toString('utf8')));
      offset = end;complete=end;
    }

    return {frames,complete};
  }

  /** Recovery never steals an append handle. PID reuse merely postpones salvage
   * of an unacknowledged partial file; published segments have no owner dependency. */
  async recoverPrefixes() {
    let files:string[];
    try{files=await readdir(this.directory);}catch(error){if(errorCode(error)==='ENOENT')return;throw error;}
    for(const file of files){
      const match=/^([a-f0-9-]{36}-\d{12})-(\d+)\.([a-f0-9]{16})\.(\d+)\.part$/.exec(file);
      if(!match||match[3]!==host)continue;
      try{process.kill(Number(match[4]),0);continue;}catch(error){if(errorCode(error)!=='ESRCH')continue;}
      const original=join(this.directory,file);
      let bytes:Buffer;
      try{bytes=await readFile(original);}catch(error){if(errorCode(error)==='ENOENT')continue;throw error;}
      if(bytes.length>Number(match[2]))throw Error('Invalid staged observer segment length');
      const {complete}=this.decode(bytes,true);
      if(complete){
        const stage=join(this.directory,randomUUID()+'.salvage');
        const handle=await open(stage,'wx',0o600);
        try{await handle.writeFile(bytes.subarray(0,complete));await handle.sync();}finally{await handle.close();}
        await rename(stage,join(this.directory,match[1]+'-'+complete+'.sealed'));
        await syncDirectory(this.directory);
      }
      await unlink(original).catch(error=>{if(errorCode(error)!=='ENOENT')throw error;});
    }
  }
  async retire(name: string) {
    if (!segmentName.test(name)) throw Error('Invalid observer segment name');
    await unlink(join(this.directory, name)).catch(error => { if (errorCode(error) !== 'ENOENT') throw error; });
  }
}
