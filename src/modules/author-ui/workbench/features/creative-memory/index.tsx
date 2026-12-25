import type {BodyTarget} from './RichBody.tsx';
import {Icon} from '../../shared/icons.tsx';
import {SectionView,type Target} from './SectionView.tsx';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {type BackProps} from '../../shared/management-page.tsx';
import {Modal} from '../../shared/Modal.tsx';
import {ResourceState} from '../../shared/ui.tsx';
import {useWorkspaceResource,type FeatureServices} from '../../shared/workspace-state.ts';
import {useDialog} from '../../dialog.tsx';
import {DraftBuffer} from '../../shared/draft-buffer.ts';
import {draftKey} from '../../shared/drafts.ts';
import {trackActiveDraft,useDraftScope} from '../../shared/state.ts';
import {downloadFile,readTransferFile} from '../transfer/file.ts';
import {fromPreset,effectiveText,estimateTokens,memoryBudgetMessage,memoryReminderFor,markdown,memoryLimit,splitMarkdown,type MemoryItem} from '../../../../workspace/creative-memory/model.ts';
import {blank,section,label,modified,operations,mergeDocument,type Section,type DocumentDraft} from './editor.ts';
import {ImportReview,type ImportSource} from './ImportReview.tsx';

type Props=FeatureServices&BackProps&{onLegacy():void};
interface Document {
  novelId:string;revision:number;contentHash:string;items:MemoryItem[];source:string;
  projectionConflict:boolean;externalMarkdown?:string;
  effective:{text:string;estimatedTokens:number;tokenLimit?:number;reminderTokens?:number;warnings:string[];included:unknown[];overBudget:boolean};
}
const examples=['全书使用第三人称有限视角。','用具体的动作和对话表达情绪。','每章结尾不要刻意升华主题。'];
export function CreativeMemory(props:Props){
  const {call,novelId,tick}=props;
  const scope=useDraftScope();
  const key=draftKey(scope,novelId+':creative-memory-item');
  const resource=useWorkspaceResource<Document>(signal=>call('creativeMemory.read',{novelId,view:'full'},signal),[call,novelId,tick],[call,novelId,scope]);
  return <ResourceState resource={resource}>{resource.value?.novelId===novelId&&
    <Editor key={key} {...props} storageKey={key} doc={resource.value} reload={resource.reload}/>}</ResourceState>;
}

function restore(key:string,items:MemoryItem[]):DocumentDraft|null{
  try{
    const saved=JSON.parse(localStorage.getItem(key)||'null');
    if(!saved)return null;
    if(Array.isArray(saved.rows)&&Array.isArray(saved.base))return saved;
    // Upgrade a pending edit from the single-item editor without losing its base.
    if(typeof saved.value?.content!=='string')return null;
    const base=items.slice(),rows:Section[]=items.slice();
    const index=items.findIndex(i=>i.id===saved.base?.id);
    if(index>=0){
      base[index]=saved.base;
      rows[index]={...saved.base,...saved.value};
    }else rows.push(section(saved.value));
    return {base,rows};
  }catch{return null;}
}

