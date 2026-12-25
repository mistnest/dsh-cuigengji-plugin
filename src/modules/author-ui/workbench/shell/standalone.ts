import type {FeatureCall} from '../shared/workspace-state.ts';

interface Sidebar {
  mounted?:{getSnapshot():string|null|undefined};
  hide?(tabId:string):void;
  isExpanded?():boolean;
  toggleExpanded?():void;
}

export function collapseAfterOpen(sidebar:Sidebar|undefined,sessionId:string,tabId:string) {
  if(!sidebar?.hide&&!(sidebar?.isExpanded&&sidebar.toggleExpanded))return undefined;
  return ()=>{
    // The user may have switched conversations while the browser was starting.
    if(sidebar.mounted&&sidebar.mounted.getSnapshot()!==sessionId)return;
    if(sidebar.hide)sidebar.hide(tabId);
    else if(sidebar.isExpanded?.())sidebar.toggleExpanded?.();
  };
}

export async function openStandalone(call:FeatureCall,args:Record<string,unknown>,onOpened?:()=>void) {
  const result=await call('standalone.open',args);
  if(result?.opened!==true)throw new Error('独立窗口尚未接管，请重试');
  try {onOpened?.();} catch { /* A host UI failure cannot undo a successful launch. */ }
}
