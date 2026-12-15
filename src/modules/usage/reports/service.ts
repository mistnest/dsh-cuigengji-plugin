import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,readFile,unlink,rename} from 'node:fs/promises';
import {join} from 'node:path';
import type {UsageMeta,UsageRow,CompanionEvent} from '../types.ts';
import {foldUsage, ledgerSource, notify} from '../ledger/fold.ts';
import type {LoadUsageDay} from '../ledger/store.ts';
import {ObserverInbox} from '../../../platform/files/observer-inbox.ts';
import {UsageStore} from '../ledger/store.ts';
import {usageDay,usageError,validateCompanionSettings} from '../pricing/settings.ts';
import {cursorKey} from '../ledger/events.ts';
import {validatePrice,builtinPrices} from '../pricing/pricing.ts';
import {observeBalance,reconcileBalance} from '../ledger/balance.ts';
import {ProviderReader,sourceTemplates,validateSource} from '../providers/providers.ts';
import {pricingVersion, repairPrices} from '../ledger/record-pricing.ts';
import {summarize} from '../ledger/totals.ts';
import {readUsageReport} from './usage-report.ts';
import {compilePresentation} from './presentation.ts';
import {scanCodex} from '../providers/codex.ts';
import {readUsageImport} from '../ledger/import.ts';
import {companionAsset} from './assets.ts';
import {builtinUsageAssets} from './builtins.ts';

