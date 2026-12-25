import {clearUpdateSession,useUpdates} from './shared/settings/Updates.tsx';
import {captureTheme} from './standalone-theme.ts';
import {openStandalone} from './shell/standalone.ts';
import {VariablesDialog} from './features/variables/index.tsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import manifest from '../../../../package.json' with {type:'json'};
import {PreferencesProvider, PreferencesDialog, AboutDialog, useWorkbenchPreferences} from './shared/preferences.tsx';
import { styles } from './style.ts';
import { DialogProvider, useDialog } from './dialog.tsx';
import { Memory } from './features/memory/index.tsx';
import { Manage } from './features/manage/index.tsx';
import { TransferPage } from './features/transfer/index.tsx';
import {Welcome} from './features/welcome/index.tsx';
import { Chapters } from './features/chapters/index.tsx';
import { Planning } from './features/planning/index.tsx';
import {CreativeMemory} from './features/creative-memory/index.tsx';
import { Preset } from './features/preset/index.tsx';
import { SessionScope,LibraryScope } from './shared/state.ts';
import { ResourceState } from './shared/ui.tsx';
import {WorkbenchHeader} from './shared/WorkbenchHeader.tsx';
import {RefreshProvider, useWorkbenchRefresh} from './shared/refresh.tsx';
import {notifyLibraryChanged, subscribeLibraryChanges,subscribeLibrarySwitches} from './shared/library-events.ts';
import {WorkbenchBoundary} from './shared/WorkbenchBoundary.tsx';
import {WritingRecords} from './features/pet/Records.tsx';
import type {RecordsNavigation} from './features/pet/records-navigation.ts';
import {SurfaceActivity,useSurfaceActivity} from './shared/surface-activity.ts';
import {guidanceStyle} from './shared/GuidanceToggle.tsx';


import {useWorkspacePreference,useWorkspaceResource,type FeatureCall,type FeatureRun} from './shared/workspace-state.ts';
import {useWorkbenchNavigation,type BookPage} from './shell/useWorkbenchNavigation.ts';
import type {BookSummary} from '../../workspace/novels/types.ts';
import type {InsertComposerQuote} from './shared/composer-quote.ts';
export type WorkbenchRPC=(action:string,args:Record<string,unknown>,sessionId?:string,signal?:AbortSignal)=>Promise<any>;
export interface WorkbenchProps {sessionId:string;rpc:WorkbenchRPC;recordsNavigation?:RecordsNavigation;standalone?:boolean;disconnected?:boolean;onStandaloneOpened?:()=>void;onInsertQuote?:InsertComposerQuote}
type Book=BookSummary;
interface Binding {novelId:string}
const upgradeStageMessage = (report?: {status?: string; stage?: string} | null) => {
  if (!report || report.status !== 'running') return '';
  if (report.stage === 'backup') return '版本更新中，正在自动备份作品库，文件较多时可能需要 1–2 分钟，请勿强行关闭…';
  if (report.stage === 'recover') return '正在恢复未完成的写入，请稍候…';
  if (report.stage === 'migrate' || report.stage === 'verify' || report.stage === 'auxiliary') return '版本更新中，正在校验作品库完整性，请稍候…';
  return '版本更新准备中，请稍候…';
};

