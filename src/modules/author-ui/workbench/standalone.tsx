import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Workbench} from './WorkbenchShell.tsx';
import {createWorkbenchRPC} from './shared/rpc.ts';
import {applyTheme} from './standalone-theme.ts';
import {installAppGestureGuards} from './standalone-gestures.ts';
import type {InsertComposerQuote} from './shared/composer-quote.ts';

const source=document.getElementById('boot')!;
const boot=JSON.parse(source.textContent!);
source.remove();
applyTheme(boot.theme,boot.tokens);
installAppGestureGuards();
const windowHeaders={'X-Cuigengji-Window':boot.windowId};
const connection=new EventTarget();
let lastResponse=0;
const offline=()=>connection.dispatchEvent(new Event('offline'));
const rpc=createWorkbenchRPC(async(action,args,_sessionId,signal)=>{
  try {
    const response=await fetch('/dispatch',{method:'POST',signal,headers:{
      ...windowHeaders,'Content-Type':'application/json','X-Cuigengji-Standalone':'1',
    },body:JSON.stringify({action,args})});
    if(response.status===403)offline();
    if(!response.ok)throw new Error('独立窗口请求失败（HTTP '+response.status+'）');
    const result=await response.json();
    lastResponse=performance.now();
    connection.dispatchEvent(new Event('online'));
    return result;
  } catch(error) {
    if(!signal?.aborted&&error instanceof TypeError){
      offline();
      throw new Error('与 DSH 连接已断开，本地草稿已保留');
    }
    throw error;
  }
});

function Standalone() {
  const [disconnected,setDisconnected]=useState(false);
  const onInsertQuote:InsertComposerQuote=async payload=>{
    try {
      const result=await rpc('composer.quote.push',{
        text:payload.text,
        ...(payload.summary?{summary:payload.summary}:{}),
        ...(payload.focusComposer!==undefined?{focusComposer:payload.focusComposer}:{}),
      },boot.sessionId);
      if(result?.delivered)return 'inserted';
    } catch { /* Fall through to clipboard when DSH is unreachable. */ }
    try {
      if(navigator.clipboard?.writeText){
        await navigator.clipboard.writeText(payload.text);
        return 'copied';
      }
    } catch { /* Clipboard denied. */ }
    return 'unavailable';
  };
  useEffect(()=>{
    let live=true;
    const check=async()=>{
      if(performance.now()-lastResponse<4000)return;
      const sent=performance.now();
      try {
        const response=await fetch('/health',{headers:windowHeaders,signal:AbortSignal.timeout(4000)});
        const connected=response.ok&&(await response.json()).ok===true;
        if(live&&sent>=lastResponse)setDisconnected(!connected);
      }catch{if(live&&sent>=lastResponse)setDisconnected(true);}
    };
    const lost=()=>setDisconnected(true);
    const online=()=>setDisconnected(false);
    connection.addEventListener('online',online);
    connection.addEventListener('offline',lost);
    const timer=setInterval(check,5000);
    return ()=>{live=false;clearInterval(timer);connection.removeEventListener('online',online);connection.removeEventListener('offline',lost);};
  },[]);
  return <Workbench sessionId={boot.sessionId} rpc={rpc} standalone disconnected={disconnected} onInsertQuote={onInsertQuote}/>;
}

// Seed only navigation and preferences. Never migrate or overwrite a draft.
try {
  const prefix='cuigengji:ui:'+boot.sessionId+':';
  if(boot.tab)localStorage.setItem(prefix+'page',JSON.stringify(boot.tab));
  if(boot.tab||boot.novelId)localStorage.setItem(prefix+'view-novel',JSON.stringify(boot.novelId??null));
  if(boot.tab==='chapters'&&boot.novelId&&boot.chapterId){
    localStorage.setItem(prefix+boot.novelId+':chapter',JSON.stringify(boot.chapterId));
    localStorage.setItem(prefix+boot.novelId+':directory-open','false');
  }
  if(boot.preferences)localStorage.setItem('cuigengji:workbench:preferences:v1',JSON.stringify(boot.preferences));
} catch { /* The workbench remains usable when persistent storage is disabled. */ }
createRoot(document.getElementById('root')!).render(<Standalone/>);
