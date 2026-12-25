import React,{useLayoutEffect,useRef,useState} from 'react';
import {DOMSerializer,Slice,type Node} from 'prosemirror-model';
import {EditorState,Selection} from 'prosemirror-state';
import {EditorView} from 'prosemirror-view';
import {splitMarkdown} from '../../../../workspace/creative-memory/model.ts';
import {memorySchema,parseBody,writeBody} from './markdown.ts';
import {formats,plugins,pressed} from './commands.ts';

export type BodyTarget={id:string;point?:{left:number;top:number};end?:boolean;pos?:number};
type Props={
  id:string;source:string;label:string;placeholder:string;locked:boolean;
  target?:BodyTarget;activate:(target?:BodyTarget)=>void;
  update:(content:string)=>void;back:()=>void;composition:(active:boolean)=>void;
  split:(before:string,level:1|2|3,title:string,after:string)=>void;
  paste:(before:string,parts:ReturnType<typeof splitMarkdown>,after:string)=>void;
};
const renderer=DOMSerializer.fromSchema(memorySchema);
function render(el:HTMLElement,doc:Node){
  el.replaceChildren(renderer.serializeFragment(doc.content));
  for(const p of el.querySelectorAll('p:empty'))p.append(document.createElement('br'));
}

function insertHeading(state:EditorState,text:string,props:Props){
  const {doc,selection:{$from,$to}}=state;
  if($from.depth!==1||$from.parent.type!==memorySchema.nodes.paragraph||!$from.sameParent($to))return false;
  const lineBreak=(node:Node)=>node.type===memorySchema.nodes.image?'\ufffc':'\n';
  const prefix=$from.parent.textBetween(0,$from.parentOffset,'',lineBreak);
  const start=prefix.lastIndexOf('\n')+1;
  const m=/^(#{1,3}) $/.exec(prefix.slice(start)+text);
  if(!m)return false;
  const rest=$to.parent.textBetween($to.parentOffset,$to.parent.content.size,'',lineBreak);
  const end=rest.indexOf('\n');
  const before=doc.cut(0,start?$from.start()+start-1:$from.before());
  const after=doc.cut(end<0?$to.after():$to.pos+end+1);
  props.split(writeBody(before),m[1].length as 1|2|3,rest.split('\n',1)[0],writeBody(after));
  return true;
}

function pasteMarkdown(view:EditorView,event:ClipboardEvent,props:Props){
  const {doc,selection:{from,to,$from}}=view.state;
  const data=event.clipboardData,text=data?.getData('text/plain').replace(/\r\n?/g,'\n');
  if(!text||view.composing||$from.parent.type.spec.code||data?.getData('text/html').includes('data-pm-slice'))return false;
  const parts=splitMarkdown(text);
  if(parts.some(p=>p.level)){
    props.paste(writeBody(doc.cut(0,from)),parts,writeBody(doc.cut(to)));
    return true;
  }
  const parsed=parseBody(text);
  const inline=parsed.childCount===1&&parsed.firstChild!.type===memorySchema.nodes.paragraph;
  // Ordinary text should inherit the marks at the caret and retain edge spaces.
  const tr=view.state.tr;
  if(inline&&parsed.firstChild!.textContent===text)tr.insertText(text);
  else tr.replaceSelection(new Slice(inline?parsed.firstChild!.content:parsed.content,0,0));
  view.dispatch(tr.scrollIntoView());
  return true;
}

type Bar={left:number;top:number;state:EditorState};
function toolbarPosition(view:EditorView):Bar|undefined{
  const {state,dom}=view,{selection}=state;
  if(!view.hasFocus()||selection.empty||!state.doc.textBetween(selection.from,selection.to).trim())return;
  const start=view.coordsAtPos(selection.from),end=view.coordsAtPos(selection.to);
  const section=dom.closest('.memo-section')!.getBoundingClientRect();
  const bounds=dom.closest('.memo-scroll')!.getBoundingClientRect();
  const center=start.top===end.top?(start.left+end.right)/2:start.left;
  if(end.bottom<bounds.top||start.top>bounds.bottom)return;
  const x=Math.max(bounds.left+124,Math.min(bounds.right-124,center));
  const y=start.top-52<bounds.top?Math.max(start.bottom+8,bounds.top+4):start.top-52;
  return {left:x-section.left,top:y-section.top,state};
}

export function RichBody(props:Props){
  const {source,target,locked}=props;
  const el=useRef<HTMLDivElement>(null),view=useRef<EditorView|null>(null);
  const down=useRef({x:0,y:0});
  const current=useRef(props),cache=useRef<{source:string;doc:Node;state?:EditorState}>();
  const [bar,setBar]=useState<Bar>();
  useLayoutEffect(()=>{current.current=props;});
  // Reuse the document and undo history when only focus changes. Never parse
  // our own transactions back into a live editor (especially during IME).
  useLayoutEffect(()=>{
    if(cache.current?.source===source)return;
    const doc=parseBody(source);
    cache.current={source,doc};
    if(view.current)view.current.updateState(EditorState.create({doc,plugins}));
    else if(!target)render(el.current!,doc);
  },[source,target]);
  useLayoutEffect(()=>{
    const dom=el.current!,saved=cache.current!;
    if(!target){if(!dom.firstChild)render(dom,saved.doc);setBar(undefined);return;}
    let composing=false;
    const position=()=>setBar(toolbarPosition(editor));
    const editor:EditorView=new EditorView({mount:dom},{
      state:saved.state??EditorState.create({doc:saved.doc,plugins}),
      editable:()=>!current.current.locked,
      dispatchTransaction(tr){
        const state=editor.state.apply(tr);
        editor.updateState(state);
        if(tr.docChanged){
          const content=writeBody(state.doc);
          cache.current={source:content,doc:state.doc,state};
          current.current.update(content);
        }
        position();
      },
      handleDOMEvents:{
        compositionstart(){composing=true;current.current.composition(true);return false;},
        compositionend(){composing=false;current.current.composition(false);return false;},
        keydown(_view,event){
          if(!composing&&!event.isComposing&&event.keyCode!==229)return false;
          if(event.ctrlKey||event.metaKey)event.preventDefault();
          return true;
        }
      },
      handleKeyDown(v,event){
        const {doc,selection}=v.state;
        if(event.key==='Backspace'&&selection.empty&&selection.from===1&&doc.childCount===1&&
          doc.firstChild!.type===memorySchema.nodes.paragraph&&!doc.firstChild!.content.size){
          current.current.back();return true;
        }
        return event.key===' '&&!event.ctrlKey&&!event.metaKey&&insertHeading(v.state,' ',current.current);
      },
      handleTextInput(v,_from,_to,text){
        return !composing&&!v.composing&&text.endsWith(' ')&&insertHeading(v.state,text,current.current);
      },
      handlePaste(v,event){return !composing&&pasteMarkdown(v,event,current.current);}
    });
    view.current=editor;
    const {doc}=editor.state;
    const pos=target.point?editor.posAtCoords(target.point)?.pos:target.pos;
    const selection=pos!=null?Selection.near(doc.resolve(Math.min(pos,doc.content.size))):
      target.end?Selection.atEnd(doc):Selection.atStart(doc);
    editor.dispatch(editor.state.tr.setSelection(selection));
    editor.focus();
    const scroller=dom.closest('.memo-scroll')!;
    scroller.addEventListener('scroll',position);
    window.addEventListener('resize',position);
    return ()=>{
      scroller.removeEventListener('scroll',position);
      window.removeEventListener('resize',position);
      if(composing)current.current.composition(false);
      cache.current!.state=editor.state;
      editor.destroy();view.current=null;
    };
  },[target]);
  useLayoutEffect(()=>{view.current?.setProps({editable:()=>!locked});},[locked,target]);
  return <>
    <div ref={el} className="memo-body memo-body-rich" aria-label={props.label} role="textbox" aria-multiline="true"
      data-placeholder={props.placeholder} tabIndex={locked?-1:0}
      onMouseDown={e=>{down.current={x:e.clientX,y:e.clientY};}}
      onKeyUp={e=>{if(!locked&&!target&&e.key==='Tab')props.activate({id:props.id});}}
      onBlur={()=>{if(target)props.activate();}}
      onClick={e=>{
        e.preventDefault();
        const dragged=Math.hypot(e.clientX-down.current.x,e.clientY-down.current.y)>2;
        if(locked||target||dragged&&!window.getSelection()?.isCollapsed)return;
        props.activate({id:props.id,point:{left:e.clientX,top:e.clientY}});
      }}/>
    {target&&bar&&!locked&&<div className="memo-format" role="toolbar" aria-label="正文格式"
      style={{top:bar.top,left:bar.left}} onMouseDown={e=>e.preventDefault()}>
      {formats.map(([name,icon,label,command])=><button type="button" key={name} title={label} aria-label={label}
        aria-pressed={pressed(bar.state,name)} onClick={()=>{
          const v=view.current;
          if(v){command(v.state,v.dispatch,v);v.focus();}
        }}>{icon}</button>)}
    </div>}
  </>;
}
