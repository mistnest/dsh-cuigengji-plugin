import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useWorkbenchRefresh} from './refresh.tsx';

export function useResource<T>(loader: (signal:AbortSignal) => Promise<T>, deps: React.DependencyList, options: {stable?: boolean; identity?: React.DependencyList} = {}) {
  const refreshRevision = useWorkbenchRefresh().revision;
  const [state, setState] = useState<{value: T | null; error: string; loading: boolean}>({ value: null, error: '', loading: true });
  const [retry, setRetry] = useState(0);
  const request = useRef(0), accepted = useRef(0);
  const scope = useMemo(() => ({}), options.identity || deps), activeScope = useRef<object | null>(null);
  const flight=useRef<{scope:object;controller:AbortController;promise:Promise<T>}|null>(null);
  useLayoutEffect(() => { activeScope.current = scope; return () => {
    activeScope.current=null;
    if(flight.current?.scope===scope){flight.current.controller.abort();flight.current=null;}
  }; }, [scope]);
  const load = (fresh=false):Promise<T> => {
    if(activeScope.current!==scope)return Promise.reject(new DOMException('页面已关闭','AbortError'));
    const previous=flight.current;
    if(previous?.scope===scope){
      // A mutation's readback must start after a pending poll's snapshot.
      if(fresh)return previous.promise.catch(()=>{}).then(()=>load());
      return previous.promise;
    }
    const controller=new AbortController(),token=++request.current;
    const active=()=>activeScope.current===scope && !controller.signal.aborted;
    if(active())setState(s=>({...s,loading:true,error:''}));
    const promise=Promise.resolve().then(()=>loader(controller.signal)).then(value=>{
      if(active() && token>accepted.current){
        accepted.current=token;
        setState(old=>({value:options.stable && JSON.stringify(old.value)===JSON.stringify(value)?old.value:value,loading:false,error:''}));
      }
      return value;
    },error=>{
      if(active())setState(old=>({...old,loading:false,error:error instanceof Error?error.message:String(error)}));
      throw error;
    }).finally(()=>{if(flight.current?.controller===controller)flight.current=null;});
    flight.current={scope,controller,promise};return promise;
  };
  useEffect(() => {
    void load(Boolean(flight.current?.scope===scope)).catch(() => {});
  }, [...deps, retry, refreshRevision]);
  return { ...state, retry: () => setRetry(n => n + 1), reload: () => load(true) };
}
