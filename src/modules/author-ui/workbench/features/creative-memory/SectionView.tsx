import React,{useRef} from 'react';
import {splitMarkdown} from '../../../../workspace/creative-memory/model.ts';
import {RichBody,type BodyTarget} from './RichBody.tsx';
import {parseBody} from './markdown.ts';
import {Selection} from 'prosemirror-state';
import {section,type Section} from './editor.ts';

export type Target={id:string;body:boolean;offset?:number;pos?:number};
type Props={
  target?:BodyTarget;activate:(target?:BodyTarget)=>void;
  row:Section;index:number;locked:boolean;
  replace:(items:Section[],focus?:Target)=>void;
  remove:()=>void;
  composition:(active:boolean)=>void;
};
export function SectionView({row,index,locked,replace,remove,composition,target,activate}:Props){
  const ime=useRef(false);
  const heading=row.heading??!!row.title,level=row.level??2;
  const patch=(changes:Partial<Section>,focus?:Target)=>replace([{...row,...changes}],focus);
  function setLevel(value:number){
    if(!value){
      patch({heading:false,title:'',content:[row.title,row.content].filter(Boolean).join('\n'),level:2},
        {id:row.id,body:true});
    }else patch({heading:true,level:value as 1|2|3},{id:row.id,body:false});
  }
  function change(field:HTMLInputElement){
    const value=field.value,caret=field.selectionStart??0;
    const match=!ime.current&&/^(#{1,3}) $/.exec(value.slice(0,caret));
    if(match)patch({title:value.slice(caret),heading:true,level:match[1].length as 1|2|3},{id:row.id,body:false});
    else patch({title:value});
  }
  function split(prior:string,level:1|2|3,title:string,content:string){
    const keep=!!(row.title.trim()||prior.trim());
    const added={...(keep?section():row),title,heading:true,level,content,enabled:row.enabled};
    replace(keep?[{...row,content:prior},added]:[added],{id:added.id,body:false});
  }
  function paste(first:Section,parts:ReturnType<typeof splitMarkdown>,tail:string){
    const list:Section[]=[];
    if(!parts[0].level){
      first.content+=parts[0].content;
      parts=parts.slice(1);
    }
    if(first.title.trim()||first.content.trim())list.push(first);
    for(const {title,level,content} of parts){
      const added=section({title,level,content,enabled:row.enabled});
      if(!list.length)added.id=row.id;
      list.push(added);
    }
    const last=list[list.length-1],pos=Selection.atEnd(parseBody(last.content)).from;
    last.content=[last.content,tail].filter(Boolean).join('\n\n');
    replace(list,{id:last.id,body:true,pos});
  }
  function pasteTitle(e:React.ClipboardEvent<HTMLInputElement>){
    if(ime.current)return;
    const parts=splitMarkdown(e.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n'));
    if(!parts.some(part=>part.level))return;
    e.preventDefault();
    const el=e.currentTarget;
    paste({...row,title:el.value.slice(0,el.selectionStart??0),content:''},parts,
      [el.value.slice(el.selectionEnd??0),row.content].filter(Boolean).join('\n'));
  }
  const shared={
    disabled:locked,
    onCompositionStart:()=>{ime.current=true;composition(true);},
    onCompositionEnd:()=>{ime.current=false;composition(false);},
  };
  return <section className="memo-section" data-id={row.id} data-level={level} data-paused={!row.enabled} data-parent={heading&&!row.content}>
    <details className="menu memo-level">
      <summary aria-label={'第 '+(index+1)+' 节格式'}>{heading?'H'+level:'¶'}</summary>
      <div className="menu-panel" onClick={e=>e.currentTarget.closest('details')?.removeAttribute('open')}>
        {['转为纯段落','一级标题','二级标题','三级标题'].map((name,n)=>
          <button key={name} disabled={locked} onClick={()=>setLevel(n)}>{name}</button>)}
      </div>
    </details>
    {heading&&<input {...shared} className="memo-title" aria-label={'第 '+(index+1)+' 节标题'}
      placeholder="小节标题" value={row.title} onChange={e=>change(e.currentTarget)} onPaste={pasteTitle}
      onKeyDown={e=>{
        if(ime.current||e.nativeEvent.isComposing)return;
        if(e.key==='Enter'){e.preventDefault();activate({id:row.id});}
        if(e.key==='Backspace'&&!row.title&&!row.content){e.preventDefault();remove();}
      }}/>}
    <RichBody id={row.id} label={'第 '+(index+1)+' 节正文'} source={row.content} target={target} activate={activate}
      placeholder={heading?'':'写下希望 AI 记住的内容…'} locked={locked} composition={composition}
      update={content=>patch({content})} split={split}
      paste={(before,parts,after)=>paste({...row,content:before},parts,after)}
      back={()=>heading?patch({},{id:row.id,body:false,offset:row.title.length}):remove()}/>
    <div className="memo-tools">
      <button disabled={locked} className="memo-pause" title={row.enabled?'暂停生效':'恢复生效'}
        onClick={()=>patch({enabled:!row.enabled})}>{row.enabled?'暂停':<><span>已暂停</span><span>恢复</span></>}</button>
      <button disabled={locked} className="memo-delete" onClick={remove}>删除</button>
    </div>
  </section>;
}
