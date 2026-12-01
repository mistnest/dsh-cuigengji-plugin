import {fork} from 'node:child_process';
import {once} from 'node:events';
export function worker(t,root,mode,point=''){
  const child=fork(new URL('./storage-worker.mjs',import.meta.url),[root,mode,String(point)],{stdio:['ignore','ignore','pipe','ipc'],execArgv:[],windowsHide:true});
  const exit=once(child,'exit');
  let errors='';child.stderr.on('data',data=>errors+=data);
  const message=once(child,'message').then(([data])=>data);
  const result=Promise.race([message,exit.then(([code])=>{throw Error('worker exited '+code+' '+errors);})]);
  result.catch(()=>{});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exit;}});
  return {child,result,exit,kill:async()=>{child.kill('SIGKILL');await exit;}};
}
