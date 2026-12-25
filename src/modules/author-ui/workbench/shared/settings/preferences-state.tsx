import React,{createContext,useContext,useEffect,useState} from 'react';
import {defaultCanvasLinkStyle,type CanvasLinkStyle} from '../../../../workspace/cards/canvas/link-style.ts';
import {defaultCanvasScrollAction,type CanvasScrollAction} from '../graph-wheel.ts';
import {autoSaveDefaults,autoSavePreferences,type AutoSavePreferences} from './autosave.ts';
export interface Preferences extends AutoSavePreferences {
  fontSize: number; leading: number; directory: boolean; lineNumbers:boolean;
  motion: 'system' | 'reduce';
  canvasLinkStyle: CanvasLinkStyle;
  canvasScrollAction: CanvasScrollAction;
}
export const defaults: Preferences = { ...autoSaveDefaults, fontSize: 18, leading: 1.95, directory: true, lineNumbers:true, motion: 'system', canvasLinkStyle: defaultCanvasLinkStyle, canvasScrollAction: defaultCanvasScrollAction };
const key = 'cuigengji:workbench:preferences:v1';
function read(): Preferences {
  try {
    const p = JSON.parse(localStorage.getItem(key) || '{}');
    return {...autoSavePreferences(p),fontSize: [16,18,20,22].includes(p.fontSize) ? p.fontSize : defaults.fontSize,
      leading: [1.7,1.95,2.2].includes(p.leading) ? p.leading : defaults.leading,
      directory: typeof p.directory === 'boolean' ? p.directory : defaults.directory,
      lineNumbers:typeof p.lineNumbers==='boolean'?p.lineNumbers:defaults.lineNumbers,
      motion: p.motion === 'reduce' ? 'reduce' : 'system',
      canvasLinkStyle: p.canvasLinkStyle === 'classic' ? 'classic' : defaults.canvasLinkStyle,
      canvasScrollAction: p.canvasScrollAction === 'pan' || p.canvasScrollAction === 'zoom' ? p.canvasScrollAction : defaults.canvasScrollAction};
  } catch { return defaults; }
}
const Context = createContext({ preferences: defaults, update: (_: Partial<Preferences>) => {}, error: '' });
export const useWorkbenchPreferences = () => useContext(Context);
export function PreferencesProvider({children}: {children: React.ReactNode}) {
  const [preferences, set] = useState(read), [error, setError] = useState('');
  const update = (next: Partial<Preferences>) => {
    const value={...preferences,...next};
    try {localStorage.setItem(key, JSON.stringify(value)); setError('');}
    catch {setError('当前浏览器无法保存偏好，本次会话仍然生效。');}
    set(value);
    window.dispatchEvent(new CustomEvent('cuigengji:preferences-changed',{detail:{preferences:value}}));
  };
  useEffect(() => {
    const sync = (e: StorageEvent) => {if(e.key === key || e.key===null)set(read());};
    const local = (e:Event) => set((e as CustomEvent).detail?.preferences ?? read());
    window.addEventListener('storage',sync);
    window.addEventListener('cuigengji:preferences-changed',local);
    return ()=>{
      window.removeEventListener('storage',sync);
      window.removeEventListener('cuigengji:preferences-changed',local);
    };
  }, []);
  return <Context.Provider value={{preferences, update, error}}>{children}</Context.Provider>;
}
