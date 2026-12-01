import {join,resolve} from 'node:path';
import {parseJsonFile} from './json-file.ts';
import {acquireRoot,underRoot} from './root-lock.ts';
import {damaged,optionalText,publish,snapshot} from './storage-head.ts';
import {commitJson,jsonPostImage,recoverJson} from './json-transaction.ts';

export class AtomicStore<T>{
  readonly root:string;
  readonly file:string;
  readonly pending:string;
  readonly lockTimeoutMs:number;
  protected allowCreate:boolean;
  private readonly empty:()=>T;
  private readonly validate:(value:unknown)=>asserts value is T;
  constructor(root:string,empty:()=>T,validate:(value:unknown)=>asserts value is T,options:{lockTimeoutMs?:number;allowCreate?:boolean}={}){
    this.root=resolve(root);this.file=join(this.root,'store.json');this.pending=join(this.root,'store.pending.json');
    this.lockTimeoutMs=options.lockTimeoutMs??10000;this.allowCreate=options.allowCreate??true;this.empty=empty;this.validate=validate;
  }
  acquire(signal?:AbortSignal,timeoutMs=this.lockTimeoutMs){return acquireRoot(this.root,this.allowCreate,timeoutMs,signal);}
  async withLock<Result>(operation:()=>Result|Promise<Result>,signal?:AbortSignal,timeoutMs=this.lockTimeoutMs):Promise<Result>{
    const release=await this.acquire(signal,timeoutMs);
    try{return await release.run(operation);}finally{await release();}
  }
  decode(text:string|null):T{
    if(text===null)return this.empty();
    const value=parseJsonFile(text,'store.json');this.validate(value);return value;
  }
  async load():Promise<T>{
    return underRoot(this.root,async()=>{
      const head=await recoverJson(this.root);
      const pending=await optionalText(this.pending);
      if(pending!==null){if(head)throw damaged('拒绝回放没有代次的旧快照');const value=this.decode(pending);await commitJson(this.root,{'store.json':pending});return value;}
      return this.decode(await optionalText(this.file));
    },this.allowCreate);
  }
  async readPublished():Promise<T>{
    return snapshot(this.root,async()=>this.decode(await optionalText(this.file)),async head=>
      this.decode((await jsonPostImage(this.root,head))['store.json']));
  }
  async save(state:T){await underRoot(this.root,()=>commitJson(this.root,{'store.json':JSON.stringify(state)}),this.allowCreate);}
}

/** A page whose root writer owns the encompassing JSON journal. */
export class JournalPage<T> extends AtomicStore<T>{
  override async save(state:T){await publish(this.file,JSON.stringify(state));}
  override async load(){return this.decode(await optionalText(this.pending)??await optionalText(this.file));}
  override async readPublished(){return this.decode(await optionalText(this.file));}
}
