import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useText } from './locale.ts';

type DialogResult = string | boolean | {name:string;summary:string} | null;
interface DialogAPI { askFolder(name:string,summary:string):Promise<{name:string;summary:string}|null>; ask(label: string, value?: string): Promise<string | null>; confirm(label: string): Promise<boolean>;dismiss():void }
interface DialogState { kind: 'prompt' | 'confirm'; label: string; value: string; summary?:string }
const DialogContext = createContext<DialogAPI | null>(null);
export const useDialog = () => { const value = useContext(DialogContext); if (!value) throw new Error('DialogProvider is required'); return value; };

export function DialogProvider({ children }: {children: React.ReactNode}) {
  const t = useText();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const pending = useRef<{kind: DialogState['kind'];resolve: (value: DialogResult) => void} | null>(null);
  const element = useRef<HTMLDialogElement>(null);
  const finish = useCallback((value: DialogResult) => {
    const current = pending.current;
    pending.current = null;
    setDialog(null);
    current?.resolve(value);
  }, []);
  const request = useCallback((kind: DialogState['kind'], label: string, value = '', summary?:string) => new Promise<DialogResult>(resolve => {
    pending.current?.resolve(pending.current.kind === 'prompt' ? null : false);
    pending.current = { kind, resolve };
    setDialog({ kind, label, value, summary });
  }), []);
  useEffect(() => () => {
    pending.current?.resolve(pending.current.kind === 'prompt' ? null : false);
    pending.current = null;
  }, []);
  useEffect(() => {
    if (dialog && element.current && !element.current.open) element.current.showModal();
  }, [dialog]);
  return <DialogContext.Provider value={{ askFolder:async (name,summary)=>{
      const value=await request('prompt','文件夹名称',name,summary);
      return typeof value==='object'?value:null;
    }, ask: (label, value = '') => request('prompt', label, value) as Promise<string | null>, confirm: label => request('confirm', label) as Promise<boolean>,dismiss:()=>{if(pending.current)finish(pending.current.kind==='prompt'?null:false);} }}>
    {children}
    {dialog && <dialog ref={element} className="cuigengji cuigengji-dialog" aria-label={dialog.label}
      onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') event.preventDefault(); }}
      onCancel={event => { event.preventDefault(); finish(dialog.kind === 'prompt' ? null : false); }}>
      <form onSubmit={event => { event.preventDefault(); finish(dialog.kind === 'prompt' ? (dialog.summary===undefined?dialog.value:{name:dialog.value,summary:dialog.summary}) : true); }}>
        <p>{dialog.label}</p>
        {dialog.kind === 'prompt' && <input autoFocus aria-label="输入值" value={dialog.value} onChange={event => setDialog(current => current && ({ ...current, value: event.target.value }))} />}
        {dialog.summary!==undefined && <input aria-label="文件夹副标题" placeholder="副标题（可选）" value={dialog.summary} onChange={event=>setDialog(current=>current&&({...current,summary:event.target.value}))}/>}
        <div className="row">
          <button type="button" autoFocus={dialog.kind === 'confirm'} onClick={() => finish(dialog.kind === 'prompt' ? null : false)}>{t('cancel')}</button>
          <button type="submit">{t('confirm')}</button>
        </div>
      </form>
    </dialog>}
  </DialogContext.Provider>;
}
