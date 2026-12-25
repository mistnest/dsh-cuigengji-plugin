/** Keep the latest write in memory. Serialization happens only on flush. */
export class DraftBuffer {
  private timer?:ReturnType<typeof setTimeout>;
  private pending?:()=>void;
  schedule(write:()=>void) {
    clearTimeout(this.timer);
    this.pending=write;
    this.timer=setTimeout(this.flush,450);
  }
  flush=()=>{
    clearTimeout(this.timer);
    const write=this.pending;
    this.pending=undefined;
    write?.();
  };
  bind(){
    const hidden=()=>{if(document.visibilityState==='hidden')this.flush();};
    document.addEventListener('visibilitychange',hidden);
    window.addEventListener('pagehide',this.flush);
    window.addEventListener('beforeunload',this.flush);
    return ()=>{
      document.removeEventListener('visibilitychange',hidden);
      window.removeEventListener('pagehide',this.flush);
      window.removeEventListener('beforeunload',this.flush);
      this.flush();
    };
  }
}
