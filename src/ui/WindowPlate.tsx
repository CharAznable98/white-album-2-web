import {forwardRef, useImperativeHandle, useLayoutEffect, useRef} from "react";

export interface HeldWindow {
  novel:boolean;
  frames?:number;
  height:number;
}

// The client hides text and speaker immediately. Its backing window has a
// separate linear animation, which can overlap scene changes and waits.
export type WindowTick=(ms:number)=>void;
export const WindowPlate=forwardRef<WindowTick,{
  novel:boolean;frames?:number;animated:boolean;paused:boolean;
}>(function WindowPlate({novel,frames,animated,paused},ref) {
  const plate=useRef<HTMLDivElement>(null);
  const animation=useRef<{effect:Animation;duration:number;elapsed:number}>();
  // Seek the linear effect on the stage's visible time. A compositor timeline
  // otherwise runs through background suspension and long decoding frames
  // while the script and background fade advance by at most 100 ms.
  useImperativeHandle(ref,()=>ms=>{
    const current=animation.current;
    if (paused || !current || current.elapsed>=current.duration) return;
    current.elapsed=Math.min(current.duration,current.elapsed+ms);
    current.effect.currentTime=current.elapsed;
  },[paused]);
  useLayoutEffect(()=>{
    const el=plate.current!;
    const closing=frames!==undefined;
    // Re-enabling animations after skip keeps a fully open window open.
    const from=el.style.opacity ? Number(getComputedStyle(el).opacity) : closing ? 1 : 0;
    animation.current?.effect.cancel();
    animation.current=undefined;
    const to=closing ? 0 : 1;
    el.style.opacity=String(to);
    const duration=(frames??(novel?30:15))*1000/60;
    if (animated && duration>0 && from!==to && el.animate) {
      const effect=el.animate([{opacity:from},{opacity:to}],{duration,easing:"linear"});
      effect.pause();
      effect.currentTime=0;
      animation.current={effect,duration,elapsed:0};
    }
  },[novel,frames,animated]);
  return <div className="window-plate" ref={plate} aria-hidden="true"/>;
});