const clone=<T>(v:T):T=>structuredClone(v);
const allAssets=(meta:UsageMeta)=>[...meta.assets,...builtinUsageAssets.map(a=>a.asset).filter(a=>!meta.assets.some(row=>row.id===a.id))];
type ReceivedBatch={sessionId:string;source:string;inherited:number;events:any[]};
function orderedStreams(batches:ReceivedBatch[]) {
  const streams=new Map<string,ReceivedBatch>();
  for(const batch of batches){
    const key=cursorKey(batch.source,batch.sessionId);
    let stream=streams.get(key);
    if(!stream){stream={...batch,events:[]};streams.set(key,stream);}
    stream.inherited=Math.max(stream.inherited,batch.inherited);
    for(const event of batch.events)stream.events.push(event);
  }
  for(const stream of streams.values())stream.events.sort((a,b)=>(a.fromSeq??a.seq)-(b.fromSeq??b.seq)||a.seq-b.seq);
  return streams;
}
function contiguous(stream:ReceivedBatch,committed:number) {
  let next=Math.max(stream.inherited,committed+1);
  const events=[];
  for(const event of stream.events){
    if(event.seq<next)continue;
    if((event.fromSeq??event.seq)>next)break;
    events.push(event);next=event.seq+1;
  }
  return events;
}
type QueueEntry={run:()=>Promise<void>;background:boolean};
export class UsageService {
  readonly inbox:ObserverInbox<ReceivedBatch>;
  readonly store:UsageStore;readonly reader:ProviderReader;
  private highPending:QueueEntry[]=[];private lowPending:QueueEntry[]=[];private activeQueue:Promise<void>|null=null;private drainWaiters:Array<()=>void>=[];
  private inflight=new Map<string,Promise<any>>();private retry=new Map<string,number>();private timer:ReturnType<typeof setTimeout>|undefined;private closed=false;private error='';private sequence=0;
  private listeners=new Set<()=>void>();
  private pendingSessions=new Set<string>();
  private pricingReady?:Promise<void>;
  private scheduledRefresh?:Promise<void>;
  constructor(root:string,ctx:any={},options:{fetch?:typeof fetch}={}){this.store=new UsageStore(root);this.inbox=new ObserverInbox(join(root,'observer-inbox'));this.reader=new ProviderReader(ctx,options.fetch);}
  private syncPendingSessions(meta:UsageMeta){
    this.pendingSessions.clear();
    for(const e of meta.events)if(e.pending&&!e.resolved&&e.sessionId)this.pendingSessions.add(e.sessionId);
  }
  hasPendingNotification(sessionId:string){return this.pendingSessions.has(sessionId);}
  private ensurePrices(){return this.pricingReady??=this.enqueue(()=>this.store.run(async(meta,load,controls)=>{
    this.syncPendingSessions(meta);
    if(meta.pricingVersion===pricingVersion(meta))controls.cancelWrite();
    else await repairPrices(meta,load);
  },true),{notify:false}).catch(error=>{this.pricingReady=undefined;throw error;});}
  private pumpQueue(){
    if(this.activeQueue)return;
    const loop=async()=>{
      while(this.highPending.length||this.lowPending.length){
        const next=(this.highPending.shift()||this.lowPending.shift())!;
        await next.run();
      }
    };
    this.activeQueue=loop().finally(()=>{
      this.activeQueue=null;
      if(this.highPending.length||this.lowPending.length){this.pumpQueue();return;}
      const waiters=this.drainWaiters.splice(0);for(const resolve of waiters)resolve();
    });
  }
  private enqueue<T>(fn:(notifyListeners:(changed?:boolean)=>void)=>Promise<T>,options:{background?:boolean;notify?:boolean}={}):Promise<T>{
    return new Promise<T>((resolve,reject)=>{
      let shouldNotify=options.notify!==false;
      const entry:QueueEntry={
        background:Boolean(options.background),
        run:async()=>{
          try{
            const value=await fn((changed=true)=>{shouldNotify=changed;});
            if(shouldNotify)for(const listener of this.listeners)try{listener();}catch{}
            resolve(value);
          }catch(e:any){
            this.error=e.message||'统计服务暂不可用';
            reject(e);
          }
        },
      };
      if(entry.background)this.lowPending.push(entry);else this.highPending.push(entry);
      this.pumpQueue();
    });
  }
  subscribe(listener:()=>void){this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};}
  async flush(){
    if(!this.activeQueue&&!this.highPending.length&&!this.lowPending.length)return;
    await new Promise<void>(resolve=>this.drainWaiters.push(resolve));
  }
  private observerErrors=new Map<string,string>();
  observerError(id:string,message?:string){if(message)this.observerErrors.set(id,message);else this.observerErrors.delete(id);}
  get statusError(){return this.error||[...new Set(this.observerErrors.values())].join('；');}
  start(){
    if(this.timer||this.closed)return;
    void this.prepareBuiltins().catch(error=>this.observerError('assets',error.message));
    const tick=()=>{
      this.scheduledRefresh=Promise.all([this.ensurePrices(),this.refresh()]).then(()=>{},error=>{this.error=error.message;}).finally(()=>{
        if(!this.closed){this.timer=setTimeout(tick,60000);this.timer.unref?.();}
      });
    };
    this.timer=setTimeout(tick,2000);this.timer.unref?.();
  }
  async close(){
    this.closed=true;clearTimeout(this.timer);
    // A scheduled refresh can still be resolving source configuration before
    // it registers provider tasks. Join that refresh before tearing down.
    await this.scheduledRefresh;
    await this.builtinFiles;
    await Promise.allSettled([...this.inflight.values()]);
    await this.flush();
  }
  async ingest(sessionId:string,events:any[],source='dsh',inherited=0,live=false,options:{background?:boolean}={}){
    if(!events.length)return;
    await this.ensurePrices();
    return this.enqueue(notifyListeners=>this.store.run(async(meta,load,controls)=>{
      const result=await foldUsage(meta,load,sessionId,events,source,inherited,live);
      this.syncPendingSessions(meta);
      if(!result.changed)controls.cancelWrite();
      notifyListeners(result.notify);
      this.error='';
    },true),{background:Boolean(options.background)&&!live});
  }
  // Read one ledger baseline for a bounded directory page. Legacy streams need
  // their normal per-session claim before they can choose a starting cursor.
  historyCursors(ids:string[],source:string){
    return this.store.run(meta=>new Map(ids.map(id=>[id,
      source.startsWith('dsh:')&&meta.cursors[cursorKey('dsh',id)]?null:meta.cursors[cursorKey(source,id)]?.seq??-1])));
  }
  async ingestHistory(batch:ReceivedBatch[],stillCold:(id:string)=>boolean){
    if(!batch.length)return new Set<string>();
    await this.ensurePrices();
    return this.enqueue(notifyListeners=>this.store.run(async(meta,load,controls)=>{
      let changed=false,notify=false;
      const consumed=new Set<string>(),days=new Set<string>();
      for(const entry of batch){
        if(!stillCold(entry.sessionId))continue;
        const source=ledgerSource(meta,entry.source,entry.sessionId);
        const events=contiguous(entry,meta.cursors[cursorKey(source,entry.sessionId)]?.seq??-1);
        const result=await foldUsage(meta,load,entry.sessionId,events,entry.source,entry.inherited,false,days);
        changed||=result.changed;notify||=result.notify;
        const high=entry.events.at(-1)?.seq??-1;
        if((meta.cursors[cursorKey(source,entry.sessionId)]?.seq??-1)>=high)consumed.add(entry.sessionId);
      }
      for(const day of days)meta.summaries[day]=summarize((await load(day)).records);
      if(!changed)controls.cancelWrite();
      notifyListeners(notify);
      return consumed;
    },true),{background:true});
  }
  private overlay?: () => ReceivedBatch[];
  private drainObserver?: (id?:string) => Promise<void>;
  sessionSource = 'dsh';
  attachObserver(snapshot:NonNullable<UsageService['overlay']>, drain:(id?:string)=>Promise<void>, source:string) {
    this.overlay=snapshot; this.drainObserver=drain; this.sessionSource=source;
  }
  async drain(id?:string) { await this.drainObserver?.(id); await this.flush(); }
  observed() { for(const listener of this.listeners) { try { listener(); } catch {} } }
  async initialize() { await this.ensurePrices(); await this.prepareBuiltins(); }
  async recoverInbox() {
    await this.inbox.recoverPrefixes();
    const segments=await this.inbox.list();
    const batches=await Promise.all(segments.map(name=>this.inbox.read(name)));
    const streams=orderedStreams(batches.flatMap(segment=>segment?.frames??[]));
    const committed=new Map<string,number>();
    for(const [key,stream] of streams){
      const cursor=await this.claimObserverCursor(stream.sessionId,stream.source);
      const events=contiguous(stream,cursor);
      if(events.length)await this.ingest(stream.sessionId,events,stream.source,stream.inherited,true);
      committed.set(key,events.at(-1)?.seq??cursor);
    }
    for(const segment of batches)if(segment&&segment.frames.every(batch=>
      batch.events.at(-1).seq<=(committed.get(cursorKey(batch.source,batch.sessionId))??-1)
    ))await this.inbox.retire(segment.name);
  }
  private async view<T>(read:(meta:UsageMeta,load:LoadUsageDay)=>Promise<T>|T) {
    // Pin H before reading C. Entries acknowledged during the read remain
    // reachable by this view, and the captured cursor suppresses duplicates.
    const tail=this.overlay?.()||[];
    const segments=await this.inbox.list();
    for(const name of segments){const batch=await this.inbox.read(name);if(batch)tail.push(...batch.frames);}
    const streams=orderedStreams(tail);
    return this.store.run(async(meta,load)=>{
      for(const entry of streams.values()) {
        const cursor=meta.cursors[cursorKey(ledgerSource(meta,entry.source,entry.sessionId),entry.sessionId)];
        const events=contiguous(entry,cursor?.seq??-1);
        if(events.length) await foldUsage(meta,load,entry.sessionId,events,entry.source,entry.inherited,true);
      }
      return read(meta,load);
    });
  }
  async configuration(){return this.view(meta=>({revision:meta.configRevision||0,settings:clone(meta.settings),sources:clone(meta.sources),prices:clone(meta.prices),builtinPrices:builtinPrices(),observedModels:[...new Map(Object.values(meta.summaries).flatMap(s=>Object.entries(s.models||{}))).values()].map((m:any)=>({provider:m.provider,model:m.model})),templates:sourceTemplates(),assets:clone(allAssets(meta)),error:this.statusError,root:this.store.root}));}
  async configure(args:UsageRow){await this.ensurePrices();return this.enqueue(()=>this.store.run(async(meta,load)=>{
    if(args.expectedRevision!==(meta.configRevision||0))usageError('配置已在其他窗口更新，请重新读取后再保存','CONFLICT');
    if(args.settings){validateCompanionSettings(args.settings);meta.settings=clone(args.settings);}
    if(args.sources){if(!Array.isArray(args.sources)||args.sources.length>60)usageError('数据源过多');const ids=new Set();for(const s of args.sources){validateSource(s);if(ids.has(s.id))usageError('数据源 ID 重复');ids.add(s.id);const before=meta.sources.find(old=>old.id===s.id);if(s.limit){const period=s.limit.reset==='day'?usageDay():s.limit.reset==='month'?usageDay().slice(0,7):'';const changed=!before?.limit||['total','used','reset','automatic'].some(k=>(before.limit as any)[k]!==s.limit[k]);if(changed){s.limit.baseline=meta.days.filter(d=>!period||d.startsWith(period)).reduce((n,d)=>n+(meta.summaries[d]?.sources?.[s.id]?.tokens||0),0);s.limit.period=period;}else if(before?.limit){s.limit.baseline=before.limit.baseline;s.limit.period=before.limit.period;}}}meta.sources=clone(args.sources);}
    if(args.prices){if(!Array.isArray(args.prices)||args.prices.length>300)usageError('价格规则过多');const ids=new Set(),routes=new Set();for(const p of args.prices){validatePrice(p);const route=JSON.stringify([p.provider.trim().toLowerCase(),p.model.trim().toLowerCase(),p.effectiveFrom||0]);if(ids.has(p.id)||routes.has(route))usageError('同一厂商、模型和生效时间的价格重复');ids.add(p.id);routes.add(route);}meta.prices=clone(args.prices).map((p:any)=>({...p,revision:(meta.configRevision||0)+1}));}
    meta.configRevision=(meta.configRevision||0)+1;if(args.prices)await repairPrices(meta,load);this.retry.clear();return {revision:meta.configRevision};
  },true));}
  async report(args: UsageRow = {}) {
    return this.view(async (meta, load) => {
      const report = await readUsageReport(meta, load, args);
      return {...report, error: this.statusError, revision: meta.revision};
    });
  }
  async refresh(force=false,id?:string){
    const sources=await this.store.run(m=>m.sources.filter(s=>s.enabled&&(!id||s.id===id)));
    return Promise.all(sources.map(source=>{
      if(this.inflight.has(source.id))return this.inflight.get(source.id)!;
      if(!force&&(this.retry.get(source.id)||0)>Date.now())return Promise.resolve(null);
      const task=(async()=>{
        try{
          if(source.template==='codex'){const previous=await this.store.run(m=>(m as any).codexFiles?.[source.id]||{}),scan=await scanCodex(source.codexRoot,previous);for(const session of scan.sessions){if(this.closed)break;await this.ingest(session.id,session.events,source.id,0,false,{background:true});}await this.enqueue(()=>this.store.run(m=>{((m as any).codexFiles??={})[source.id]=scan.files;const latest=Object.values(scan.files).map((f:any)=>f.windows).filter(w=>w?.items?.length).sort((a,b)=>b.at-a.at)[0];m.balances[source.id]={kind:'codex',at:Date.now(),sessions:Object.keys(scan.files).length,windows:latest?.items||[],windowsAt:latest?.at};},true),{background:!force});this.retry.set(source.id,Date.now()+60000);return {sessions:scan.sessions.length};}
          const snapshot=await this.reader.read(source);
          await this.enqueue(()=>this.store.run(meta=>{
            // An in-flight response to a deleted/changed source must not revive it.
            if(!meta.sources.some(s=>s.enabled&&JSON.stringify(s)===JSON.stringify(source)))return;
            meta.balances[source.id]={...snapshot,error:null};if(snapshot.balance!==undefined&&snapshot.scope){const ledger=meta.balanceBooks[source.id]??={};observeBalance(ledger,snapshot);}
            const threshold=source.lowBalance??meta.settings.lowBalance;
            if(snapshot.balance!==undefined&&snapshot.balance<Number(threshold)&&Number(threshold)>0)notify(meta,{id:`low:${source.id}:${usageDay()}`,kind:'balance',sessionId:'',time:Date.now(),text:source.name+' 余额低于 '+threshold+' '+source.currency+'。',pending:false});
            this.syncPendingSessions(meta);
          },true),{background:!force});this.retry.set(source.id,Date.now()+60000);return snapshot;
        }catch(e:any){const message=e.code==='PROVIDER_FAILED'||e.code==='CREDENTIAL_REQUIRED'||e.code==='INVALID_INPUT'?e.message:'连接失败，请检查网络与接口配置';await this.enqueue(()=>this.store.run(m=>{if(m.sources.some(s=>s.id===source.id))m.balances[source.id]={...m.balances[source.id],error:message,attemptAt:Date.now()};},true),{background:!force});this.retry.set(source.id,Date.now()+120000);return {error:message};}
      })().finally(()=>this.inflight.delete(source.id));this.inflight.set(source.id,task);return task;
    }));
  }
  private selections=new Map<string,{cycle:string;index:number}>();
  private choose(id:string,cycle:string,count:number,weights?:number[]){
    const old=this.selections.get(id);if(old?.cycle===cycle)return old.index;
    let indices=Array.from({length:count},(_,i)=>i).filter(i=>!weights||weights[i]>0);
    if(indices.length>1&&old)indices=indices.filter(i=>i!==old.index);if(!indices.length)indices=[0];
    let pick=Math.random()*indices.reduce((n,i)=>n+(weights?.[i]??1),0),index=indices.find(i=>(pick-=weights?.[i]??1)<0)??indices[0];
    if(this.selections.size>500)this.selections.clear();this.selections.set(id,{cycle,index});return index;
  }
  private builtinFiles?:Promise<void>;
  private prepareBuiltins(){
    return this.builtinFiles??=this.enqueue(async()=>{
      const directory=join(this.store.root,'assets');
      await mkdir(directory,{recursive:true,mode:0o700});
      for(const {asset,data} of builtinUsageAssets){
        const path=join(directory,asset.file);
        const previous=await readFile(path).catch(error=>{if(error.code!=='ENOENT')throw error;});
        if(previous?.equals(data))continue;
        const stage=join(directory,'.builtin-'+randomUUID());
        try{
          await writeFile(stage,data,{flag:'wx',mode:0o600,flush:true});
          await rename(stage,path);
        }finally{await unlink(stage).catch(error=>{if(error.code!=='ENOENT')throw error;});}
      }
    },{background:true,notify:false}).catch(error=>{this.builtinFiles=undefined;throw error;});
  }
  async presentation(args:UsageRow={}){
    const snapshot=await this.view(async(meta,load)=>{
      const reportResult=await readUsageReport(meta,load,{});
      const report={...reportResult,error:this.statusError,revision:meta.revision};
      const turn=meta.turns?.[cursorKey(ledgerSource(meta,this.sessionSource,args.sessionId||''),args.sessionId||'')];
      return {meta:{...meta,assets:allAssets(meta)},report:{...report,turn:turn?{...summarize(turn.records),title:turn.title}:{}}};
    });
    return compilePresentation(snapshot.meta,snapshot.report,{...args,select:(id:string,cycle:string,count:number,weights?:number[])=>this.choose((args.sessionId||'')+':'+id,cycle,count,weights)},++this.sequence,this.store.root);
  }
  async asset(args:UsageRow){
    if(args.action==='read')return this.store.run(async m=>{const a=allAssets(m).find(a=>a.id===args.id);if(!a)return usageError('素材不存在','NOT_FOUND');const builtin=builtinUsageAssets.find(row=>row.asset.id===a.id);return {...a,data:(builtin?.data||await readFile(join(this.store.root,'assets',a.file))).toString('base64')};});
    return this.enqueue(()=>this.store.run(async meta=>{
      if(args.expectedRevision!==(meta.configRevision||0))usageError('素材库已变化，请刷新','CONFLICT');
      if(args.action==='delete'){if(builtinUsageAssets.some(a=>a.asset.id===args.id))usageError('内置音效保留，可在提醒设置中关闭');const a=meta.assets.find(a=>a.id===args.id);if(!a)return usageError('素材不存在');if(JSON.stringify(meta.settings).includes(a.id))usageError('此素材正在使用，请先移除气泡、角色或音效引用');meta.assets=meta.assets.filter(item=>item.id!==args.id);}
      else{
        const {asset,data}=companionAsset(args);
        await mkdir(join(this.store.root,'assets'),{recursive:true,mode:0o700});await writeFile(join(this.store.root,'assets',asset.file),data,{mode:0o600});if(!meta.assets.some(a=>a.id===asset.id))meta.assets.push(asset);
      }meta.configRevision=(meta.configRevision||0)+1;return {revision:meta.configRevision,assets:clone(meta.assets)};
    },true));
  }
  async dispatch(action:string,args:UsageRow={}){
    if(action==='usage.config')return this.configuration();if(action==='usage.configure')return this.configure(args);if(action==='usage.report')return this.report(args);if(action==='usage.refresh')return this.refresh(true,args.id);if(action==='usage.presentation')return this.presentation(args);if(action==='usage.asset')return this.asset(args);
    if(action==='usage.probe'){const source=await this.store.run(m=>m.sources.find(s=>s.id===args.id));if(!source)usageError('来源不存在');return this.reader.read(source!,true);}
    if(action==='usage.reconcile')return this.enqueue(()=>this.store.run(m=>{const ledger=m.balanceBooks[args.id];if(!ledger)usageError('此来源没有余额记录');return reconcileBalance(ledger,args);},true));
    if(action==='usage.ack'||action==='usage.delivered'){
      // The pet can see a live alert before the writer has installed it. Acknowledge
      // the originating stream after its commit so the next projection cannot resurrect it.
      const pending=await this.view(m=>m.events.find(e=>e.id===args.id));
      if(pending?.sessionId&&this.drainObserver)await this.drainObserver(pending.sessionId);
      return this.enqueue(()=>this.store.run(m=>{const e=m.events.find(e=>e.id===args.id);if(e){if(action==='usage.ack'){e.resolved=true;e.pending=false;}else e.deliveredAt??=Date.now();}this.syncPendingSessions(m);return {ok:true};},true));
    }
    if(action==='usage.export')return this.view(async(m,load)=>({kind:'cuigengji-usage',version:1,meta:m,pages:await Promise.all(m.days.map(async day=>({day,...await load(day)}))),assets:await Promise.all(allAssets(m).map(async a=>({...a,data:(builtinUsageAssets.find(row=>row.asset.id===a.id)?.data||await readFile(join(this.store.root,'assets',a.file))).toString('base64')})))}));
    if(action==='usage.importPreview'||action==='usage.import'){
      const input=readUsageImport(args.input);
      if(action==='usage.importPreview')return this.view(async(_meta,load)=>{
        let duplicates=0;for(const r of input.records)if((await load(usageDay(r.time))).records[r.id])duplicates++;
        return {...input,records:undefined,native:undefined,count:input.records.length-duplicates,duplicates};
      });
      return this.enqueue(()=>this.store.run(async(meta,load)=>{
        let duplicates=0;for(const r of input.records)if((await load(usageDay(r.time))).records[r.id])duplicates++;
        if(args.expectedDigest!==input.digest)usageError('导入内容已变化，请重新预览','CONFLICT');
        for(const r of input.records){const day=usageDay(r.time),page=await load(day);if(!page.records[r.id])page.records[r.id]=r;if(!meta.days.includes(day))meta.days.push(day);}
        for(const day of new Set(input.records.map(r=>usageDay(r.time))))meta.summaries[day]=summarize((await load(day)).records);
        if(input.native){
          const backup=input.native;
          for(const source of backup.sources){if(!meta.sources.some(s=>s.id===source.id)){meta.sources.push({...clone(source),enabled:false});if(backup.balanceBooks[source.id])meta.balanceBooks[source.id]=clone(backup.balanceBooks[source.id]);}}
          for(const a of backup.assets){
            const {asset,data}=companionAsset(a);
            await mkdir(join(this.store.root,'assets'),{recursive:true,mode:0o700});await writeFile(join(this.store.root,'assets',asset.file),data,{mode:0o600});if(!meta.assets.some(row=>row.id===asset.id))meta.assets.push(asset);
          }
          if(args.restoreConfiguration){meta.settings=clone(backup.settings);meta.prices=clone(backup.prices);meta.sources=clone(backup.sources);}
          for(const [id,book] of Object.entries(backup.balanceBooks))if(!meta.balanceBooks[id])meta.balanceBooks[id]=clone(book);
          meta.configRevision=(meta.configRevision||0)+1;
        }
        const legacyId='whale-'+input.digest;
        if(args.input.accounting||args.input.history){meta.balanceBooks[legacyId]={accounting:clone(args.input.accounting),history:clone(args.input.history||{}),events:[]};if(!meta.sources.some(s=>s.id===legacyId))meta.sources.push({id:legacyId,name:'小鲸鱼历史账本',template:'custom',enabled:false,keyRef:'',currency:'CNY'});}
        meta.days.sort();await repairPrices(meta,load);if(!meta.imported.includes(input.digest))meta.imported.push(input.digest);
        return {count:input.records.length-duplicates,duplicates};
      },action==='usage.import'));
    }
    usageError('无效的记账操作');
  }
  async claimObserverCursor(sessionId:string,source:string) {
    const legacy=cursorKey('dsh',sessionId);
    const inspect=(m:UsageMeta)=>source.startsWith('dsh:')&&m.cursors[legacy]&&!m.legacySessionOrigins?.[legacy];
    if(await this.store.run(inspect))await this.enqueue(()=>this.store.run((m,_load,controls)=>{
      if(inspect(m))ledgerSource(m,source,sessionId);else controls.cancelWrite();
    },true),{notify:false});
    return this.store.run(m=>{
      this.syncPendingSessions(m);
      return m.cursors[cursorKey(ledgerSource(m,source,sessionId),sessionId)]?.seq??-1;
    });
  }
  async cursor(sessionId:string,source='dsh'){return this.store.run(m=>m.cursors[cursorKey(ledgerSource(m,source,sessionId),sessionId)]?.seq??-1);}
  async notification(event:CompanionEvent){return this.enqueue(()=>this.store.run(m=>{notify(m,event);this.syncPendingSessions(m);},true));}
  async resolveNotification(id:string){return this.enqueue(()=>this.store.run(m=>{const e=m.events.find(e=>e.id===id);if(e){e.pending=false;e.resolved=true;}this.syncPendingSessions(m);},true));}
}
