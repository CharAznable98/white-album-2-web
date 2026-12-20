import { useEffect, useRef } from "react";
import { bgUrl, getImage, loadManifest } from "../engine/manifest";
import { titleSnow } from "../engine/weather";
import { WeatherParticles } from "../engine/weatherParticles";

export function TitleSnow() {
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const ctx=canvas.current?.getContext("2d");
    if (!ctx) return;
    // Both native profiles simulate at 60 Hz. Browsers don't report the
    // 1700 MHz cutoff, so use the lighter profile on touch / small CPUs.
    const light=matchMedia("(pointer: coarse)").matches || navigator.hardwareConcurrency<=4;
    const field=titleSnow(!light);
    const particles=new WeatherParticles();
    const motion=matchMedia("(prefers-reduced-motion: reduce)");
    const interval=1000/(light ? 30 : 60);
    let disposed=false, frame=0, retry=0, last=0, next=0;
    let detach=()=>{};

    // The app already loaded the manifest before mounting the title.
    void loadManifest().then(m=>{
      if (disposed) return;
      const url=bgUrl(m,"root","weather");
      if (!url) return;
      const draw=(now:number)=>{
        frame=0;
        const elapsed=last ? now-last : 0;
        if (!last || now>=next-.5) {
          ctx.clearRect(0,0,1280,720);
          particles.draw(ctx,field,Math.min(6,elapsed*60/1000),m,"root");
          // Preserve the remaining fraction on 90 / 144 Hz displays.
          next=(!last || now-next>=interval ? now : next)+interval;
          last=now;
        }
        if (!motion.matches) frame=requestAnimationFrame(draw);
      };
      let covered=!!document.querySelector(".overlay,dialog[open]");
      const sync=()=>{
        cancelAnimationFrame(frame);
        clearTimeout(retry);
        last=0;
        if (document.hidden || covered) return;
        const image=getImage(url);
        if (image) draw(performance.now());
        else if (image===null) retry=window.setTimeout(sync,100);
      };
      // Observe only changes that can open or close a modal. No polling
      // while a title movie, gallery or save dialog is covering the field.
      const observer=new MutationObserver(()=>{
        const blocked=!!document.querySelector(".overlay,dialog[open]");
        if (blocked===covered) return;
        covered=blocked;
        sync();
      });
      observer.observe(document.body,{subtree:true,childList:true,attributeFilter:["open"]});
      motion.addEventListener("change",sync);
      document.addEventListener("visibilitychange",sync);
      window.addEventListener("online",sync);
      detach=()=>{
        observer.disconnect();
        motion.removeEventListener("change",sync);
        document.removeEventListener("visibilitychange",sync);
        window.removeEventListener("online",sync);
      };
      sync();
    }).catch(()=>{}); // Decorative snow never blocks the title.

    return ()=>{
      disposed=true;
      detach();
      cancelAnimationFrame(frame);
      clearTimeout(retry);
    };
  },[]);
  return <canvas ref={canvas} className="title-snow" aria-hidden="true" width="1280" height="720" />;
}