export function WorkbenchRoot(props:WorkbenchProps) {
  const [standaloneAvailable,setStandaloneAvailable]=useState(false);
  const [epoch,setEpoch]=useState<string>();
  const [root,setRoot]=useState<string|null>(null);
  const [bootstrapError,setBootstrapError]=useState(''),[bootstrapAttempt,setBootstrapAttempt]=useState(0);
  const [restartVersion,setRestartVersion]=useState('');
  useEffect(()=>{
    let live=true,settled=false,ready=false;
    setRoot(null);setBootstrapError('');setRestartVersion('');
    const timer=setTimeout(()=>{if(live&&!settled){settled=true;setBootstrapError('读取作品库超时，请重试。若仍无法打开，请确认催更姬插件已启用。');}},20_000);
    Promise.resolve().then(()=>props.rpc('settings.get',{},props.sessionId)).then(async value=>{
      if(!live||settled)return;
      if(typeof value?.pluginVersion==='string'&&value.pluginVersion!==manifest.version){
        // Desktop can refresh client assets even when the backend has no HMR.
        // Keep mismatched clients out of the library until the host restarts.
        const status=await props.rpc('updates.status',{},props.sessionId,AbortSignal.timeout(3500)).catch(()=>null);
        if(!live||settled)return;
        if(status?.job?.status==='restart-required'&&status.job.targetVersion===manifest.version){
          settled=true;clearTimeout(timer);clearUpdateSession();setRestartVersion(manifest.version);return;
        }
        throw new Error(`催更姬更新尚未生效（页面 ${manifest.version}，后台 ${value.pluginVersion}）。请完整退出 DSH（包括托盘）后重新打开。`);
      }
      if(typeof value?.dataRoot!=='string'||!value.dataRoot.trim())throw new Error('未能取得作品库位置，请重试。');
      setStandaloneAvailable(value.standaloneAvailable===true);
      ready=true;settled=true;clearTimeout(timer);setEpoch(value.libraryEpoch);setRoot(value.dataRoot);
    }).catch(error=>{
      if(!live||settled)return;
      settled=true;clearTimeout(timer);setBootstrapError(error instanceof Error?error.message:String(error));
    });
    const unsubscribe=subscribeLibrarySwitches((value,epoch)=>{if(live&&ready){settled=true;clearTimeout(timer);setBootstrapError('');setEpoch(epoch);setRoot(value);}});
    return()=>{live=false;clearTimeout(timer);unsubscribe();};
  },[props.rpc,props.sessionId,bootstrapAttempt]);
  const rpc=useCallback<WorkbenchRPC>((action,args,sessionId,signal)=>props.rpc(action,{...(root?{__libraryRoot:root,__libraryEpoch:epoch}:{}),...args},sessionId,signal),[props.rpc,root,epoch]);
  if(restartVersion)return <section className="cuigengji" aria-label="催更姬小说工作台"><style>{styles}</style><p className="notice" role="status">v{restartVersion} 已安装完成，重启 DSH 后生效。请完整退出 DSH（包括托盘）后重新打开。</p></section>;
  if(root===null)return <section className="cuigengji" aria-label="催更姬小说工作台"><style>{styles}</style>{bootstrapError?<div className="notice error" role="alert">{bootstrapError}<button onClick={()=>setBootstrapAttempt(value=>value+1)}>重试</button></div>:<p className="empty" role="status">正在读取作品库…</p>}</section>;
  return <LibraryScope.Provider key={epoch??root} value={root}><SessionScope.Provider value={props.sessionId}><RefreshProvider><PreferencesProvider><DialogProvider><WorkbenchContent {...props} rpc={rpc} standaloneAvailable={standaloneAvailable}/></DialogProvider></PreferencesProvider></RefreshProvider></SessionScope.Provider></LibraryScope.Provider>;
}

export function Workbench(props:WorkbenchProps) {
  return <WorkbenchBoundary key={props.sessionId}><WorkbenchRoot {...props}/></WorkbenchBoundary>;
}

