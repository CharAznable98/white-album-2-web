import { useCallback, useEffect, useRef, useState } from "react";
import type { Settings } from "../engine/store";
import {effectiveType,network} from "../engine/network";
import {beginLoad} from "../engine/loadStatus";

type Status = "waiting" | "playing" | "blocked" | "failed";

type MovieProps = {src:string;onFinish:()=>void;inactive?:boolean;onBuffered?:(ready:boolean,remainingMs?:number)=>void};

// The skip button can uncover the menu at exactly the same coordinates,
// or another film. The stage outlives this player. Keep the guard local
// to that stage and retire it on the next distinct contact, without a timer.
function guardSkipRepeat(stage:HTMLElement,x:number,y:number,at:number) {
  const release=new AbortController();
  const options={capture:true,signal:release.signal};
  let repeat=false;
  stage.addEventListener("pointerdown",e=>{
    if (!e.isPrimary) return;
    if (e.pointerType!=="touch" || e.timeStamp-at>=260 || Math.hypot(e.clientX-x,e.clientY-y)>=32) {
      release.abort();
      return;
    }
    repeat=true;
    e.preventDefault();
    e.stopPropagation();
  },options);
  // Touch browsers may synthesize a click even after a cancelled down.
  stage.addEventListener("click",e=>{
    if (!repeat || !e.detail) return;
    repeat=false;
    e.preventDefault();
    e.stopPropagation();
  },options);
}

export function StoryMovie({src,onFinish,onBuffered,quality,inactive=false}:MovieProps & {quality:Settings["movieQuality"]}) {
  const id=/mv(\d{3})\.mp4$/i.exec(src)?.[1];
  const film=id && __FILMS__[id];
  const connection=network();
  const worker=navigator.serviceWorker?.controller;
  const canStream=!!(film && navigator.onLine && worker && import.meta.env.PROD &&
    new URL(worker.scriptURL).searchParams.get("v")===String(__BUILD__));
  const [high,setHigh]=useState(()=>canStream && (quality==="high" ||
    (quality==="auto" && !connection?.saveData && connection?.type!=="cellular" &&
     !/2g|3g/.test(effectiveType(connection)??"") &&
     (connection?.type==="wifi" || !matchMedia("(pointer: coarse)").matches))));
  const offset=useRef(0);
  const change=useCallback((seconds:number)=>{
    onBuffered?.(false);
    offset.current=Number.isFinite(seconds) ? seconds : 0;
    setHigh(!high);
  },[high,onBuffered]);
  return <MoviePlayer key={high?"high":"standard"} src={high?"film/"+film+".mp4":src} onFinish={onFinish}
    inactive={inactive} onBuffered={onBuffered} high={high} start={offset.current} switchSource={canStream || high ? change : undefined} />;
}

