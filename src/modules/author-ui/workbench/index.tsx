import React from 'react';
import {LocaleContext,registerLocale} from './locale.ts';
import {Launcher} from './launcher.tsx';
import {openWritingLibrary} from './shared/library-workspace.ts';
import {WorkbenchBoundary} from './shared/WorkbenchBoundary.tsx';
import {WorkbenchRoot,type WorkbenchRPC} from './WorkbenchShell.tsx';
import {createWorkbenchRPC} from './shared/rpc.ts';
import {PetOverlay,PetBoundary} from './features/pet/index.tsx';
import {createRecordsNavigation} from './features/pet/records-navigation.ts';
import {invalidatePetActivity} from './features/pet/activity.ts';
import {SurfaceActivity} from './shared/surface-activity.ts';
import {collapseAfterOpen} from './shell/standalone.ts';
import type {ComposerQuotePayload,ComposerQuoteResult,InsertComposerQuote} from './shared/composer-quote.ts';
export {Workbench} from './WorkbenchShell.tsx';
const ID = 'dsh-cuigengji-plugin';
const PET_ID = 'dsh-cuigengji-pet';
const RPC_ENDPOINT = 'cuigengji/dispatch';
export const inject = ['connection', 'slots', 'sidebarRight', 'sidebarRightTabs', 'locale', 'layout', 'uiWorkspace', 'workspaces','sessions','uiSession'];
export function apply(ctx:any) {
  const lifetime=new AbortController();
  ctx.effect(()=>()=>lifetime.abort());
  const rpc=createWorkbenchRPC((action,args,sessionId,signal)=>ctx.connection.rpc.call('/api',RPC_ENDPOINT,{action,args,sessionId},signal),{signal:lifetime.signal});
  return applyWithRPC(ctx, rpc, {enableQuoteBridge: true});
}

function tryInsertDshQuote(ctx:any, sessionId:string, payload:ComposerQuotePayload):boolean {
  const conversation = typeof ctx.get==='function' ? ctx.get('conversation') : ctx.conversation;
  const inputResolver = conversation?.input;
  if(!inputResolver || typeof inputResolver.for!=='function') return false;
  const resolveSession = (id?:string|null) => {
    if(!id || typeof ctx.sessions?.binding!=='function') return undefined;
    return ctx.sessions.binding(id);
  };
  const binding = resolveSession(sessionId) ?? resolveSession(ctx.sidebarRight?.mounted?.getSnapshot?.());
  if(!binding?.ctx) return false;
  const sessionInput = inputResolver.for(binding.ctx);
  if(!sessionInput || typeof sessionInput.insertQuote!=='function') return false;
  return sessionInput.insertQuote(payload.text, payload.summary) === true;
}

