import React from 'react';
import type {NodeIndex,Point} from '../../../../workspace/planning/types.ts';
import {CanvasCard} from '../../shared/EntryCard.tsx';
export function SceneCard({node,point,selected,dragProps,inPort,outPort,muted=false,onStatus,busy}: {
  node:NodeIndex;point:Point;selected:boolean;dragProps:React.HTMLAttributes<HTMLElement>;
  inPort:React.ButtonHTMLAttributes<HTMLButtonElement>;outPort:React.ButtonHTMLAttributes<HTMLButtonElement>;
  muted?:boolean;busy:boolean;onStatus:(next:NodeIndex['status'])=>void;
}) {
  return <CanvasCard id={node.id} title={node.title} summary={node.summary} point={point} selected={selected} tone={node.status} {...{dragProps,inPort,outPort}} className={`scene-card state-${node.status} ${node.status==='dropped'?'is-dropped':''} ${muted?'card-muted':''}`} footer={<><button type="button" data-no-drag="true" disabled={busy}
    className={'planning-state state-'+node.status}
    onClick={e=>{e.stopPropagation();onStatus(node.status==='written'||node.status==='dropped'?'selected':'written')}}
    onDoubleClick={e=>e.stopPropagation()}
    title={node.status==='written'?'标为待写':node.status==='dropped'?'恢复待写':'标为已写'}>
    {node.status==='written'?'✓ 已写':node.status==='dropped'?'已作废':'○ 待写'}
  </button>{node.chapterRefs.length>0&&<small>{node.chapterRefs.length} 章引用</small>}</>}/>;
}
