import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const semver=require('semver') as {valid(v:string):string|null;gt(a:string,b:string):boolean;satisfies(v:string,range:string,options:{includePrerelease:true}):boolean};
const {version:currentVersion,name}=require('../../../../package.json') as {name:string;version:string};
const mirror='https://registry.npmmirror.com',npm='https://registry.npmjs.org';
const github='https://api.github.com/repos/mistnest/dsh-cuigengji-plugin/releases';
const cdn='https://cdn.jsdelivr.net/npm/'+name+'@';
const publicSources=[mirror,npm];
const labels:Record<string,string>={[mirror]:'npmmirror 镜像',[npm]:'npm 官方源',github:'GitHub Releases',host:'DSH 配置源',cdn:'jsDelivr'};
type Row=Record<string,any>;
type Channel='managed-registry'|'git'|'local-or-unmanaged';
type Attempt={source:string;label:string;ok:boolean;reason?:string};
type Candidate={targetVersion:string;compatible:boolean|null;source:string;label:string;requirement?:string};
export interface UpdateManager {
  listBundles(options?:{names:string[]}):Promise<Row[]>;
  registries?():Promise<{registry:string|null;resolved?:string|null;fallbackRegistries?:readonly string[]}>;
  listVersions(name:string,options?:{registry:string|null},signal?:AbortSignal):Promise<Row>;
  updateBundle(name:string,version:string,options:{registry?:string|null;requestId:string}):Promise<Row>;
  cancelInstall?(requestId:string):Promise<{status:string}>;
}
interface Options {
  manager?:UpdateManager;fetch?:typeof fetch;runtimeVersion?:string;
  profile?:{dir:string;installAnchor:string};
  isWriting:()=>boolean; release:()=>Promise<void>;resume?:()=>Promise<void>;
}
interface Job {
  requestId:string;targetVersion:string;sources:string[];attempts:Attempt[];logs:string[];
  status:'running'|'failed'|'cancelled'|'applied'|'restart-required';
  phase:string;index:number;reason?:string;retained?:boolean;cancelPending?:boolean;
}
function runtime(anchor?:string){
  const resolve=anchor?createRequire(anchor):require;
  for(const pkg of ['dsh-app-boot','dsh','dsh-base','dsh-tools']){
    try{
      const version=resolve('@deepseek-ai/'+pkg+'/package.json').version;
      if(semver.valid(version))return version as string;
    }catch{/* older profiles */}
  }
}
// Match app-boot's unmetRequirements. The manager also checks profile exemptions
// and the actual bundle manifest again before it changes the installation.
function compatibility(pkg:Row|undefined,host?:string):boolean|null{
  if(!pkg||typeof pkg!=='object'||Array.isArray(pkg)||!host||!semver.valid(host))return null;
  const matches=(range:unknown)=>typeof range==='string'&&range.trim()!==''&&semver.satisfies(host,range,{includePrerelease:true});
  for(const key of ['engines','peerDependencies']){
    if(!Object.hasOwn(pkg,key))continue;
    const fields=pkg[key];
    if(!fields||typeof fields!=='object'||Array.isArray(fields))return false;
    if(key==='engines'){
      if(Object.hasOwn(fields,'dsh'))return matches(fields.dsh);
    }else return Object.entries(fields).every(([key,range])=>typeof range==='string'&&
      (!/^@deepseek-ai\/dsh(?:-|$)/.test(key)||['workspace:*','workspace:^','workspace:~'].includes(range)||matches(range)));
  }
  return true;
}
const stable=(v:unknown):v is string=>typeof v==='string'&&/^\d+\.\d+\.\d+$/.test(v)&&semver.valid(v)===v;
const normalize=(s:unknown)=>typeof s==='string'?s.replace(/\/+$/,''):'';
const sourceOf=(raw:unknown)=>publicSources.find(s=>normalize(raw)===s)??'host';
const attempt=(source:string,reason?:string):Attempt=>({source,label:labels[source],ok:!reason,...(reason?{reason}:{})});
const reasons:Record<string,string>={
  network:'网络连接失败',timeout:'连接超时','not-found':'未找到软件包','no-matching-version':'未找到对应版本',
  'disk-full':'磁盘空间不足',permission:'没有安装权限','build-blocked':'宿主阻止了构建',
  'incompatible-version':'请先升级 DSH','not-updatable':'当前安装不支持更新',integrity:'软件包完整性验证失败',
  'pnpm-missing':'未找到 pnpm',cancelled:'已取消更新',unknown:'未能读取版本信息',
};
function failure(e:any){
  if(e?.name==='TimeoutError'||e?.name==='AbortError')return reasons.timeout;
  return reasons[e?.code]??(e?.status?'HTTP '+e.status:reasons.network);
}
function demand(ok:unknown,message:string):asserts ok{
  if(!ok)throw Object.assign(new Error(message),{code:'UPDATE_UNAVAILABLE'});
}
export function releaseSection(text:string,version:string){
  const lines=text.replaceAll('\r','').split('\n');
  const i=lines.findIndex(l=>/^##\s+(?:\[([^\]]+)\]|v?([\d.]+))(?=\s|$)/.exec(l)?.slice(1).includes(version));
  if(i<0)return null;
  const rest=lines.slice(i+1),end=rest.findIndex(l=>/^##\s/.test(l));
  return rest.slice(0,end<0?undefined:end).join('\n').trim().slice(0,3000)||null;
}
export function createUpdates(options:Options){
  const request=options.fetch??globalThis.fetch;
  let checked:(Candidate & {registry?:string|null;preferred:string})|undefined;
  // The plugin is disposed between remove and install. A replacement (including
  // a restored old version) must still see the pending operation and its result.
  const key=Symbol.for('dsh-cuigengji-plugin.updateJobs');
  const scope=globalThis as typeof globalThis & {[key]?:Map<string,Job>};
  const jobs=options.profile?.dir?(scope[key]??=new Map()):new Map<string,Job>();
  const profile=options.profile?.dir??'';
  const active=()=>jobs.get(profile);
  let pending:Promise<unknown>|undefined,checking:Promise<any>|undefined;
  async function channel(manager=options.manager):Promise<Channel>{
    if(!manager?.listBundles)return 'local-or-unmanaged';
    const bundle=(await manager.listBundles({names:[name]})).find(v=>v.name===name);
    if(bundle?.update==='git')return 'git';
    return bundle?.update==='registry'&&bundle.installed!==false&&!bundle.readOnlyReason&&
      typeof manager.listVersions==='function'&&typeof manager.updateBundle==='function'?'managed-registry':'local-or-unmanaged';
  }
  async function get(url:string,ms:number,markdown=false){
    const response=await request(url,{signal:AbortSignal.timeout(ms),redirect:'error',headers:{
      accept:markdown?'text/plain':'application/json','user-agent':name+'/'+currentVersion}});
    if(!response.ok)throw Object.assign(new Error(),{status:response.status});
    return markdown?response.text():response.json();
  }
  async function check(){
    const manager=options.manager;
    const mode=await channel(manager).catch(()=>'local-or-unmanaged' as const);
    let preferred='host',selectedRegistry:string|null|undefined;
    const attempts:Attempt[]=[];
    const finish=(candidate?:Candidate)=>{
      checked=candidate&&{...candidate,registry:selectedRegistry,preferred};
      return {channel:mode,currentVersion,attempts,status:candidate?'available':attempts.some(a=>a.ok)?'latest':'error',...candidate};
    };
    if(mode==='managed-registry'&&manager){
      const config=await Promise.resolve().then(()=>manager.registries?.()).catch(()=>undefined);
      preferred=sourceOf(config?.registry??config?.resolved);
      const seen=new Set<string>();
      for(const override of [undefined,...publicSources]){
        if(override&&seen.has(override))continue;
        const src=override??preferred;
        seen.add(src);
        try{
          // rc.4 bounds each pnpm view (20s by default). A listing can require
          // multiple registries followed by multiple version metadata requests.
          const list=await manager.listVersions(name,override?{registry:override}:undefined);
          for(const tried of list.attempts??[]){
            const via=sourceOf(tried.registry??src);
            seen.add(via);
            if(tried.problem)attempts.push(attempt(via,reasons[tried.problem]??reasons.unknown));
          }
          if(list.status!=='listed'||!Array.isArray(list.versions)){
            if(!list.attempts?.length)attempts.push(attempt(src,reasons[list.problem]??reasons.unknown));
            if(list.problem==='not-updatable')return finish();
            continue;
          }
          const source=sourceOf(list.registry??src);
          if(!override&&preferred==='host'&&!config&&source!=='host')preferred=source;
          seen.add(source);attempts.push(attempt(source));
          const latest=list.versions.find((v:Row)=>v.tags?.includes('latest')&&v.bundle!==false&&!v.prerelease&&stable(v.version));
          if(latest&&semver.gt(latest.version,currentVersion)){
            selectedRegistry=list.registry;
            return finish({source,label:labels[source],targetVersion:latest.version,compatible:!latest.incompatible,
              requirement:latest.incompatible?.requirements?.['engines.dsh']});
          }
        }catch(e){attempts.push(attempt(src,failure(e)))}
      }
      if(attempts.some(v=>v.ok))return finish();
    }
    for(const source of [...publicSources,'github']){
      try{
        const gh=source==='github';
        const body=await get(gh?github+'/latest':source+'/'+name,5000);
        const v=gh?body.tag_name?.replace(/^v/,''):body['dist-tags']?.latest;
        if(!stable(v)||body.prerelease||body.draft){attempts.push(attempt(source,'没有可用的正式版'));continue}
        // A lagging mirror must not suppress the official registry's latest tag.
        if(!semver.gt(v,currentVersion)){
          attempts.push(attempt(source));
          if(source===mirror)continue;
          return finish();
        }
        let pkg=gh?undefined:body.versions?.[v];
        if(!gh&&!pkg){attempts.push(attempt(source,'缺少版本信息'));continue}
        if(gh){
          const exact=await get(cdn+v+'/package.json',5000).catch(()=>null);
          if(exact?.name===name&&exact.version===v)pkg=exact;
        }
        const compatible=compatibility(pkg,options.runtimeVersion??runtime(options.profile?.installAnchor));
        const range=pkg?.engines?.dsh;
        attempts.push(attempt(source));
        return finish({source,label:labels[source],targetVersion:v,compatible,requirement:range});
      }catch(e){attempts.push(attempt(source,failure(e)))}
    }
    return finish();
  }
  async function notes(v:string){
    demand(stable(v)&&semver.gt(v,currentVersion),'版本号无效');
    const attempts:Attempt[]=[];
    for(const [source,url] of [['cdn',cdn+v+'/docs/CHANGELOG.md'],['cdn',cdn+v+'/CHANGELOG.md'],['github',github+'/tags/v'+v]]){
      try{
        const body=await get(url,4000,source!=='github');
        const summary=source==='github'?body.body?.trim().slice(0,3000):releaseSection(body,v);
        if(summary)return {notes:summary,attempts:[...attempts,attempt(source)]};
        attempts.push(attempt(source,'暂无本版说明'));
      }catch(e){attempts.push(attempt(source,failure(e)))}
    }
    return {notes:null,attempts};
  }
  function log(task:Job,line:string){
    task.logs.push(line.slice(0,240));task.logs=task.logs.slice(-40);
  }
  function event(type:string,data:Row){
    const job=active();
    if(!job||job.status!=='running'||job.requestId!==data.requestId)return;
    if(type==='install-log'){
      for(const line of String(data.text??'').split(/[\r\n]+/).filter(Boolean).slice(-40)){
        log(job,line.replace(/https?:\/\/\S+|(?:token|password|authorization)\s*[:=].*/gi,'…'));
      }
    }else if(data.step||data.phase){
      job.phase=data.step??data.phase;
      const steps:Record<string,string>={checking:'检查兼容性',removing:'准备切换',installing:'下载安装',restoring:'恢复原版本',cancelling:'正在取消',applying:'应用生效'};
      if(steps[job.phase])log(job,steps[job.phase]);
    }
  }
  async function run(task:Job,manager:UpdateManager,queue:string[],registry?:string|null){
    try{
      if(options.isWriting())throw new Error('AI 正在写入作品，请等待本轮完成后再更新');
      await options.release();
      for(const [i,src] of queue.entries()){
        if(task.cancelPending){task.status='cancelled';return}
        if(options.isWriting())throw new Error('AI 正在写入作品，请等待本轮完成后再更新');
        task.index=i;task.phase='installing';
        log(task,(i?'正在切换备用源':'正在连接')+' · '+labels[src]);
        let response:Row;
        try{
          const requested=i===0&&registry!==undefined?registry:src==='host'?undefined:src;
          response=await manager.updateBundle(name,task.targetVersion,{requestId:task.requestId,...(requested===undefined?{}:{registry:requested})});
        }catch(e:any){
          const network=['ECONNRESET','ENOTFOUND','ETIMEDOUT','EAI_AGAIN','network','timeout'].includes(e?.code)||e?.name==='TimeoutError';
          response={result:{application:'failed',packageResult:{kind:network?'network':e?.code??'unknown'}}};
          if(!network)task.retained=false;
        }
        const result=response.result??response;
        if(['applied','restart-required'].includes(result.application)){
          if((response.to&&response.to!==task.targetVersion)||(result.version&&result.version!==task.targetVersion)){
            task.retained=false;task.reason='宿主返回的版本与目标不一致，请在 DSH 插件管理中核对';
            task.attempts.push(attempt(src,task.reason));break;
          }
          delete task.reason;task.attempts.push(attempt(src));task.status=result.application;task.phase='applying';return;
        }
        const restored=!response.restore||['applied','restart-required'].includes(response.restore.application);
        if(!restored){
          task.retained=false;task.reason='宿主未能恢复原版本，请在 DSH 插件管理中核对安装状态';
          task.attempts.push(attempt(src,task.reason));break;
        }
        if(result.application==='cancelled'){task.status='cancelled';return}
        // rc.4 collapses view failures into operation-error without a packageResult.
        const preflight=response.step==='check'&&result.error?.code==='operation-error'&&result.changed===false&&
          /timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ERR_PNPM_(?:FETCH_(?:404|5\d\d)|NO_MATCHING_VERSION)|network/i.test(result.error.diagnostic??'');
        const kind=result.error?.code==='incompatible-version'||result.packageResult?.incompatible?.length
          ?'incompatible-version':result.packageResult?.kind??result.error?.code;
        const blocked=['incompatible-version','disk-full','permission','build-blocked','integrity','unsupported-platform','pnpm-missing'].includes(kind);
        const retry=!blocked&&(preflight||result.failedAt==='registry'||['network','timeout','not-found','no-matching-version'].includes(kind));
        task.reason=reasons[kind]??'宿主未完成安装';
        task.attempts.push(attempt(src,task.reason));log(task,labels[src]+' · '+task.reason);
        if(task.cancelPending){task.status='cancelled';return}
        if(!retry||response.step==='remove'||task.retained===false)break;
      }
      task.status='failed';
    }catch(e){
      task.status='failed';task.reason=e instanceof Error?e.message:'未能准备更新';
    }finally{
      if(task.status!=='applied')await options.resume?.().catch(()=>log(task,'请重启 DSH 恢复外部连接'));
    }
  }
  async function start(v:string){
    const manager=options.manager;
    demand(!options.isWriting(),'AI 正在写入作品，请等待本轮完成后再更新');
    demand(manager&&stable(v)&&semver.gt(v,currentVersion),'请先检查可用的正式版本');
    // Re-validate a cached workbench notification after host restart.
    if(!checked)await dispatch('updates.check');
    demand(checked?.targetVersion===v,'请重新检查可用的正式版本');
    demand(checked.compatible,checked.compatible===null?'兼容性待确认，请重新检查版本':'当前 DSH 与此版本不兼容，请先升级 DSH');
    const candidate=checked;
    const {registry,preferred}=candidate;
    demand(await channel(manager)==='managed-registry','仅支持更新由 DSH 托管的 npm 安装');
    demand(!options.isWriting(),'AI 正在写入作品，请等待本轮完成后再更新');
    const queue=[...new Set([candidate.source,preferred,...publicSources])].filter(s=>s==='host'||publicSources.includes(s));
    const task:Job={requestId:randomUUID(),targetVersion:v,sources:queue.map(s=>labels[s]),attempts:[],logs:['检查兼容性'],status:'running',phase:'checking',index:0,retained:true};
    jobs.set(profile,task);
    setTimeout(()=>void run(task,manager,queue,registry),0);
    return {started:true,...structuredClone(task)};
  }
  async function dispatch(action:string,args:Row={}):Promise<any>{
    const job=active();
    if(action==='updates.check'){
      checking??=check().finally(()=>{checking=undefined});
      return checking;
    }
    if(action==='updates.notes')return notes(args.targetVersion);
    if(action==='updates.status')return {currentVersion,job:job?structuredClone(job):null,
      channel:job?'managed-registry':await channel().catch(()=>'local-or-unmanaged')};
    if(action==='updates.apply'){
      if(job&&(job.status==='running'||job.status==='restart-required'||job.status==='applied'&&job.targetVersion!==currentVersion))return {started:false,...structuredClone(job)};
      pending??=start(args.targetVersion).finally(()=>{pending=undefined});
      return pending;
    }
    if(action==='updates.cancel'){
      demand(job?.status==='running'&&args.requestId===job.requestId,'没有对应的更新任务');
      const cancelling=job;
      const manager=options.manager;
      cancelling.cancelPending=true;
      if(manager?.cancelInstall){
        try{
          const cancelled=await manager.cancelInstall(job.requestId);
          if(cancelled.status!=='cancelled')cancelling.cancelPending=false;
        }catch(error){cancelling.cancelPending=false;throw error}
      }
      return structuredClone(job);
    }
    throw new Error('未知更新操作');
  }
  return {dispatch,event};
}