async function copyQuoteFallback(text:string):Promise<ComposerQuoteResult> {
  try {
    if(navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch { /* Ignore clipboard denial and report unavailable. */ }
  return 'unavailable';
}

export function applyWithRPC(ctx:any, rpc:WorkbenchRPC, options?:{enableQuoteBridge?:boolean}) {
  const recordsNavigation = createRecordsNavigation();
  const transport = rpc;
  rpc = async (action, args, sessionId, signal) => {
    const value = await transport(action, args, sessionId, signal);
    if (/^(chapter\.(create|update|replace|delete|restore)|volume\.delete|graph\.(create|update|continue)|planning\.(apply|continue|page\.|group\.)|novel\.(create|import|archive|restore|purge)|binding\.set)/.test(action)) {
      invalidatePetActivity(rpc, action === 'binding.set' || action.startsWith('novel.'));
    }
    return value;
  };
  const t = ctx.locale ? registerLocale(ctx) : (key:string) => ({ title: '催更姬', open: '打开小说目录、正文和设定' } as Record<string,string>)[key];
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: ID, kind: 'cuigengji', keepMounted: true,
    patterns: ['dsh-resource://cuigengji/**'], title: () => t('title'),
  }));
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: ID, order: 40,
    inject: () => ({
      hooks: {novelSession:ctx.sidebarRight.mounted,novelWorkspaces:ctx.workspaces.list},
      openNovel: (sessionId:string) => ctx.sidebarRight.openResource(`dsh-resource://cuigengji/${encodeURIComponent(sessionId)}`),
      revealConversation: () => ctx.layout.selectPanel(null),
      openWorkspace: (id:string,beforeOpen:()=>void) => ctx.uiWorkspace.openWorkspace(id,beforeOpen),
      openLibrary:ctx.workspaces.create ? (beforeOpen:()=>void)=>openWritingLibrary((action,args)=>rpc(action,args as Record<string,unknown>),input=>ctx.workspaces.create(input),(id,before)=>ctx.uiWorkspace.openWorkspace(id,before),beforeOpen) : undefined,
    }),
  }, Launcher));
  const insertQuoteFor = (sessionId:string):InsertComposerQuote => async (payload) => {
    if(tryInsertDshQuote(ctx, sessionId, payload)) return 'inserted';
    return copyQuoteFallback(payload.text);
  };
  if(options?.enableQuoteBridge && ctx.sidebarRight?.mounted) {
    ctx.effect(() => {
      let disposed = false;
      let activeController: AbortController | null = null;
      let activeSession = '';
      const startLoop = (sessionId:string) => {
        activeController?.abort();
        activeController = null;
        activeSession = sessionId;
        if(!sessionId || disposed) return;
        const controller = new AbortController();
        activeController = controller;
        void (async () => {
          while(!disposed && !controller.signal.aborted) {
            try {
              const result = await rpc('composer.quote.pull', {waitMs: 15_000}, sessionId, controller.signal);
              const items = Array.isArray(result?.items) ? result.items : [];
              for(const item of items) {
                if(typeof item?.text === 'string') {
                  tryInsertDshQuote(ctx, sessionId, {
                    text: item.text,
                    summary: item.summary,
                    focusComposer: item.focusComposer,
                  });
                }
              }
            } catch(error:any) {
              if(disposed || controller.signal.aborted) return;
              if(error?.code === 'INVALID_INPUT' || error?.code === 'SESSION_REQUIRED') return;
              await new Promise<void>(resolve => {
                const timer = setTimeout(resolve, 2500);
                controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, {once: true});
              });
            }
          }
        })();
      };
      const syncSession = () => {
        const next = ctx.sidebarRight.mounted.getSnapshot?.() || '';
        if(next !== activeSession) startLoop(next);
      };
      syncSession();
      const unsubscribe = ctx.sidebarRight.mounted.subscribe?.(syncSession);
      return () => {
        disposed = true;
        activeController?.abort();
        unsubscribe?.();
      };
    });
  }
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: ID,
  }, (props:any) => <WorkbenchBoundary key={props.sessionId}><WorkbenchTab {...props} sidebarRight={ctx.sidebarRight} locale={ctx.locale} rpc={rpc} recordsNavigation={recordsNavigation} insertQuoteFor={insertQuoteFor}/></WorkbenchBoundary>));
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: `${PET_ID}-overlay`, order: 45,
    inject: () => ({
      // mounted is the public on-screen session even with the sidebar closed.
      // retainedBy.mainView is a lifetime count, not the selected conversation.
      hooks: { mounted: ctx.sidebarRight.mounted },
      rpc,
      openConversation:(id:string)=>{ctx.uiWorkspace.openSession(id);ctx.layout.selectPanel(null);},
      openPet: () => {
        const sessionId = ctx.sidebarRight.mounted.getSnapshot();
        if (sessionId) {
          recordsNavigation.request(sessionId);
          ctx.sidebarRight.openResource(`dsh-resource://cuigengji/${encodeURIComponent(sessionId)}`);
        }
      },
    }),
  }, (props:any) => <PetBoundary><PetOverlay useMounted={props.useMounted} openPet={props.openPet} openConversation={props.openConversation} rpc={props.rpc} useSessionStatus={props.useSessionStatus}/></PetBoundary>));
}

function WorkbenchTab(props:any) {
  const tab = props.useTabInfo();
  const address = tab.tab.navigation.address;
  const sessionId = decodeURIComponent(address.slice(address.lastIndexOf('/') + 1));
  const tabId=tab.tab.id;
  const collapse=collapseAfterOpen(props.sidebarRight,sessionId,tabId);
  // A reused tab, a hidden panel or an unmounted origin cannot acknowledge an old launch.
  const owner=React.useRef<symbol|null>(null);
  const identity=React.useMemo(()=>Symbol(),[sessionId,tabId,tab.tab.visible]);
  React.useLayoutEffect(()=>{
    if(tab.tab.visible!==false)owner.current=identity;
    return ()=>{owner.current=null;};
  },[identity]);
  const onStandaloneOpened=collapse?()=>{if(owner.current===identity)collapse();}:undefined;
  const onInsertQuote=React.useMemo(()=>props.insertQuoteFor?props.insertQuoteFor(sessionId):undefined,[props.insertQuoteFor,sessionId]);
  return <LocaleContext.Provider value={props.locale}><SurfaceActivity.Provider value={tab.tab.visible!==false}><WorkbenchRoot key={sessionId} sessionId={sessionId} rpc={props.rpc} recordsNavigation={props.recordsNavigation} onStandaloneOpened={onStandaloneOpened} onInsertQuote={onInsertQuote}/></SurfaceActivity.Provider></LocaleContext.Provider>;
}
