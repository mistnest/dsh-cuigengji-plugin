const editable='input,textarea,[contenteditable="true"],.ProseMirror';

/** Cancel browser defaults only. The canvas and editors still receive their events. */
export function installAppGestureGuards(host:Window=window) {
  const controller=new AbortController();
  const {signal}=controller;
  const within=(event:Event,selector:string)=>(event.target as Element|null)?.closest?.(selector);
  const selected=()=>host.getSelection()?.toString().trim();

  host.addEventListener('contextmenu',event=>{
    if(event.defaultPrevented||within(event,editable)||selected())return;
    event.preventDefault();
  },{signal});

  const guardButton=(event:MouseEvent)=>{
    if(event.button===3||event.button===4||
      (event.type==='mousedown'&&event.button===1&&!within(event,'a[href]')))event.preventDefault();
  };
  for(const type of ['mousedown','mouseup','auxclick'] as const)
    host.addEventListener(type,guardButton,{capture:true,signal});

  host.addEventListener('keydown',event=>{
    const key=event.key.toLowerCase();
    if(event.altKey&&(key==='arrowleft'||key==='arrowright'))event.preventDefault();
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&['p','s','=','+','-','0'].includes(key))event.preventDefault();
  },{capture:true,signal});

  // Bubble after the canvas has applied its own pointer-anchored zoom.
  host.addEventListener('wheel',event=>{
    if(event.ctrlKey||event.metaKey)event.preventDefault();
  },{passive:false,signal});
  host.addEventListener('dragstart',event=>{
    if(event.defaultPrevented||within(event,'[draggable="true"]'))return;
    if(within(event,'img')||!selected())event.preventDefault();
  },{signal});
  return ()=>controller.abort();
}