function MoviePlayer({src,onFinish,onBuffered,start,high,switchSource,inactive}:MovieProps & {
  start:number;high:boolean;switchSource?:(seconds:number)=>void;
}) {
  const ref=useRef<HTMLVideoElement>(null);
  const offset=useRef(start);
  const [status,setStatus]=useState<Status>("waiting");
  const [slow,setSlow]=useState(false);
  const [visible,setVisible]=useState(()=>!document.hidden);
  const version=useRef(0);
  const finished=useRef(false);
  const preloadFailed=useRef(false);
  // Native media controls and the OS may pause independently of our
  // visibility handler. A tap should offer to resume, never skip that pause.
  const paused=useCallback((v:HTMLVideoElement)=>{
    if (document.hidden || !v.paused || v.ended || v.error || finished.current) return;
    setStatus(s=>s==="failed" ? s : "blocked");
  },[]);
  const failed=useCallback(()=>{
    if (high && switchSource) switchSource(offset.current);
    else setStatus("failed");
  },[high,switchSource]);
  const finish=useCallback(()=>{
    if (finished.current) return;
    finished.current=true;
    onFinish();
  },[onFinish]);
  const play=useCallback(async (reload=false)=>{
    const v=ref.current;
    if (!v || finished.current) return;
    const id=++version.current;
    setStatus("waiting");
    setSlow(false);
    if (reload) v.load();
    try { await v.play(); }
    catch (e) {
      if (id!==version.current) return;
      if (e instanceof DOMException && e.name==="NotAllowedError") setStatus("blocked");
      else if (e instanceof DOMException && e.name==="AbortError" && v.paused && !v.error) paused(v);
      else failed();
    }
  },[failed,paused]);
  useEffect(()=>{
    const v=ref.current!;
    // Pausing alone leaves the movie buffering after skip or quality switch.
    // Keep the Range transfer only when handing this element to the player.
    const release=()=>{
      if (!v.isConnected) {
        v.removeAttribute("src");
        v.load();
      }
    };
    if (inactive) return release;
    const begin=()=>{
      const reload=preloadFailed.current;
      preloadFailed.current=false;
      void play(reload);
    };
    let resume=document.hidden;
    setVisible(!document.hidden);
    if (!resume) begin();
    const visibility=()=>{
      setVisible(!document.hidden);
      if (document.hidden) {
        resume=!v.paused && !v.ended;
        if (resume) { version.current++; v.pause(); }
      } else if (resume) { resume=false; begin(); }
      else paused(v);
    };
    document.addEventListener("visibilitychange",visibility);
    return ()=>{
      document.removeEventListener("visibilitychange",visibility);
      version.current++;
      v.pause();
      release();
    };
  },[play,inactive,paused]);
  useEffect(()=>{
    if (inactive || !visible || status!=="waiting" || slow) return;
    const timer=setTimeout(()=>{
      if (!document.hidden) high ? failed() : setSlow(true);
    },10000);
    return ()=>clearTimeout(timer);
  },[status,slow,high,failed,inactive,visible]);
  const manual=status==="blocked" || status==="failed" || (status==="waiting" && slow);
  useEffect(()=>{
    const video=ref.current;
    if (inactive || !visible || !video || manual || status!=="waiting") return;
    const task=beginLoad("movie",src);
    const update=()=>{
      if (!Number.isFinite(video.duration)) return;
      let buffered=0;
      for(let i=0;i<video.buffered.length;i++) buffered+=video.buffered.end(i)-video.buffered.start(i);
      if (buffered>0) task.progress(buffered,video.duration);
    };
    update();
    video.addEventListener("progress",update);
    return ()=>{video.removeEventListener("progress",update);task.finish();};
  },[inactive,visible,status,manual,src]);
  const activate=()=>manual ? void play(status!=="blocked") : finish();
  useEffect(()=>{
    if (inactive) return;
    const key=(e:KeyboardEvent)=>{
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey ||
          document.querySelector(".overlay, dialog[open]")) return;
      if (e.key==="Escape") { e.preventDefault(); finish(); }
      else if (!(e.target instanceof HTMLButtonElement) && (e.key===" " || e.key==="Enter")) {
        e.preventDefault(); activate();
      }
    };
    window.addEventListener("keydown",key);
    return ()=>window.removeEventListener("keydown",key);
  });
  const touch=useRef<{id:number;x:number;y:number;at:number;button:Element|null;
    width:number;height:number;cancelled:boolean}>();
  const track=(e:React.PointerEvent)=>{
    const p=touch.current;
    if (!p || p.id!==e.pointerId) return;
    if (e.type==="pointercancel" || e.timeStamp-p.at>=600 ||
        Math.hypot(e.clientX-p.x,e.clientY-p.y)>10) p.cancelled=true;
  };
  const skip=(e:React.MouseEvent<HTMLElement>)=>{
    e.stopPropagation();
    const p=touch.current,stage=e.currentTarget.closest<HTMLElement>(".stage");
    if (stage && p && e.detail) guardSkipRepeat(stage,p.x,p.y,e.timeStamp);
    finish();
  };
  return <div hidden={inactive} className={inactive?undefined:"videohole"} onClick={inactive?undefined:manual?activate:skip}
    onPointerDown={e=>{
      if (!e.isPrimary) { if (touch.current) touch.current.cancelled=true; return; }
      touch.current=e.pointerType==="touch"?{id:e.pointerId,x:e.clientX,y:e.clientY,at:e.timeStamp,
        width:innerWidth,height:innerHeight,button:(e.target as Element).closest("button"),cancelled:false}:undefined;
    }}
    onPointerMove={track} onPointerCancel={track} onPointerUp={track}
    onClickCapture={e=>{
      const p=touch.current;
      if (!p || !e.detail) return;
      // A finger held during a source change, rotation or retry prompt must
      // not be treated as an intentional skip on a different control.
      if (p.cancelled || innerWidth!==p.width || innerHeight!==p.height ||
          p.button!==(e.target as Element).closest("button")) {
        e.preventDefault();
        e.stopPropagation();
      }
    }}>
    <video ref={ref} src={src} playsInline preload="auto" onEnded={inactive?undefined:finish}
      onLoadedMetadata={e=>{
        const v=e.currentTarget;
        if (offset.current>0) v.currentTime=Math.min(offset.current,Math.max(0,v.duration-.1));
      }}
      onTimeUpdate={e=>{
        const v=e.currentTarget;
        if (v.currentTime>0) offset.current=v.currentTime;
        if (inactive || !onBuffered || finished.current || v.ended || v.paused || v.seeking || v.error) return;
        // canplaythrough is an estimate. Only use the quiet part of a
        // playing movie when its entire remaining timeline is in memory.
        const ranges=v.buffered,last=ranges.length-1;
        onBuffered(v.currentTime>=2 && Number.isFinite(v.duration) && last>=0 &&
          ranges.start(last)<=v.currentTime && ranges.end(last)>=v.duration-.05,
          (v.duration-v.currentTime)*1000/v.playbackRate);
      }}
      onPlaying={()=>{setStatus("playing");setSlow(false);}}
      onPause={inactive?undefined:e=>paused(e.currentTarget)}
      onWaiting={()=>setStatus(s=>s==="playing"?"waiting":s)}
      onError={inactive?()=>{preloadFailed.current=true;}:failed} />
    {!inactive && switchSource && !manual && <button className="mvhint film-quality" onClick={e=>{
      e.stopPropagation(); switchSource(ref.current?.currentTime || offset.current);
    }}>{high?"切换省流":"切换高清"}</button>}
    {inactive ? null : manual ? <div className="movie-actions" onClick={e=>e.stopPropagation()}>
      <p role="status">{status==="blocked"?"浏览器暂停了自动播放":status==="failed"?"影片载入失败，请检查网络或视频格式":"影片缓冲时间较长"}</p>
      <button onClick={activate}>{status==="blocked"?"播放影片":"重试播放"}</button>
      <button onClick={skip}>跳过影片</button>
    </div> : <button className="mvhint" onClick={skip}>点击跳过影片</button>}
  </div>;
}
