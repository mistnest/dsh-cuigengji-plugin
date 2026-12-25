import React,{useLayoutEffect,useRef,useState} from 'react';
import {Icon,type IconName} from './icons.tsx';

interface Props {
  label:string; placeholder:string; initial?:string; icon?:IconName; busy:boolean;
  save:(value:string,requestId:string)=>Promise<boolean|undefined>; cancel:()=>void;
}

export function DirectoryInput({label,placeholder,initial='',icon,busy,save,cancel}:Props){
  const input=useRef<HTMLInputElement>(null),pending=useRef(false);
  const request=useRef<{value:string;id:string}|null>(null);
  const [value,setValue]=useState(initial);
  useLayoutEffect(()=>{
    const el=input.current!;
    const focus=()=>{el.focus({preventScroll:true});el.select();el.scrollIntoView({block:'nearest'});};
    focus();
    // A narrow chapter drawer may still be waiting for dialog.show().
    if(document.activeElement!==el){const frame=requestAnimationFrame(focus);return()=>cancelAnimationFrame(frame);}
  },[]);
  const submit=async()=>{
    const name=value.trim();
    if(!name||pending.current||busy)return;
    if(request.current?.value!==name)request.current={value:name,id:crypto.randomUUID()};
    pending.current=true;
    try{
      if(await save(name,request.current.id))cancel();
      else input.current?.focus();
    }finally{pending.current=false;}
  };
  return <div className="directory-inline-input" data-no-drag="true"
    onBlur={e=>{if(!pending.current&&!value.trim()&&!e.currentTarget.contains(e.relatedTarget as Node))cancel();}}
    onKeyDown={e=>{
      e.stopPropagation();
      if(e.nativeEvent.isComposing||e.keyCode===229)return;
      if(e.key==='Escape'&&!pending.current){e.preventDefault();cancel();}
      if(e.key==='Enter'&&e.target===input.current){e.preventDefault();void submit();}
    }}>
    {icon&&<Icon name={icon}/>}
    <input ref={input} aria-label={label} placeholder={placeholder} value={value} readOnly={busy}
      onChange={e=>setValue(e.target.value)}/>
    <button type="button" aria-label={initial?'保存':'创建'} title={initial?'保存':'创建'} disabled={busy||!value.trim()}
      onMouseDown={e=>e.preventDefault()} onClick={()=>void submit()}>✓</button>
    <button type="button" aria-label="取消" title="取消" disabled={busy} onMouseDown={e=>e.preventDefault()} onClick={cancel}>×</button>
  </div>;
}
