import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { trapTab } from "./focus";
import { audio } from "../engine/audio";
import "./startup.css";

const KEY = "wa2.startup";
function readPreference() {
  try { return localStorage.getItem(KEY)==="1"; }
  catch { return false; }
}

export function Startup({src,firstVisit,logo}:{src:string|null;firstVisit:boolean;logo:{src:string;onError?:()=>void}}) {
  const [automatic,setAutomatic] = useState(readPreference);
  const [open,setOpen] = useState(firstVisit && automatic && !!src);
  const [manual,setManual] = useState(false);
  const [notice,setNotice] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const toggle = () => {
    try {
      localStorage.setItem(KEY,automatic?"0":"1");
      setAutomatic(!automatic);
      setNotice(false);
    } catch { setNotice(true); }
  };
  useLayoutEffect(()=>{
    if (!open && manual) trigger.current?.focus({preventScroll:true});
  },[open,manual]);

  return <>
    <div className="title-block">
      <button ref={trigger} className="startup-link" aria-label="播放启动影片" disabled={!src}
        onClick={()=>{setManual(true);setOpen(true);}}>
        <img className="title-logo" {...logo} width="752" height="448"
          alt="WHITE ALBUM 2 ～closing chapter～" />
      </button>
    </div>
    {open && src && <Movie src={src} automatic={automatic} toggle={toggle} notice={notice}
      close={()=>setOpen(false)} />}
  </>;
}

function Movie({src,automatic,toggle,notice,close}:{
  src:string;automatic:boolean;toggle:()=>void;notice:boolean;close:()=>void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const closing = useRef<() => void>(close);
  closing.current=close;
  const [muted,setMuted] = useState(false);
  const [paused,setPaused] = useState(false);
  const [failed,setFailed] = useState(false);
  const [credit,setCredit] = useState(false);
  const [ended,setEnded] = useState(false);

  useEffect(()=>{
    const video=ref.current!;
    let live=true, resume=false, frame=0;
    const play=async ()=>{
      try { await video.play(); }
      catch (e) {
        if (!live || document.hidden) return;
        if (e instanceof DOMException && e.name==="NotAllowedError" && !video.muted) {
          video.muted=true;
          setMuted(true);
          try { await video.play(); return; }
          catch { /* Let the user explicitly start it. */ }
        }
        if (live) setPaused(true);
      }
    };
    const check=()=>{
      if (video.currentTime>=11.5) setCredit(true);
      else frame=requestAnimationFrame(check);
    };
    const key=(e:KeyboardEvent)=>{
      if (e.key==="Escape" && !e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        closing.current();
      }
    };
    const visibility=()=>{
      if (document.hidden) {
        resume=!video.paused;
        video.pause();
      } else if (resume) void play();
    };
    audio.setBgmDuck(true);
    document.addEventListener("visibilitychange",visibility);
    window.addEventListener("keydown",key,true);
    if (document.hidden) resume=true;
    else void play();
    frame=requestAnimationFrame(check);
    return ()=>{
      live=false;
      video.pause();
      cancelAnimationFrame(frame);
      audio.setBgmDuck(false);
      document.removeEventListener("visibilitychange",visibility);
      window.removeEventListener("keydown",key,true);
    };
  },[]);

  // The ASS credit finishes at 15.50s, a little after the encoded video.
  useEffect(()=>{
    if (!ended) return;
    const hold=Math.max(0,15500-(ref.current?.duration??15.5)*1000);
    const handle=setTimeout(()=>closing.current(),hold);
    return ()=>clearTimeout(handle);
  },[ended]);

  const playback=()=>{
    const video=ref.current!;
    if (!video.paused) video.pause();
    else void video.play().catch(()=>setPaused(true));
  };
  return <div className="overlay startup" role="dialog" aria-modal="true" aria-label="启动影片" onKeyDown={trapTab}>
    <video ref={ref} src={src} playsInline preload="auto"
      onPlaying={()=>setPaused(false)} onPause={()=>setPaused(true)}
      onError={()=>setFailed(true)} onEnded={()=>{setCredit(true);setEnded(true);}} />
    {credit && <div className="startup-credits" aria-label="澄空学园 CK-GAL 中文化小组">
      <div>SUMISORA</div><strong>澄空学园</strong><div>CK-GAL中文化小组</div>
    </div>}
    {(failed || notice) && <span className="startup-error" role="status">{failed?"影片载入失败，仍可返回标题。":"无法保存播放偏好。"}</span>}
    <nav aria-label="影片控制">
      <button autoFocus onClick={close}>返回标题</button>
      {!failed && !ended && <>
        <button onClick={playback}>{paused?"继续播放":"暂停"}</button>
        <button onClick={()=>{ref.current!.muted=!muted;setMuted(!muted);}}>{muted?"开启声音":"静音"}</button>
      </>}
      <button aria-pressed={automatic} onClick={toggle}>下次启动播放</button>
    </nav>
  </div>;
}
