import {useCallback, useLayoutEffect, useRef, useState, type RefObject} from "react";
import "./portrait.css";

// Sample the finished stage, including any transition, without loading the
// art twice or reading pixels back into JavaScript. Never run a second clock.
export function usePortrait(source:RefObject<HTMLCanvasElement>,enabled:boolean) {
  const [query]=useState(()=>matchMedia("(orientation: portrait) and (min-height: 500px)"));
  const [portrait,setPortrait]=useState(query.matches);
  const field=useRef<HTMLCanvasElement>(null);
  const active=portrait && enabled;
  const sample=useCallback(()=>{
    const dest=field.current,scene=source.current;
    if (!dest || !scene || document.hidden) return;
    const ctx=dest.getContext("2d");
    if (!ctx) return;
    ctx.globalCompositeOperation="copy";
    ctx.imageSmoothingQuality="medium";
    ctx.drawImage(scene,0,0,dest.width,dest.height);
  },[source]);
  useLayoutEffect(()=>{
    const update=()=>setPortrait(query.matches);
    query.addEventListener("change",update);
    update();
    return ()=>query.removeEventListener("change",update);
  },[query]);
  useLayoutEffect(()=>{
    if (!active) return;
    sample();
    const canvas=field.current!;
    canvas.addEventListener("contextrestored",sample);
    return ()=>canvas.removeEventListener("contextrestored",sample);
  },[active,sample]);
  return {sample,field:active && <canvas ref={field} width={10} height={6} className="portrait-field" aria-hidden="true"/>};
}
