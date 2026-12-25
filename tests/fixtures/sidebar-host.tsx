import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {applyWithRPC} from '../../src/modules/author-ui/workbench/index.tsx';
import type {WorkbenchRPC} from '../../src/modules/author-ui/workbench/WorkbenchShell.tsx';

/** Exercise the real plugin registration in a narrow, clipping host panel. */
export function mountSidebarHost(rpc:WorkbenchRPC) {
  const tabId='preview-workbench-tab';
  let hidePanel=()=>{};
  const registrations:{options:{name:string};Component:React.ComponentType<any>}[]=[];
  const source=(value:unknown)=>({getSnapshot:()=>value,subscribe:()=>()=>{}});
  let pushQuote=(_text:string,_summary?:any)=>false;
  const sessionCtx={sessionId:'production-preview'};
  const conversationService={
    input:{
      for:(actx:any)=>actx===sessionCtx?{insertQuote:(text:string,summary?:any)=>pushQuote(text,summary)}:undefined,
    },
  };
  applyWithRPC({
    effect:(fn:()=>void)=>fn(),sidebarRightTabs:{register:()=>()=>{}},
    sidebarRight:{mounted:source('production-preview'),hide:(id:string)=>{if(id===tabId)hidePanel();}},workspaces:{list:source({phase:'ready',items:[]})},
    sessions:{binding:(id:string)=>id==='production-preview'?{ctx:sessionCtx}:undefined},
    get:(key:string)=>key==='conversation'?conversationService:undefined,
    slots:{inject:(_:string,fn:()=>void)=>fn(),register:(options:any,Component:any)=>registrations.push({options,Component})},
  },rpc,{enableQuoteBridge:true});
  const Tab=registrations.find(item=>item.options.name==='sidebar.right.pane.tab')!.Component;
  function Host() {
    const [visible,setVisible]=useState(true);
    const [quotes,setQuotes]=useState<Array<{id:number;text:string;summary?:any}>>([]);
    const chatRef=React.useRef<HTMLTextAreaElement>(null);
    React.useLayoutEffect(()=>{
      hidePanel=()=>setVisible(false);
      pushQuote=(text,summary)=>{
        setQuotes(list=>[...list,{id:Date.now()+Math.random(),text,summary}]);
        chatRef.current?.focus();
        return true;
      };
      return()=>{hidePanel=()=>{};pushQuote=()=>false;};
    },[]);
    return <>
      <style>{`
        .sidebar-fixture-chat {position:fixed;inset:0 460px 0 0;padding:20px;background:#edf0f6;font:14px system-ui;display:flex;flex-direction:column;justify-content:space-between;}
        .sidebar-fixture-composer {display:flex;flex-direction:column;gap:6px;}
        .sidebar-fixture-quotes {display:flex;flex-wrap:wrap;gap:6px;}
        .sidebar-fixture-quote {display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:6px;background:#dfe7ff;color:#2747c7;font-size:12px;}
        .sidebar-fixture-quote button {border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;}
        .sidebar-fixture-chat textarea {width:100%;height:90px;resize:none;}
        .sidebar-fixture-panel {position:fixed;right:0;top:42px;bottom:0;width:min(460px,100vw);overflow:hidden;transform:translateZ(0);contain:paint;}
        .sidebar-fixture-panel[hidden] {display:none;}
        .sidebar-fixture-toggle {position:fixed;left:16px;top:8px;z-index:10;}
      `}</style>
      <div className="sidebar-fixture-chat"><p>隔离试用中的 DSH 聊天区</p><div className="sidebar-fixture-composer"><div className="sidebar-fixture-quotes" data-testid="fixture-quotes">{quotes.map(q=><span className="sidebar-fixture-quote" key={q.id} data-quote-text={q.text}><span>{q.summary?`${q.summary.label} ${q.summary.body}`:q.text}</span><button type="button" aria-label="移除引用" onClick={()=>setQuotes(list=>list.filter(item=>item.id!==q.id))}>×</button></span>)}</div><textarea ref={chatRef} aria-label="试用聊天输入"/></div></div>
      <button className="sidebar-fixture-toggle" onClick={()=>setVisible(value=>!value)}>{visible?'收起试用侧栏':'展开试用侧栏'}</button>
      <aside className="sidebar-fixture-panel" hidden={!visible}>
        <Tab sessionId="production-preview" useTabInfo={()=>({tab:{id:tabId,visible,navigation:{address:'dsh-resource://cuigengji/production-preview'}}})}/>
      </aside>
    </>;
  }
  createRoot(document.getElementById('root')!).render(<Host/>);
}
