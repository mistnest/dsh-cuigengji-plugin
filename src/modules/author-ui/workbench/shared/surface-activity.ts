import {createContext,useContext,useEffect,type Dispatch,type SetStateAction} from 'react';

/** Kept-mounted editors retain drafts while hidden host tabs and internal
 * utility pages suspend their floating surfaces. */
export const SurfaceActivity=createContext(true);
export const useSurfaceActivity=()=>useContext(SurfaceActivity);

// Only invalidate read models. Editor lifetimes, draft buffers and save queues stay intact.
export function useSurfacePoll(tick:Dispatch<SetStateAction<number>>,period:number) {
  const active=useSurfaceActivity();
  useEffect(()=>{
    if(!active)return;
    const timer=setInterval(()=>{if(!document.hidden)tick(n=>n+1);},period);
    return ()=>clearInterval(timer);
  },[active,tick,period]);
}
