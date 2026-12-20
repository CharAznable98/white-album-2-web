// Only foreground consumers publish here. A prefetch becoming visible
// owns a new handle, even when it adopts an existing HTTP request.
export type LoadKind="voice"|"image"|"script"|"movie";
export type LoadFailure="offline"|"timeout"|"network"|"decode"|"integrity"|"blocked"|"unsupported"|"missing"|"unknown";
type Entry={
  id:number;kind:LoadKind; path:string; started:number; fraction?:number;
  failure?:LoadFailure;retry?:()=>void;finish:()=>void;
};
const active=new Map<number,Entry>();
const owners=new Set<()=>void>();
const observers=new Set<()=>void>();
const history:{kind:LoadKind;path:string;reason:LoadFailure;at:number;elapsed:number}[]=[];
let visible:readonly Entry[]=[];
let serial=0;
export function observeLoads(listener:()=>void) {
  observers.add(listener);
  return ()=>{observers.delete(listener);};
}
export const currentLoads=()=>visible;
export const recentFailures=()=>history.map(row=>({...row}));
function publish() {
  visible=Array.from(active.values());
  observers.forEach(f=>f());
}
export function clearLoads() {
  for (const finish of owners) finish();
}
export function beginLoad(kind:LoadKind,path:string) {
  const id=++serial;
  let ended=false,timer:ReturnType<typeof setTimeout>|undefined;
  const finish=()=>{
    if (ended) return;
    ended=true;
    owners.delete(finish);
    clearTimeout(timer);
    if (active.delete(id) && visible.some(e=>e.id===id)) publish();
  };
  owners.add(finish);
  let item:Entry={id,kind,path:path.split(/[?#]/,1)[0].split("/").pop()!.slice(0,96),started:performance.now(),finish};
  // A fast cache hit must never flash on screen or trigger React renders.
  const reveal=()=>{active.set(id,item);publish();};
  timer=setTimeout(reveal,550);
  return {finish,
    progress(done:number,total:number) {
      if (ended || item.failure || !(total>0 && done>=0 && done<=total && Number.isFinite(total))) return;
      const fraction=Math.floor(done*100/total);
      if (fraction===item.fraction) return;
      item={...item,fraction};
      if (active.has(id)) reveal();
    },
    fail(reason:LoadFailure,retry?:()=>void) {
      if (ended || item.failure) return;
      clearTimeout(timer);
      history.push({kind,path:item.path,reason,at:Date.now(),elapsed:Math.round(performance.now()-item.started)});
      if (history.length>32) history.shift();
      item={...item,failure:reason,retry:retry && (()=>{if (!ended) {finish();retry();}})};
      reveal();
      if (kind==="voice") timer=setTimeout(finish,12000);
    },
  };
}
