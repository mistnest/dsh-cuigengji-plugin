import {join} from 'node:path';
import {commitJson,jsonPostImage,recoverJson} from '../../../platform/files/json-transaction.ts';
import {damaged,snapshot,optionalText} from '../../../platform/files/storage-head.ts';
import {JournalPage} from '../../../platform/files/atomic-store.ts';
import {emptyUsage,isUsageDay,usageError} from '../pricing/settings.ts';
import type {UsageMeta,UsageRecord} from '../types.ts';
type Page={version:1;records:Record<string,UsageRecord>};
export type LoadUsageDay = (day: string) => Promise<Page>;
export interface UsageRunControls {
  cancelWrite(): void;
}
/** Writers commit pages and cursors in one journal. Readers pin its published post-image. */
export class UsageStore {
  readonly root:string;private metadata:JournalPage<UsageMeta>;
  constructor(root:string){this.root=root;this.metadata=new JournalPage(root,emptyUsage,(v:unknown):asserts v is UsageMeta=>{if(!v||typeof v!=='object'||(v as UsageMeta).version!==1||!Array.isArray((v as UsageMeta).days)||!(v as UsageMeta).cursors)usageError('记账索引格式无效，原文件已保留','CORRUPT_STORE');});}
  private page(day:string){if(!isUsageDay(day))usageError('记账日期无效');return new JournalPage<Page>(join(this.root,'ledger',day.slice(0,4),day),()=>({version:1,records:{}}),(v:unknown):asserts v is Page=>{if(!v||typeof v!=='object'||(v as Page).version!==1||!(v as Page).records)usageError(`记账明细无法读取：${day}`,'CORRUPT_STORE');});}
  async run<T>(fn:(meta:UsageMeta,load:LoadUsageDay,controls:UsageRunControls)=>Promise<T>|T,write=false):Promise<T>{
    if(!write)return this.read(fn);
    return this.metadata.withLock(async () => {
      const head=await recoverJson(this.root),legacy=await optionalText(this.metadata.pending);
      if(head&&legacy!==null)throw damaged('拒绝回放没有代次的用量索引');
      const meta=legacy===null?await this.metadata.readPublished():this.metadata.decode(legacy);
      if(meta.pending||legacy!==null){
        if(head)throw damaged('已发布代次中发现未标记的旧账页日志');
        const pending=meta.pending?.pages??[];
        delete meta.pending;
        await commitJson(this.root,this.files(meta,pending));
      }
      const pages=new Map<string,Page>(),initialPages=new Map<string,string>();
      let cancelled=false;
      const load=async(day:string)=>{
        if(!pages.has(day)){
          const page=this.page(day);
          if(head&&await optionalText(page.pending)!==null)throw damaged('拒绝回放没有代次的旧账页');
          const loaded=await page.load();
          initialPages.set(day,JSON.stringify(loaded.records));
          pages.set(day,loaded);
        }
        return pages.get(day)!;
      };
      const result=await fn(meta,load,{cancelWrite:()=>{cancelled=true;}});
      if(!cancelled){
        const modifiedPages=[...pages].filter(([day,page])=>JSON.stringify(page.records)!==initialPages.get(day));
        meta.revision++;
        const changed=modifiedPages.map(([day,page])=>({day,records:page.records}));
        await commitJson(this.root,this.files(meta,changed),async()=>{
          if(changed.length){
            meta.pending={pages:changed};await this.metadata.save(meta);
            for(const [day,page] of modifiedPages)await this.page(day).save(page);
            delete meta.pending;
          }
          await this.metadata.save(meta);
        });
      }
      return result;
    });
  }

  private files(meta:UsageMeta,pages:{day:string;records:Record<string,UsageRecord>}[]){
    const files:Record<string,string>={'store.json':JSON.stringify(meta)};
    for(const page of pages)files[this.path(page.day)]=JSON.stringify({version:1,records:page.records});
    return files;
  }
  private path(day:string){if(!isUsageDay(day))usageError('记账日期无效');return 'ledger/'+day.slice(0,4)+'/'+day+'/store.json';}
  private async read<T>(fn:(meta:UsageMeta,load:LoadUsageDay,controls:UsageRunControls)=>Promise<T>|T):Promise<T>{
    const read=async(image?:Record<string,string>)=>{
      const meta=image?this.metadata.decode(image['store.json']):await this.metadata.readPublished();
      const pages=new Map<string,Promise<Page>>();
      for(const page of meta.pending?.pages??[])pages.set(page.day,Promise.resolve({version:1,records:page.records}));
      delete meta.pending;
      const load:LoadUsageDay=day=>{
        let value=pages.get(day);
        if(!value){
          const page=this.page(day),text=image?.[this.path(day)];
          value=text===undefined?page.readPublished():Promise.resolve(page.decode(text));
          pages.set(day,value);
        }
        return value;
      };
      return fn(meta,load,{cancelWrite(){}});
    };
    return snapshot(this.root,()=>read(),async head=>read(await jsonPostImage(this.root,head)));
  }
}
