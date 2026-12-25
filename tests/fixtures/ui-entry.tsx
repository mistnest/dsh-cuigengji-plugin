import React from 'react';
import {createRoot} from 'react-dom/client';
import {Workbench} from '../../src/modules/author-ui/workbench/index.tsx';
import {createWorkbenchRPC} from '../../src/modules/author-ui/workbench/shared/rpc.ts';
import {mountSidebarHost} from './sidebar-host.tsx';

if ('hostDispatch' in window) {
  localStorage.setItem('cuigengji:workbench:preferences:v1', JSON.stringify({autoSaveMode:'manual'}));
  mountSidebarHost(createWorkbenchRPC((action, args, sessionId) =>
    window.hostDispatch({action, args, sessionId})));
} else {
  const rpc = async (action, args, sessionId) => {
    const response = await fetch('/dispatch', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({action, args, sessionId}),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    return result;
  };
  const onInsertQuote = async (payload: any) => {
    const hook = (window as any).__onInsertQuote;
    if (typeof hook === 'function') return hook(payload);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload.text);
        return 'copied' as const;
      }
    } catch { /* Ignore */ }
    return 'unavailable' as const;
  };
  createRoot(document.getElementById('root')!).render(<Workbench sessionId="production-preview" rpc={rpc} onInsertQuote={onInsertQuote}/>);
}
