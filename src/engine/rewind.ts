import type { HistoryLine, SaveBlob } from "./store.ts";

// The session keeps every visible stop via a WeakMap. Persist just the latest
// decision in the visible history and twelve recent lines, never nested logs.
export const MAX_LINES=12;
export const MAX_UNITS=16*1024;
type Points=WeakMap<HistoryLine,SaveBlob>;

export function unpackHistory(history:HistoryLine[]|undefined, points:Points) {
  return (history ?? []).map(line=>{
    // A same-session rewind keeps its original object and WeakMap entry.
    if (!line.stop) return line;
    const {stop,...plain}=line;
    points.set(plain,stop);
    return plain;
  });
}

export function packHistory(history:HistoryLine[], points:Points, activeLine:boolean) {
  const rows=activeLine ? history.slice(-200,-1) : history.slice(-200);
  let remaining=MAX_UNITS;
  let lines=0;
  const attach=(i:number,point:SaveBlob)=>{
    const {history:_,...stop}=point;
    // Preserve full positions in the active save and in-memory history.
    // Serialized rewind rows share a 16K budget. Keep counts there so a
    // snowstorm cannot evict the reader's most recent decision or lines.
    if (stop.weather?.flight) {
      const {flight,...weather}=stop.weather;
      stop.weather=weather;
    }
    const size=JSON.stringify(stop).length;
    if (size>remaining) return;
    remaining-=size;
    rows[i]={...rows[i],stop};
  };
  for(let i=rows.length-1;i>=0;i--){
    const point=points.get(rows[i]);
    if (point?.cursor?.kind==="choice") {
      attach(i,point);
      break;
    }
  }
  for(let i=rows.length-1;i>=0 && lines<MAX_LINES;i--){
    const point=points.get(rows[i]);
    if (point?.cursor?.kind==="line") {
      attach(i,point);
      lines++;
    }
  }
  return rows;
}

export function plainHistory(history?:HistoryLine[]) {
  return history?.map(({stop:_,...row})=>row);
}