function WorkbenchContent({ sessionId, rpc, recordsNavigation, standalone, standaloneAvailable, disconnected, onStandaloneOpened, onInsertQuote }:WorkbenchProps & {standaloneAvailable:boolean}) {
  const hostActive=useSurfaceActivity();
  const {preferences}=useWorkbenchPreferences();
  const {refresh}=useWorkbenchRefresh();
  const [settingsChild,setSettingsChild]=useState<'creativeMemory'|'data'|null>(null);
  const [viewedNovelId,setViewedNovelId]=useWorkspacePreference<string|null>('view-novel',null);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [tick, setTick] = useState(0);
  const sectionRef=useRef<HTMLElement>(null),base=useRef<HTMLDivElement>(null);
  const [recordsOpen,setRecordsOpen]=useState(false),[recordsScope,setRecordsScope]=useState<string|null>(null);
  const recordsReturnFocus=useRef<HTMLElement|null>(null);
  const recordsReturnSettings=useRef(false);
  const { ask, confirm, dismiss } = useDialog();
  const dismissDialog=useRef(dismiss);dismissDialog.current=dismiss;
  const call:FeatureCall = useCallback((action:string, args:Record<string,unknown> = {},signal?:AbortSignal) => rpc(action, args, sessionId,signal), [rpc, sessionId]);
  const updates=useUpdates(call,confirm);
  // Desktop remounts the workbench when its client bundle changes.
  const [utility,setUtility]=useState<'settings'|'about'|'variables'|null>(updates.running?'settings':null);
  const [openUpdates,setOpenUpdates]=useState(updates.running);
  const resource = useWorkspaceResource<[Book[],Binding|null,{enabled:boolean}]>(signal=>call('workbench.view',{view:'library'},signal),[call,tick],[call]);
  const [loadingNote,setLoadingNote]=useState('');
  const waitingInitialLoad = resource.loading && resource.value === null;
  useEffect(()=>{
    if(!waitingInitialLoad){setLoadingNote('');return;}
    let live=true,interval:ReturnType<typeof setInterval>|undefined;
    const poll=()=>{void call('maintenance.status').then(report=>{if(live)setLoadingNote(upgradeStageMessage(report));}).catch(()=>{});};
    const timer=setTimeout(()=>{if(!live)return;poll();interval=setInterval(poll,2000);},1200);
    return()=>{live=false;clearTimeout(timer);if(interval)clearInterval(interval);};
  },[waitingInitialLoad,call]);
  const [library=[],binding=null,guidance]=resource.value||[];
  const books=library.filter(book=>!book.archived), recycledCount=library.length-books.length;
  useEffect(()=>subscribeLibraryChanges(()=>setTick(value=>value+1)),[]);
  const novelId = books.some(n=>n.id===viewedNovelId)?viewedNovelId||undefined:binding?.novelId;
  const novel = books.find(n => n.id === novelId);
  const navigation=useWorkbenchNavigation(sessionId,novelId);
  const {tab,referenceTarget,homeOpen,referenceReturn,openManagement,openTransfer,managementBack,transferVisit,transferInitial,manageInitial,jump}=navigation;
  const showHome=homeOpen||(!novelId&&!['data','manage'].includes(tab));
  const [opened,setOpened]=useState(false),[opening,setOpening]=useState(false);
  const chapterSelection=useRef<string | undefined>(undefined);
  const openWindow=async()=>{
    if(opening||!sectionRef.current)return;
    setOpening(true);setError('');
    try {
      await openStandalone(call,{novelId,tab:showHome?'welcome':tab,
        chapterId:!showHome&&tab==='chapters'?chapterSelection.current:undefined,preferences,...captureTheme(sectionRef.current)},onStandaloneOpened);
      setOpened(true);
    }catch(error){setOpened(false);setError(error instanceof Error?error.message:String(error));}
    finally{setOpening(false);}
  };
  useEffect(()=>{
    if(standalone)document.title=novel?.title&&!showHome?'催更姬 · '+novel.title:'催更姬';
  },[standalone,novel?.title,showHome]);
  const wasActive=useRef(hostActive);
  useEffect(()=>{
    if(hostActive&&!wasActive.current)refresh();
    wasActive.current=hostActive;
  },[hostActive,refresh]);
  useEffect(()=>{
    if(!standalone||disconnected)return;
    window.addEventListener('focus',refresh);
    return ()=>window.removeEventListener('focus',refresh);
  },[standalone,disconnected,refresh]);
  const openRecords=useCallback((scope:string|null,fromSettings=false)=>{
    recordsReturnSettings.current=fromSettings;
    recordsReturnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    dismissDialog.current();setUtility(null);setRecordsScope(scope);setRecordsOpen(true);
  },[]);
  const closeRecords=()=>{setRecordsOpen(false);if(recordsReturnSettings.current){setUtility('settings');return;}requestAnimationFrame(()=>{
    const target=recordsReturnFocus.current?.isConnected&&!recordsReturnFocus.current.closest('[hidden]')?recordsReturnFocus.current:document.querySelector<HTMLElement>('.workbench-navigation button[aria-label="设置"]');
    target?.focus({preventScroll:true});
  });};
  useEffect(()=>{
    if(!recordsNavigation||!resource.value)return;
    const consume=()=>{if(recordsNavigation.consume(sessionId))openRecords(binding?.novelId||null);};
    const unsubscribe=recordsNavigation.subscribe(sessionId,consume);consume();return unsubscribe;
  },[recordsNavigation,sessionId,Boolean(resource.value),binding?.novelId,openRecords]);
  useEffect(()=>{
    if(!hostActive)return;
    const root=sectionRef.current;if(!root)return;
    const outside=(event:PointerEvent)=>{root.querySelectorAll<HTMLDetailsElement>('details.menu[open]').forEach(menu=>{if(!menu.contains(event.target as Node))menu.open=false;});};
    const keydown=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){
        if(event.target instanceof Element&&event.target.closest('details.tree-group-menu[open]'))return;
        const openMenus=Array.from(root.querySelectorAll<HTMLDetailsElement>('details.menu[open]'));
        if(openMenus.length){
          event.preventDefault();event.stopPropagation();
          openMenus.forEach(menu=>{menu.open=false;menu.querySelector('summary')?.focus();});
          return;
        }
      }
      if((event.ctrlKey||event.metaKey)&&!event.altKey&&event.key.toLowerCase()==='s'){
        const target=event.target instanceof Element?event.target:document.activeElement;
        if(target?.closest('.cuigengji,.utility-modal,.cuigengji-dialog'))event.preventDefault();
      }
    };
    const activate=(event:MouseEvent)=>{const target=event.target instanceof Element?event.target:null;const menu=target?.closest<HTMLDetailsElement>('details.menu');if(menu&&root.contains(menu)&&target?.closest('button'))menu.open=false;};
    document.addEventListener('click',activate);document.addEventListener('pointerdown',outside);document.addEventListener('keydown',keydown,true);
    return()=>{document.removeEventListener('click',activate);document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',keydown,true);};
  },[hostActive]);
  const running = useRef(false);
  const run:FeatureRun = async fn => {
    if (running.current) return;
    running.current = true;
    setBusy(true); setError('');
    try { await fn(); setTick(x => x + 1); return true; }
    catch (e) { setError(e instanceof Error?e.message:String(e)); return false; }
    finally { running.current = false; setBusy(false); }
  };
  const create = async () => { const title = await ask('作品名称'); if (title?.trim()) run(async () => { const n = await call('novel.create', { title }); setViewedNovelId(n.id);navigation.openBookPage(); }); };
  const openNovel=(id:string)=>{setSettingsChild(null);setViewedNovelId(id);navigation.openBookPage();};
  const toggleGuidance=()=>run(()=>call('guidance.set',{enabled:!guidance?.enabled}));
  const exportBook=(id:string)=>openTransfer({mode:'export',selection:{kind:'works',novelIds:[id]}});
  const recycleNovel=async (book:Book)=>{
    await run(async()=>{
      // AI edits do not originate in this page. Read the lightweight index
      // before confirmation, then keep CAS for changes during the dialog.
      const current=(await call('novel.list',{includeArchived:true}) as Book[]).find(value=>value.id===book.id);
      if(!current||current.archived){notifyLibraryChanged();return;}
      if(!await confirm(`将《${current.title}》移入回收站？\n正文、章节历史、设定、规划和创作记忆会完整保留，之后可以恢复。相关会话将解除作品绑定。`))return;
      try{await call('novel.archive',{novelId:current.id,expectedRevision:current.revision,requestId:crypto.randomUUID(),confirm:true});}
      catch(error){notifyLibraryChanged();throw error;}
      if(novelId===current.id){setViewedNovelId(null);navigation.goHome();}
      notifyLibraryChanged();
    });
  };
  const welcomeProps={books,busy,recycledCount,onOpen:openNovel,onCreate:create,onImport:()=>openTransfer({mode:'import',selection:{kind:'works'}}),onExport:exportBook,onManage:()=>openManagement('manage'),onRecycle:recycleNovel,onTrash:()=>openManagement('manage','recycle')};
  const childBack=settingsChild===tab?{onBack:()=>{managementBack.onBack();setSettingsChild(null);setUtility('settings');},backLabel:'返回设置'}:managementBack;
  const manageProps={call,novelId,novel,run,busy,tick,initialView:manageInitial,onTransfer:openTransfer,...childBack};
  useEffect(()=>{if(base.current)base.current.inert=recordsOpen;},[recordsOpen]);
  return <section ref={sectionRef} className="cuigengji" data-motion={preferences.motion} style={{'--prose-size':`${preferences.fontSize}px`,'--prose-leading':preferences.leading} as React.CSSProperties} aria-label="催更姬小说工作台">
    <style>{styles}{guidanceStyle}</style>
    <SurfaceActivity.Provider value={hostActive&&!recordsOpen}><div className="workbench-base" ref={base} aria-hidden={recordsOpen||undefined}>
    <WorkbenchHeader onStandalone={!standalone&&standaloneAvailable?openWindow:undefined} opening={opening}
      updateAvailable={!!updates.dot} home={showHome} novelTitle={novel?.title} tab={tab} showTabs={navigation.route.kind==='book'} busy={busy} refreshing={resource.loading} onHome={()=>{setSettingsChild(null);navigation.goHome();}} onTab={page=>{setSettingsChild(null);navigation.openBookPage(page as BookPage);}} onRefresh={refresh} onSettings={()=>{setOpenUpdates(false);setUtility('settings')}} onAbout={()=>setUtility('about')}/>
    {opened&&<div className="window-notice" role="status"><span>{onStandaloneOpened?'已在独立窗口打开工作台':'已在独立窗口打开工作台，可收起右侧栏专心对话'}</span>
      <button onClick={openWindow} disabled={opening}>{opening?'正在打开…':'再开一次'}</button><button onClick={()=>setOpened(false)} title="关闭提示">关闭</button></div>}
    {disconnected&&<div className="window-notice" role="status">与 DSH 连接已断开，本地草稿已保留；重新打开 DSH 后可再次打开独立窗口</div>}
    {error && <div className="notice error" role="alert">{error}<button onClick={()=>setError('')}>关闭提示</button></div>}

    <SurfaceActivity.Provider value={hostActive&&!recordsOpen&&!utility}><ResourceState resource={resource} loadingText={loadingNote||undefined}>
      {homeOpen?<Welcome {...welcomeProps}/>:tab==='data'?<TransferPage key={transferVisit} {...{call,run,busy,novelId}} {...childBack} initial={transferInitial||undefined} onOpen={openNovel}/>:<>
      {!novelId ? (tab==='manage'?<Manage {...manageProps}/>:<Welcome {...welcomeProps}/>) : <div className="workbench-body" key={novelId}>
        {referenceReturn&&<div className="return-strip"><button onClick={()=>{navigation.backFromReference();}}>‹ 返回{({chapters:'正文',plan:'规划',memory:'设定',creativeMemory:'记忆'})[referenceReturn]||'上一页'}</button></div>}
        {tab==='chapters' && <Chapters {...{call,novelId,tick,run,busy,referenceTarget,chapterSelection}} novelTitle={novel?.title} onInsertQuote={onInsertQuote} onTransfer={openTransfer} onLocate={(kind:string,id:string)=>kind==='memory'?jump('memory','memory-selected',id):jump('plan','planning-selected',id)}/>}
        {tab==='memory' && <Memory {...{call,novelId,tick,run,busy,referenceTarget}} novelTitle={novel?.title} onTransfer={openTransfer} onChapter={(id:string)=>jump('chapters','chapter',id)}/>}
        {tab==='plan' && <Planning {...{call,novelId,tick,run,busy,referenceTarget}} novelTitle={novel?.title} onTransfer={openTransfer} onMemory={(id:string)=>jump('memory','memory-selected',id)} onChapter={(id:string)=>jump('chapters','chapter',id)}/>}
        {tab==='creativeMemory' && <CreativeMemory {...{call,novelId,run,busy,tick}} {...(navigation.route.kind==='management'?childBack:{})} onLegacy={()=>openManagement('preset')}/>}
        {tab==='preset' && <Preset {...{call,novelId,run,busy,tick}} backLabel="返回创作记忆" onBack={()=>settingsChild==='creativeMemory'?openManagement('creativeMemory'):navigation.openBookPage('creativeMemory')} onTransfer={openTransfer}/>}
        {tab==='manage' && <Manage {...manageProps}/>}
      </div>}
      </>}
    </ResourceState></SurfaceActivity.Provider>
    {utility==='settings'&&<PreferencesDialog updates={updates} openUpdates={openUpdates} onVariables={novelId?()=>setUtility('variables'):undefined} close={()=>setUtility(null)} call={call} guidance={{enabled:guidance?.enabled,disabled:busy||resource.loading,onToggle:toggleGuidance}} hostError={error} onClearHostError={()=>setError('')} onData={()=>{setUtility(null);setSettingsChild('data');openTransfer({mode:'export',selection:{kind:'workspace'}});}} novelTitle={novel?.title} onPreset={novelId?()=>{setUtility(null);setSettingsChild('creativeMemory');openManagement('creativeMemory');}:undefined} onRecords={()=>openRecords(novelId||null,true)}/>}
    {utility==='about'&&<AboutDialog update={updates.dot} onUpdates={()=>{setOpenUpdates(true);setUtility('settings')}} close={()=>setUtility(null)}/>}
    {utility==='variables'&&novelId&&<VariablesDialog rpc={(action,args,_id,signal)=>call(action,args,signal)} novelId={novelId} title={novel?.title} onClose={()=>setUtility('settings')}/>}
    </div></SurfaceActivity.Provider>
    {recordsOpen&&<WritingRecords rpc={rpc} sessionId={sessionId} novels={library} initialNovelId={recordsScope} onClose={closeRecords}/>}
  </section>;
}