function Editor({call,novelId,doc,reload,onBack,backLabel='返回设置',onLegacy,storageKey,busy}:Props&{
  storageKey:string;doc:Document;reload:()=>Promise<Document>;
}){
  const {confirm}=useDialog();
  const {items,effective}=doc;
  const [buffer]=useState(()=>new DraftBuffer());
  useLayoutEffect(()=>buffer.bind(),[buffer]);
  const [draft,setDraft]=useState(()=>restore(storageKey,items));
  useEffect(()=>{
    if(draft&&draft.base!==items&&!modified(draft))setDraft(null);
  },[items,draft]);
  const [warning,setWarning]=useState(''),[notice,setNotice]=useState(''),[saving,setSaving]=useState(false);
  const [cacheError,setCacheError]=useState(false);
  const [query,setQuery]=useState(''),[active,setActive]=useState('');
  const [editing,activate]=useState<BodyTarget>();
  const [collapsed,setCollapsed]=useState(false);
  const [conflict,setConflict]=useState<Document|null>(null);
  const [review,setReview]=useState<ImportSource|null>(null);
  const [modal,setModal]=useState<'preview'|'diff'|null>(null);
  const menu=useRef<HTMLDetailsElement>(null),file=useRef<HTMLInputElement>(null),scroll=useRef<HTMLDivElement>(null);
  const composing=useRef(false),locked=useRef(false),focus=useRef<Target|null>(null);
  const outlineJump=useRef(false);
  useLayoutEffect(()=>{
    // The DSH sidebar can be narrow even in a full-width browser window.
    const page=scroll.current!.closest<HTMLElement>('.memo-page')!;
    const fit=()=>{if(page.clientWidth&&page.clientWidth<760)setCollapsed(true);};
    fit();
    const observer=new ResizeObserver(fit);
    observer.observe(page);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const el=scroll.current!;
    const release=()=>{outlineJump.current=false;};
    el.addEventListener('scrollend',release);
    el.addEventListener('wheel',release);
    el.addEventListener('touchstart',release);
    return ()=>{
      el.removeEventListener('scrollend',release);
      el.removeEventListener('wheel',release);
      el.removeEventListener('touchstart',release);
    };
  },[]);
  const pending=useRef<Record<string,unknown>|null>(null);
  const legacyArchive=useWorkspaceResource<boolean>(async signal=>!!await call('preset.get',{novelId},signal),[call,novelId]);
  const rows=draft?.rows??items,disabled=busy||saving;
  const isDirty=!!draft&&modified(draft);
  const tokenLimit=effective.tokenLimit??memoryLimit;
  const reminderLimit=effective.reminderTokens??memoryReminderFor(tokenLimit);
  const tokens=isDirty?estimateTokens(effectiveText(rows)):effective.estimatedTokens;
  const overLimit=tokenLimit>0&&tokens>tokenLimit;
  const overReminder=reminderLimit>0&&tokens>reminderLimit;
  const summary=effective.included.length+' / '+items.length+' 节 · 约 '+Array.from(effective.text).length.toLocaleString()+' 字';
  const clash=conflict&&draft?mergeDocument(draft,conflict.items):null;
  useEffect(()=>{
    trackActiveDraft(storageKey,isDirty);
    return ()=>{trackActiveDraft(storageKey,false);};
  },[storageKey,isDirty]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(''),3200);
    return ()=>clearTimeout(timer);
  },[notice]);
  useEffect(()=>{
    if(!cacheError)return;
    const guard=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',guard);return ()=>window.removeEventListener('beforeunload',guard);
  },[cacheError]);
  function jump(target:Target,fromOutline=false){
    const el=Array.from(scroll.current!.querySelectorAll<HTMLElement>('.memo-section')).find(e=>e.dataset.id===target.id);
    if(!el)return;
    const title=el.querySelector<HTMLInputElement>('.memo-title');
    if(target.body||!title)activate({id:target.id,end:!!target.offset,pos:target.pos});
    else{
      activate(undefined);
      title.focus({preventScroll:true});
      title.setSelectionRange(target.offset??0,target.offset??0);
    }
    outlineJump.current=fromOutline;
    el.scrollIntoView({block:fromOutline?'start':'nearest',behavior:fromOutline?'smooth':'instant'});
    setActive(target.id);
    if(scroll.current!.closest('.memo-page')!.clientWidth<760)setCollapsed(true);
  }
  useLayoutEffect(()=>{
    if(focus.current){jump(focus.current);focus.current=null;}
  },[rows]);
  function change(next:DocumentDraft|null,target?:Target){
    pending.current=null;
    focus.current=target??null;
    setDraft(next);setConflict(null);setWarning('');setNotice('');
    const keep=!!next&&modified(next);
    buffer.schedule(()=>{
      try{
        if(keep)localStorage.setItem(storageKey,JSON.stringify(next));
        else localStorage.removeItem(storageKey);
        setCacheError(false);
      }catch{setCacheError(true);}
    });
    if(!keep)buffer.flush();
  }
  function revise(next:Section[],target?:Target){
    change({base:draft?.base??items,rows:next},target);
  }
  function add(content=''){
    const row={...section({...blank,content}),heading:!content};
    setQuery('');revise([...rows,row],{id:row.id,body:!!content,offset:content.length});
  }
  async function remove(index:number){
    const row=rows[index];
    if((row.title||row.content)&&!await confirm('删除「'+label(row)+'」这一节？保存后生效。'))return;
    const next=rows.filter(i=>i!==row),neighbor=next[index-1]??next[0];
    revise(next,neighbor&&{id:neighbor.id,body:true,offset:neighbor.content.length});
  }
  function resolve(prefer:'mine'|'saved'){
    if(!draft||!conflict)return;
    change({base:conflict.items,rows:mergeDocument(draft,conflict.items,prefer).rows});
  }
  async function save(projection?:'external'|'current'){
    if(locked.current||disabled||composing.current)return;
    if(!projection){
      if(!draft||!isDirty||clash||overLimit)return;
      const empty=rows.find(i=>!i.title.trim()&&!i.content.trim());
      if(empty){setWarning('请填写小节标题或正文，或删除空白小节。');jump({id:empty.id,body:false});return;}
    }
    buffer.flush();
    locked.current=true;setSaving(true);setWarning('');setNotice('');
    try{
      for(let attempt=0;attempt<3;attempt++){
        const latest=await reload();
        let payload:Record<string,unknown>;
        if(projection){
          if(latest.contentHash!==doc.contentHash)throw Error('外部内容已变化，请重新核对。');
          payload={resolveProjection:true,policy:'replace',importItems:projection==='external'?
            [...splitMarkdown(doc.externalMarkdown??''),...items.filter(i=>!i.enabled)]:items};
        }else{
          if(latest.projectionConflict){setModal('diff');return;}
          const result=mergeDocument(draft!,latest.items);
          if(result.conflicts.length||result.orderConflict){setConflict(latest);return;}
          const ops=operations(latest.items,result.rows);
          if(!ops.length)break;
          payload={operations:ops};
        }
        const request=(!projection&&pending.current)||{novelId,expectedRevision:latest.revision,expectedHash:latest.contentHash,
          requestId:crypto.randomUUID(),reason:'作者保存创作记忆',...payload};
        try{
          pending.current=request;
          // Reuse the receipt on an interrupted response. A subsequent edit invalidates it.
          try{await call('creativeMemory.update',request);}
          catch(error:any){
            if(error.code||!/network|fetch|断开|timeout|超时/i.test(error.message))throw error;
            await call('creativeMemory.update',request);
          }
          await reload();
          pending.current=null;
          break;
        }catch(e:any){
          const stale=/CONFLICT|版本已变化|哈希已变化/.test(e.code+' '+e.message);
          if(stale||e.code||projection)pending.current=null;
          if(attempt===2||projection||!stale)throw e;
        }
      }
      pending.current=null;
      if(!projection)change(null);
      setModal(null);setNotice('已保存，下一次回复生效');
    }catch(e:any){setWarning(e.message||'保存失败，请重试。');}
    finally{locked.current=false;setSaving(false);}
  }
  function shortcut(e:React.KeyboardEvent){
    if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==='s'){
      e.preventDefault();
      if(!e.nativeEvent.isComposing&&!review&&!modal)void save();
    }
  }
  function showReview(source:ImportSource){
    if(!source.items.length)throw Error('没有可导入的记忆。');
    setWarning('');setReview(source);
  }
  async function legacy(){
    menu.current?.removeAttribute('open');
    try{
      const preset=await call('preset.get',{novelId});
      if(!preset)throw Error('本书没有旧版预设。');
      showReview({name:preset.name,items:fromPreset(preset)});
    }catch(e:any){setWarning(e.message);}
  }
  async function load(file:File){
    menu.current?.removeAttribute('open');
    try{
      const {name,text=''}=await readTransferFile(file);
      if(!text.trim())throw Error('文件中没有文字。');
      if(!/\.json$/i.test(name)){
        showReview({name,raw:text,items:[{...blank,content:text}]});return;
      }
      const raw=JSON.parse(text);
      if(raw.format==='cuigengji-memory'&&raw.schemaVersion===1&&Array.isArray(raw.items)){
        if(raw.items.some((i:any)=>typeof i?.content!=='string'||typeof i.title!=='string'||typeof i.enabled!=='boolean'||(i.level!==undefined&&![1,2,3].includes(i.level))||!(i.title.trim()||i.content.trim())))throw Error('记忆文件格式无效');
        showReview({name,items:raw.items});return;
      }
      const preview=async(orderId?:string)=>{
        const info=await call('transfer.inspect',{file:{name,text},options:{intent:'creativeMemory',orderId}});
        const sources=info.memorySources as {id:string;name:string;items:MemoryItem[]}[];
        const choices=info.orders?.length?info.orders:sources;
        const choose=(id:string)=>{
          if(info.orders?.length){void preview(id).catch(e=>setWarning(e.message));return;}
          display(id);
        };
        function display(id?:string){
          const source=sources?.find(entry=>entry.id===id)??sources?.[0];
          if(!source)throw Error('没有可导入的记忆。');
          showReview({name,orders:choices,orderId:id,choose,books:!info.orders?.length,items:source.items});
        }
        display(info.orderId??sources?.[0]?.id);
      };
      await preview();
    }catch(e:any){setWarning(e instanceof SyntaxError?'JSON 文件格式无效，请检查后重试。':e.message);}
  }
  const pick=()=>{menu.current?.removeAttribute('open');file.current?.click();};
  const selected=rows.some(i=>i.id===active)?active:rows[0]?.id;
  const showSearch=rows.length>=8;
  const toggle=<button className="icon-button" aria-label={collapsed?'展开记忆目录':'收起记忆目录'}
    onClick={()=>setCollapsed(!collapsed)}><Icon name="sidebar"/></button>;
  const start=<button disabled={disabled} className="primary" onClick={()=>add()}>＋ 开始书写</button>;
  return <section className="memo-page" aria-label="创作记忆" onKeyDown={shortcut}>
    {!collapsed&&<aside className="memo-outline" aria-label="记忆目录">
      <header><strong>目录</strong><small>{rows.length} 节</small>
        <button disabled={disabled} onClick={()=>add()}>＋ 小节</button>{toggle}</header>
      {showSearch&&<input type="search" placeholder="搜索记忆" value={query} onChange={e=>setQuery(e.target.value)}/>}
      <nav>{rows.map((row,index)=>{
        if(showSearch&&!(row.title+'\n'+row.content).toLowerCase().includes(query.trim().toLowerCase()))return null;
        return <button key={row.id} draggable={!disabled} data-level={row.level??2} aria-current={selected===row.id}
          data-paused={!row.enabled} onClick={()=>jump({id:row.id,body:true},true)}
          onDragStart={e=>e.dataTransfer.setData('application/x-memory',row.id)}
          onDragOver={e=>e.preventDefault()} onDrop={e=>{
            e.preventDefault();
            const id=e.dataTransfer.getData('application/x-memory'),from=rows.findIndex(i=>i.id===id);
            if(disabled||from<0||from===index)return;
            const next=rows.slice();next.splice(index,0,...next.splice(from,1));revise(next,{id,body:false});
          }}>
          <span>{label(row)}</span>{!row.enabled&&<small>暂停</small>}
        </button>;
      })}</nav>
    </aside>}
    <div className="memo-paper">
      <header className="memo-bar">
        {collapsed&&toggle}
        {onBack&&<button className="icon-button" aria-label={'‹ '+backLabel} title={backLabel} onClick={onBack}>‹</button>}
        <h2>创作记忆</h2>
        <span role="status">{saving?'保存中…':isDirty?'未保存':notice||'已生效 · 约 '+Array.from(effective.text).length.toLocaleString()+' 字'}</span>
        {overReminder&&<span className="memo-warning">约 {tokens.toLocaleString()} Tokens，建议精简</span>}
        <button className={isDirty?'primary':''} disabled={disabled||!isDirty||!!clash||overLimit} onClick={()=>void save()}>保存</button>
        <details ref={menu} className="menu"><summary aria-label="创作记忆更多操作">···</summary>
          <div className="menu-panel" onClick={()=>menu.current?.removeAttribute('open')}>
            <button onClick={()=>setModal('preview')}>查看 AI 收到的内容</button>
            <button disabled={disabled} onClick={pick}>导入记忆（.md / .txt / 旧预设）</button>
            {legacyArchive.value&&<button disabled={disabled} onClick={()=>void legacy()}>从旧版预设导入</button>}
            <button disabled={!rows.length} onClick={()=>downloadFile({filename:'memory.md',mime:'text/markdown',content:markdown(rows)})}>导出 Markdown（.md）</button>
            <button disabled={!rows.length} onClick={()=>downloadFile({filename:'memory.json',mime:'application/json',content:JSON.stringify({format:'cuigengji-memory',schemaVersion:1,items:rows},null,2)})}>导出记忆数据（.json）</button>
            {legacyArchive.value&&<button onClick={onLegacy}>查看旧版存档</button>}
            {isDirty&&<button disabled={disabled} onClick={async()=>{if(await confirm('放弃全部未保存的修改？'))change(null);}}>放弃修改</button>}
          </div>
        </details>
        <input hidden type="file" aria-label="导入创作记忆" accept=".md,.txt,.json" ref={file}
          onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void load(f);}}/>
      </header>
      {doc.projectionConflict&&<button onClick={()=>setModal('diff')}>核对外部修改</button>}
      {cacheError&&<p role="alert">草稿未能缓存，请先保存。</p>}
      {warning&&!review&&<p role="alert">{warning}</p>}
      {overLimit&&<p role="alert">{memoryBudgetMessage(tokenLimit)}</p>}
      {clash&&conflict&&<div role="alert" className="memo-conflict">同一小节或顺序有其他修改，请核对后选择。
        <div className="memo-diff">{[rows,conflict.items].map((list,i)=><div key={i}>{i?'最新保存':'我的草稿'}
          <pre>{clash.orderConflict&&list.map(label).join(' → ')}{clash.conflicts.map(id=>{
            const row=list.find(r=>r.id===id);
            return row?(row.enabled?'':'已暂停 ')+markdown([{...row,enabled:true}]):'已删除';
          }).join('\n\n')}</pre></div>)}</div>
        <button onClick={()=>resolve('mine')}>保留草稿继续编辑</button>
        <button onClick={()=>resolve('saved')}>采用最新保存</button>
      </div>}
      <div className="memo-scroll" ref={scroll} onFocus={e=>{
        const id=e.target.closest<HTMLElement>('.memo-section')?.dataset.id;if(id)setActive(id);
      }} onScroll={e=>{
        if(outlineJump.current)return;
        const root=e.currentTarget,top=root.getBoundingClientRect().top+64;
        let id=rows[0]?.id;
        for(const el of root.querySelectorAll<HTMLElement>('.memo-section')){
          if(el.getBoundingClientRect().top>top)break;
          id=el.dataset.id!;
        }
        if(id)setActive(id);
      }}>
        {!rows.length?<div className="memo-empty">
          <h3>让 AI 记住你的写作习惯</h3><p>写下这本书的视角、文风或需要避免的表达。保存后，启用的内容会从下一次回复开始自动提供给 AI。</p>
          <div>{start} <button onClick={pick}>导入 .md / 旧预设</button></div>
          <div className="memo-examples">{examples.map(v=><button key={v} onClick={()=>add(v)}>{v}</button>)}</div>
        </div>:<div className="memo-column">
          {rows.map((row,index)=><SectionView key={row.id} row={row} index={index} locked={disabled}
            target={editing?.id===row.id?editing:undefined} activate={activate}
            composition={active=>{composing.current=active;if(!active)buffer.flush();}}
            remove={()=>void remove(index)} replace={(parts,target)=>revise([...rows.slice(0,index),...parts,...rows.slice(index+1)],target)}/>)}
          <button className="memo-bottom" disabled={disabled} onClick={()=>add()}>＋ 添加小节</button>
        </div>}
      </div>
    </div>
    {modal==='preview'&&<Modal title="查看 AI 收到的内容" close={()=>setModal(null)} className="memo-modal">
      <div className="memo-stack"><div className="memo-line"><span>已启用 {summary}</span><span>{tokenLimit>0?`约 ${effective.estimatedTokens.toLocaleString()} / ${tokenLimit.toLocaleString()} Tokens`:`约 ${effective.estimatedTokens.toLocaleString()} Tokens（不限制）`}</span></div>
        {tokenLimit>0&&<progress max={tokenLimit} value={Math.min(effective.estimatedTokens,tokenLimit)}/>}
        {effective.warnings.map(w=><p className="memo-warning" key={w}>{w}</p>)}
        <pre>{effective.text||'当前没有自动提供的记忆。'}</pre>
        <small>预览本书启用的记忆。当前会话需选择本书并开启写作指引。</small>
      </div></Modal>}
    {modal==='diff'&&<Modal title="核对外部修改" close={()=>setModal(null)} className="memo-modal">
      <div className="memo-diff"><div>当前启用<pre>{markdown(items)}</pre></div><div>外部文件<pre>{doc.externalMarkdown}</pre></div></div>
      {warning&&<p role="alert">{warning}</p>}
      <div className="memo-actions">{(['current','external'] as const).map(source=><button key={source} disabled={disabled}
        onClick={()=>void save(source)}>{source==='external'?'采用外部修改':'保留当前版本'}</button>)}</div>
    </Modal>}
    {review&&<ImportReview key={review.orderId??review.name} source={review} current={rows} tokenLimit={tokenLimit} busy={disabled} error={warning}
      close={()=>{setWarning('');setReview(null);}} accept={(incoming,policy)=>{
        const added=incoming.map(i=>section(i));
        revise(policy==='append'?[...rows,...added]:added,{id:added[0].id,body:false});setReview(null);
      }}/>}
  </section>;
}
