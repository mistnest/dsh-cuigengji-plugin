import {useWorkbenchPreferences} from '../../shared/preferences.tsx';
import {useEffect,useLayoutEffect,useMemo,useSyncExternalStore} from 'react';
import {trackActiveDraft,useDraftScope} from '../../shared/state.ts';
import {chapterDraftKey, openChapterDraft} from './draft-sessions.ts';
import type {Chapter} from './sync.ts';

export function useChapterSync({novelId,chapterId,initial,latest,read,write,onSaved}: {
  novelId:string;chapterId:string;initial:Chapter;latest?:{revision:number};
  read:()=>Promise<Chapter>;write:(value:Chapter,base:Chapter,requestId:string)=>Promise<Partial<Chapter>>;onSaved:()=>void;
}){
  const {preferences:{autoSaveMode,autoSaveDelayMs}}=useWorkbenchPreferences();
  const scope = useDraftScope();
  const key = chapterDraftKey(scope, novelId, chapterId);
  const controller = useMemo(() => openChapterDraft(key, initial, {read, write, onSaved}), [key]);
  controller.options={...controller.options,read,write,onSaved};
  const state=useSyncExternalStore(controller.subscribe,controller.snapshot,controller.snapshot);
  const unsaved=controller.dirty||state.phase==='conflict'||state.phase==='error';
  useEffect(()=>{trackActiveDraft(key,unsaved);return()=>trackActiveDraft(key,false);},[key,unsaved]);
  useLayoutEffect(()=>controller.configure(autoSaveMode,autoSaveDelayMs),[controller,autoSaveMode,autoSaveDelayMs]);
  useLayoutEffect(()=>{
    const unbind=controller.drafts.bind();
    return ()=>{unbind();void controller.leave();};
  },[controller]);
  // ChapterLoader also refreshes on focus/reveal. Reconcile its snapshot with any
  // restored or cached draft through the same guarded three-way merge as a poll.
  useLayoutEffect(()=>{void controller.refresh(initial);},[controller,initial]);
  useEffect(()=>{if(latest&&latest.revision>controller.state.base.revision)void controller.refresh();},[controller,latest?.revision,state.base.revision]);
  useEffect(()=>{
    const online=()=>void controller.online();
    const leave=(event:BeforeUnloadEvent)=>{if(controller.dirty||controller.state.phase==='saving'||controller.state.phase==='error'){if(controller.mode!=='manual')void controller.flush();event.preventDefault();event.returnValue='';}};
    window.addEventListener('online',online);window.addEventListener('beforeunload',leave);
    return()=>{window.removeEventListener('online',online);window.removeEventListener('beforeunload',leave);};
  },[controller]);
  return {...state,dirty:controller.dirty,change:controller.change,accept:controller.accept,rebase:controller.rebase,save:controller.saveNow,ensureSaved:controller.prepareRemoval,composition:controller.composition};
}
