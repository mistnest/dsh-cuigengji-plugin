import React,{useCallback,useEffect,useRef,useState} from 'react';
import manifest from '../../../../../../package.json' with {type:'json'};
import {hasUnsavedDrafts} from '../state.ts';
import type {FeatureCall} from '../workspace-state.ts';
import {SettingsGroup,SettingsRow} from './SettingsRow.tsx';

type Check={source?:string;channel:string;currentVersion:string;status:string;targetVersion?:string;compatible?:boolean|null};
type Job={requestId:string;status:string;targetVersion:string;phase:string;reason?:string;retained?:boolean;cancelPending?:boolean};
const key='cuigengji:updates:';
const current=manifest.version;
const day=86400000;
function read(k:string){try{return localStorage.getItem(key+k)}catch{return null}}
function save(k:string,v:string){try{localStorage.setItem(key+k,v)}catch{/* optional preferences */}}
function cached(){
  try{
    const data=JSON.parse(read('result')||'null');
    return data?.currentVersion===current&&Date.now()-data.at<day?data:null;
  }catch{return null}
}
function resumeJob():Job|null{
  try{
    const data=JSON.parse(sessionStorage.getItem(key+'install')||'null');
    return data&&Date.now()-data.at<30*60_000?data.job:null;
  }catch{return null}
}
function remember(job:Job|null){
  try{
    if(job)sessionStorage.setItem(key+'install',JSON.stringify({at:Date.now(),job}));
    else sessionStorage.removeItem(key+'install');
  }catch{/* polling still works within this page */}
}
export function clearUpdateSession(){remember(null)}
export function useUpdates(call:FeatureCall,confirm:(message:string)=>Promise<boolean>){
  const [auto,setAuto]=useState(()=>read('auto')!=='off');
  const [ignored,ignore]=useState(()=>read('ignore'));
  const [last,setLast]=useState(()=>Number(read('last'))||0);
  const [info,setInfo]=useState<Check|null>(()=>cached()?.info??null);
  const [channel,setChannel]=useState('');
  const [notes,setNotes]=useState<string|null|undefined>(()=>cached()?.notes??null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [job,setJob]=useState<Job|null>(resumeJob);
  const [reloading,setReloading]=useState(false);
  const checking=useRef(false),serial=useRef(0);
  const running=job?.status==='running';
  const installed=job?.status==='restart-required'||job?.status==='applied'&&job.targetVersion!==current;
  const target=info?.targetVersion;
  const dot=info?.status==='available'&&info.compatible&&target&&ignored!==target&&!installed?target:undefined;
  const check=useCallback(async(silent=false)=>{
    if(checking.current||running||installed)return;
    if(silent&&Date.now()-Number(read('last'))<day)return;
    checking.current=true;setBusy(true);setError('');setJob(null);
    const now=Date.now(),id=++serial.current;
    save('last',String(now));setLast(now);
    try{
      const result:Check=await call('updates.check');
      if(silent&&result.status==='error')return;
      setInfo(result);setChannel(result.channel);setNotes(undefined);
      const snapshot={at:now,currentVersion:current,info:result};
      save('result',JSON.stringify(snapshot));
      if(result.targetVersion){
        void call('updates.notes',{targetVersion:result.targetVersion}).then(r=>{
          if(id===serial.current){setNotes(r.notes??null);save('result',JSON.stringify({...snapshot,notes:r.notes??null}))}
        }).catch(()=>{if(id===serial.current)setNotes(null)});
      }
    }catch{if(!silent)setError(checkFailed)}
    finally{checking.current=false;setBusy(false)}
  },[call,running,installed]);
  useEffect(()=>{
    if(!auto||running||installed)return;
    const timer=setTimeout(()=>void check(true),6000);
    return ()=>clearTimeout(timer);
  },[auto,check,running,installed]);
  useEffect(()=>{
    if(!running||!job)return;
    let disposed=false,timer:ReturnType<typeof setTimeout>,lost=0,delay=500;
    const poll=async()=>{
      try{
        const r=await call('updates.status',{},AbortSignal.timeout(3500));
        if(disposed)return;
        // updates.status comes directly from the loaded module, independent of
        // the old workbench's library epoch and any in-progress library upgrade.
        if(r.currentVersion===job.targetVersion&&r.job?.status!=='running'){
          setJob({...job,status:'applied'});setReloading(false);remember(null);return;
        }
        if(r.job?.requestId===job.requestId&&r.job.status!=='applied'){
          lost=0;delay=500;setReloading(false);setJob(r.job);
          if(r.job.status!=='running'){remember(null);return}
        }else throw new Error('reloading');
      }catch{
        if(disposed)return;
        lost||=Date.now();setReloading(true);
        try{
          const report=await call('maintenance.status',{},AbortSignal.timeout(2500));
          if(disposed)return;
          if(report.pluginVersion===job.targetVersion&&report.status==='ready'){
            setJob({...job,status:'applied'});setReloading(false);remember(null);return;
          }
        }catch{/* the new RPC route may be registering */}
        // rc.4 allows 10 minutes of pnpm inactivity before it times out.
        if(Date.now()-lost>=12*60_000){
          remember(null);setReloading(false);setJob({...job,status:'uncertain'});return;
        }
        delay=Math.min(delay*1.5,3000);
      }
      if(!disposed)timer=setTimeout(poll,delay);
    };
    timer=setTimeout(poll,350);
    return ()=>{disposed=true;clearTimeout(timer)};
  },[running,job?.requestId,call]);
  async function apply(){
    if(!target||busy||running||installed)return;
    if(hasUnsavedDrafts()&&!await confirm('还有未保存的草稿。更新会重新加载工作台，建议先保存。仍要立即更新吗？'))return;
    setBusy(true);setError('');
    try{
      const task=await call('updates.apply',{targetVersion:target});
      setJob(task);if(task.status==='running')remember(task);
    }catch(e){setError((e as {code?:string}).code==='UPDATE_UNAVAILABLE'?(e as Error).message:'未能开始更新，请重新检查版本。')}
    finally{setBusy(false)}
  }
  async function cancel(){
    if(!job||!running)return;
    try{await call('updates.cancel',{requestId:job.requestId})}
    catch{setError('无法确认取消请求，正在核对安装状态。')}
  }
  const inspect=useCallback(()=>{
    if(running)return;
    void call('updates.status').then(r=>{
      setChannel(r.channel);
      if(r.job&&['running','restart-required'].includes(r.job.status)){
        setJob(r.job);if(r.job.status==='running')remember(r.job);
      }
    }).catch(()=>setChannel('local-or-unmanaged'));
  },[call,running]);
  return {auto,toggle:(v:boolean)=>{setAuto(v);save('auto',v?'on':'off')},last,ignored,
    ignore:(v:string)=>{ignore(v);save('ignore',v)},info,notes,channel,inspect,busy,error,job,running,installed,reloading,target,dot,check,apply,cancel};
}
export type UpdateState=ReturnType<typeof useUpdates>;
const checkFailed='暂时无法检查更新，请检查网络后重试。';

function versionDescription({job,running,reloading,info,last}:UpdateState){
  if(running&&job){
    if(reloading||job.phase==='applying')return '正在应用新版本…';
    return job.cancelPending?'正在取消更新…':'正在更新至 v'+job.targetVersion+'…';
  }
  if(job?.status==='restart-required')return 'v'+job.targetVersion+' 已安装完成，重启 DSH 后生效';
  if(job?.status==='applied')return '已更新至 v'+job.targetVersion;
  if(job?.status==='cancelled')return '已取消更新';
  if(job?.status==='uncertain')return '暂时无法确认更新结果，请重新打开工作台核对版本。';
  if(info?.status==='latest')return '已是最新版本';
  return last?'上次检查 '+new Date(last).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'尚未检查更新';
}

export function UpdatePanel({state:s}:{state:UpdateState}){
  const {channel,info,job,target}=s;
  const [copied,setCopied]=useState('');
  useEffect(s.inspect,[s.inspect]);
  const managed=channel==='managed-registry';
  const announcement='https://github.com/mistnest/dsh-cuigengji-plugin/releases/'+(target?'tag/v'+target:'latest');
  const command='npm pack dsh-cuigengji-plugin@'+(target&&/^\d+\.\d+\.\d+$/.test(target)?target:'latest');
  const notes=s.notes?.split('\n').map(line=>line.replace(/^[-*# ]+/,'').replaceAll('**','').trim()).filter(Boolean);
  const available=info?.status==='available'&&target&&!s.running&&!s.installed&&job?.status!=='failed'&&job?.status!=='uncertain';
  return <div className="software-update">
    <SettingsGroup title="版本">
      <SettingsRow title={'当前版本 v'+current} description={versionDescription(s)}>
        {s.running?<button disabled={job?.cancelPending||s.reloading} onClick={s.cancel}>取消</button>
          :job?.status==='applied'&&s.installed?<button className="primary" onClick={()=>window.location.reload()}>立即刷新</button>
          :!s.installed&&<button disabled={s.busy} onClick={()=>void s.check()}>检查更新</button>}
      </SettingsRow>
      {s.error||info?.status==='error'?<div className="update-detail" role="alert">{s.error||checkFailed}</div>
        :job?.status==='failed'?<div className="update-detail update-line" role="alert">
          {job.retained===false?'未能恢复原版本，请在 DSH 插件管理中核对。':<>
            <span>更新未完成，当前版本不受影响。{job.reason||'请稍后重试。'}</span>
            <div className="settings-control"><button className="primary" onClick={s.apply} disabled={s.busy||!target}>重试</button></div>
          </>}
        </div>
        :available&&<div className="update-detail">
          <div className="update-line"><strong>新版本 v{target}</strong>
            {!info.compatible&&<span>{info.compatible==null?'兼容性待确认':'请先升级 DSH'}</span>}
          </div>
          {!!notes?.length&&<ul className="update-notes">{notes.map((line,i)=><li key={i}>{line}</li>)}</ul>}
          <div className="settings-control update-actions">
            {managed&&info.compatible&&<button className="primary" disabled={s.busy} onClick={s.apply}>立即更新</button>}
            <button onClick={()=>s.ignore(s.ignored===target?'':target)}>{s.ignored===target?'取消忽略':'忽略此版本'}</button>
            <a href={announcement} target="_blank" rel="noreferrer">查看完整公告 ↗</a>
          </div>
          {channel&&!managed&&<div className="settings-control update-actions">
            <span>当前为本地安装，可下载后从 DSH 插件管理更新</span>
            {channel!=='git'&&<button onClick={async()=>{
              try{await navigator.clipboard.writeText(command);setCopied('命令已复制')}
              catch{setCopied('复制失败，请打开下载页')}
            }}>复制升级命令</button>}
            <a href={announcement} target="_blank" rel="noreferrer">打开下载页</a>
            {copied&&<span role="status">{copied}</span>}
          </div>}
        </div>}
    </SettingsGroup>
    <SettingsGroup title="偏好">
      <SettingsRow title="打开工作台时自动检查新版本" description="有新版本时仅在角落轻提醒，不会自动更新。">
        <input role="switch" type="checkbox" aria-label="打开工作台时自动检查新版本" checked={s.auto} onChange={e=>s.toggle(e.target.checked)}/>
      </SettingsRow>
    </SettingsGroup>
  </div>;
}
