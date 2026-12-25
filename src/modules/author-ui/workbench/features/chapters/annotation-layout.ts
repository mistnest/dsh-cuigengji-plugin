import {useLayoutEffect,useState,type RefObject} from 'react';
import {domOffset} from './search-editor.ts';
import {manuscriptLineAt,manuscriptLineStarts} from './lines.ts';

export type Passage={start:number;end:number;quote:string};
export type Marker=Passage & {id:string};
type Box={left:number;top:number;width:number;height:number};
export type Mark={id:string;line:number;boxes:Box[];lineEnd:number};

// The DOM normalizes CRLF to LF. Keep the persisted document's exact offsets
// and quote even if the selection spans several imported paragraphs.
export function selectionOf(el:HTMLTextAreaElement,content:string):Passage|null{
  const {selectionStart:a,selectionEnd:b}=el;
  if(a===b||!el.value.slice(a,b).trim()||el.value!==content.replace(/\r\n?/g,'\n'))return null;
  let start=a,end=b;
  if(content.includes('\r\n')){
    for(let i=0;i<end;i++)if(content[i]==='\r'&&content[i+1]==='\n'){
      if(i<start)start++;
      end++;i++;
    }
  }
  return {start,end,quote:content.slice(start,end)};
}

// A single unbroken text node preserves kerning, wrapping and indentation.
// DOM Ranges measure both the highlights and the floating selection control.
export function measureMarks(el:HTMLTextAreaElement,content:string,markers:Marker[]):Mark[]{
  if(!el.clientWidth||!markers.length)return [];
  const doc=el.ownerDocument,style=getComputedStyle(el),mirror=doc.createElement('div');
  mirror.style.cssText='position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;box-sizing:border-box;overflow:hidden;';
  for(const key of ['padding','border','font-family','font-size','font-weight','font-style','font-stretch','font-variant','line-height','letter-spacing','word-spacing','text-indent','text-transform','text-align','white-space','word-break','overflow-wrap','tab-size','direction'])
    mirror.style.setProperty(key,style.getPropertyValue(key));
  mirror.style.width=style.width;
  const text=doc.createTextNode(el.value);
  mirror.append(text);doc.body.append(mirror);
  try{
    const rect=mirror.getBoundingClientRect(),origin=el.parentElement!.getBoundingClientRect(),field=el.getBoundingClientRect();
    const x=field.left-origin.left-rect.left-el.scrollLeft,y=field.top-origin.top-rect.top-el.scrollTop;
    const starts=manuscriptLineStarts(el.value),range=doc.createRange();
    const offset=content.includes('\r\n')?(n:number)=>domOffset(content,n):(n:number)=>n;
    return markers.flatMap(({id,start,end,quote})=>{
      if(content.slice(start,end)!==quote||end>content.length)return [];
      const a=offset(start),b=offset(end);
      if(b>text.length||a>=b)return [];
      range.setStart(text,a);range.setEnd(text,b);
      const boxes=Array.from(range.getClientRects(),r=>({left:r.left+x,top:r.top+y,width:r.width,height:r.height})).filter(r=>r.width>0);
      if(!boxes.length)return [];
      // Start the connector after the last glyph on this visual line. A
      // mid-sentence annotation must never strike through the following text.
      const line=manuscriptLineAt(starts,a),first=boxes[0];
      let lineEnd=first.left+first.width;
      if(boxes.length===1&&b<text.length&&text.data[b]!=='\n'){
        range.setStart(text,b);range.setEnd(text,Math.min(starts[line]??text.length,b+2048));
        for(const r of range.getClientRects()){
          if(Math.abs(r.top+y-first.top)>2)break;
          lineEnd=Math.max(lineEnd,r.right+x);
        }
      }
      return [{id,line,boxes,lineEnd}];
    });
  }finally{mirror.remove();}
}

export function useMarkLayout(ref:RefObject<HTMLTextAreaElement>,content:string,markers:Marker[],appearance:string){
  const [marks,setMarks]=useState<Mark[]>([]);
  useLayoutEffect(()=>{
    const el=ref.current;
    if(!el||!markers.length){setMarks(old=>old.length?[]:old);return;}
    const update=()=>setMarks(measureMarks(el,content,markers));
    update();
    const observer=new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener('scroll',update);
    el.ownerDocument.fonts?.addEventListener('loadingdone',update);
    return()=>{observer.disconnect();el.removeEventListener('scroll',update);el.ownerDocument.fonts?.removeEventListener('loadingdone',update);};
  },[ref,markers,content,appearance]);
  return marks;
}
