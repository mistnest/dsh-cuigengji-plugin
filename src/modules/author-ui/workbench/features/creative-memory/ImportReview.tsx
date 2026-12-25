import React,{useState} from 'react';
import {Modal} from '../../shared/Modal.tsx';
import {estimateTokens,effectiveText,memoryBudgetMessage,memoryLimit,splitMarkdown,type MemoryInput} from '../../../../workspace/creative-memory/model.ts';

export interface ImportSource {
  name:string;
  items:MemoryInput[];
  raw?:string;
  books?:boolean;
  orders?:{name:string;id:string}[];
  orderId?:string;
  choose?:(id:string)=>void;
}
export function ImportReview({source,current,tokenLimit=memoryLimit,close,accept,busy,error}:{source:ImportSource;current:MemoryInput[];tokenLimit?:number;close:()=>void;
  accept:(items:MemoryInput[],policy:string)=>void;busy:boolean;error:string}){
  const [policy,setPolicy]=useState('append');
  const [split,setSplit]=useState(!!source.raw&&/\.md$/i.test(source.name));
  const [changes,setChanges]=useState<Record<number,boolean>>({});
  const rows=split&&source.raw?splitMarkdown(source.raw):source.items;
  const items=rows.map((i,n)=>({...i,enabled:changes[n]??i.enabled}));
  const tokens=estimateTokens(effectiveText(policy==='append'?[...current,...items]:items));
  const overLimit=tokenLimit>0&&tokens>tokenLimit;
  return <Modal title="导入记忆" close={close} className="memo-modal">
    <div className="memo-stack">
      <strong>{source.name} · 共 {items.length} 节</strong>
      {source.orders&&source.orders.length>1&&<label>{source.books?'来源作品':'排列方案'} <select value={source.orderId} onChange={e=>source.choose?.(e.target.value)}>
        {source.orders.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
      {source.raw&&<label>文本拆分 <select value={split?'split':'whole'} onChange={e=>{setChanges({});setSplit(e.target.value==='split');}}>
        <option value="whole">整篇导入</option><option value="split">按标题拆分</option></select></label>}
      {!!current.length&&<label>导入方式 <select value={policy} onChange={e=>setPolicy(e.target.value)}>
        <option value="append">追加到末尾</option><option value="replace">替换全部记忆</option></select></label>}
      <p>未勾选的小节会暂停。导入后，点击文档右上角的「保存」生效。</p>
      {rows.map((i,n)=><label className="memo-choice" key={n}>
        <input type="checkbox" checked={items[n].enabled} onChange={e=>setChanges({...changes,[n]:e.target.checked})}/>
        <span>{i.title&&<strong>{i.title}　</strong>}<small>{i.enabled?'原已启用':'原已停用'}</small><br/>{i.content}</span>
      </label>)}
      <div>{tokenLimit>0?`导入后约 ${tokens.toLocaleString()} / ${tokenLimit.toLocaleString()} Tokens`:`导入后约 ${tokens.toLocaleString()} Tokens（不限制）`}</div>
      {(overLimit||error)&&<div role="alert">{error||memoryBudgetMessage(tokenLimit)}</div>}
      <div className="memo-actions"><button onClick={close}>取消</button>
        <button className="primary" disabled={busy||overLimit||!items.length} onClick={()=>accept(items,policy)}>确认导入</button></div>
    </div>
  </Modal>;
}
