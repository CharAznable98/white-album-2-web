import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { audio } from "../engine/audio";
import type { HistoryLine, SaveBlob, Settings } from "../engine/store";
import { trapTab } from "./focus";
import { readingStyle } from "./ReadingLayer";
import "./history.css";

interface Props {
  lines: HistoryLine[]; // Newest first, including any previously imported text-only rows.
  points: WeakMap<HistoryLine, SaveBlob>;
  current?: HistoryLine;
  settings: Settings;
  close: () => void;
  onRewind: (line: HistoryLine, point: SaveBlob) => void;
}

const normalize = (text:string) => text.normalize("NFKC").toLowerCase();
const historyTarget=(target:EventTarget|null)=>target instanceof Element
  ? target.closest("button,.history-line p") : null;

// Remember a character rather than a row number. A paragraph may be
// several screens high and a rotation can change every line break.
function bookmark(list: HTMLDivElement,pane: HTMLElement) {
  const top=pane.scrollTop;
  if (top<=0) return (view:HTMLElement)=>{view.scrollTop=0;};
  if (pane.scrollHeight-top-pane.clientHeight<=1) return (view:HTMLElement)=>{view.scrollTop=view.scrollHeight;};
  const box=pane.getBoundingClientRect(), active=document.activeElement;
  const rect=active?.getBoundingClientRect();
  let anchor:Element|Range|null=null;
  if (active && list.contains(active) && rect && rect.top>=box.top && rect.bottom<=box.bottom) {
    anchor=active;
  } else {
    const x=box.left+box.width/2, y=box.top+box.height/2;
    const caret=document.caretPositionFromPoint?.(x,y);
    const range=caret ? document.createRange() : document.caretRangeFromPoint?.(x,y);
    if (range && caret) range.setStart(caret.offsetNode,caret.offset);
    if (range && list.contains(range.startContainer) && range.getBoundingClientRect().height)
      anchor=range;
    else anchor=document.elementFromPoint(x,y)?.closest(".history-line")??null;
  }
  if (!anchor) return (view:HTMLElement)=>{view.scrollTop=top;};
  const mid=()=>{ const r=anchor.getBoundingClientRect(); return r.top+r.height/2; };
  const fraction=(mid()-box.top)/box.height;
  return (view:HTMLElement)=>{
    const bounds=view.getBoundingClientRect();
    view.scrollTop+=mid()-bounds.top-fraction*bounds.height;
  };
}

// In compact layouts the filters and list share a scroll container. A
// rotation can change both the scrolling element and every line break.
function preservePosition(list: HTMLDivElement) {
  const body=list.parentElement!;
  const viewport=()=>getComputedStyle(list).overflowY==="visible" ? body : list;
  let pane=viewport(), width=pane.clientWidth, height=pane.clientHeight, top=NaN;
  let restore:ReturnType<typeof bookmark>;
  let usingTools=false;
  const focus=()=>{usingTools=!!body.querySelector(".history-tools:focus-within");};
  const resized=()=>pane!==viewport() || width!==pane.clientWidth || height!==pane.clientHeight;
  const remember=()=>{
    if (pane.scrollTop===top || resized()) return;
    top=pane.scrollTop;
    restore=bookmark(list,pane);
    if (usingTools && pane===body) {
      const box=pane.getBoundingClientRect(), rect=document.activeElement?.getBoundingClientRect();
      if (!rect || rect.top<box.top || rect.bottom>box.bottom) usingTools=false;
    }
  };
  const observer=new ResizeObserver(()=>{
    if (!resized()) return;
    pane=viewport();
    width=pane.clientWidth;
    height=pane.clientHeight;
    restore(pane);
    const active=document.activeElement;
    if (usingTools && active?.closest(".history-tools") && body.contains(active))
      active.scrollIntoView({block:"nearest"});
    top=pane.scrollTop;
  });
  observer.observe(list);
  observer.observe(body);
  list.addEventListener("scroll",remember);
  body.addEventListener("scroll",remember);
  body.addEventListener("focusin",focus);
  remember();
  focus();
  return ()=>{
    observer.disconnect();
    list.removeEventListener("scroll",remember);
    body.removeEventListener("scroll",remember);
    body.removeEventListener("focusin",focus);
  };
}

export function HistoryPanel({lines, points, current, settings, close, onRewind}: Props) {
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState("all");
  const [oldestFirst,setOldestFirst]=useState(false);
  const [playing,setPlaying]=useState<number | null>(null);
  const [continuous,setContinuous]=useState(false);
  const [failed,setFailed]=useState(false);
  const [toolsOpen,setToolsOpen]=useState(false);
  const [away,setAway]=useState(false);
  const [returning,setReturning]=useState(false);
  const search=useRef<HTMLInputElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const returnTo=useRef<ReturnType<typeof bookmark>|null>(null);
  const follow=useRef(false);
  const touch=useRef<{time:number;x:number;y:number;target:Element|null;cancelled:boolean}|null>(null);
  function cancelTouch() { if (touch.current) touch.current.cancelled=true; }
  useLayoutEffect(()=>{
    // An interrupted contact can resume over a different line without a
    // pointercancel (rotation, app switching, or a second finger).
    const another=(e:PointerEvent)=>{if(e.pointerType==="touch" && !e.isPrimary) cancelTouch();};
    window.addEventListener("pointerdown",another,true);
    window.addEventListener("resize",cancelTouch);
    window.addEventListener("blur",cancelTouch);
    document.addEventListener("visibilitychange",cancelTouch);
    return ()=>{
      window.removeEventListener("pointerdown",another,true);
      window.removeEventListener("resize",cancelTouch);
      window.removeEventListener("blur",cancelTouch);
      document.removeEventListener("visibilitychange",cancelTouch);
    };
  },[]);
  const session=useRef(0);
  const rows=useMemo(()=>lines.map((line,id)=>({
    line,id,point:points.get(line),text:normalize((line.speaker??"")+" "+line.text),
  })),[lines,points]);
  const speakers=Array.from(new Set(lines.flatMap(l=>l.speaker?[l.speaker]:[])));
  const terms=normalize(query).trim().split(/\s+/);
  const matches=rows.filter(({line,point,text})=>{
    if (filter==="voice" && !line.voice) return false;
    if (filter==="rewind" && !point) return false;
    if (filter==="choice" && point?.cursor?.kind!=="choice") return false;
    if (filter.startsWith("who:") && line.speaker!==filter.slice(4)) return false;
    return terms.every(t=>text.includes(t));
  });
  const voiced=matches.filter(r=>r.line.voice);
  const ordered=oldestFirst ? [...matches].reverse() : matches;
  const canRewind=matches.filter(r=>r.point).length;

  // Cancel before leaving the dialog or changing the set of matching lines.
  // A late decoder callback must never resume the queue over the live scene.
  useLayoutEffect(()=>()=>{
    session.current++;
    audio.stopReplay();
  },[]);
  function stop() {
    session.current++;
    audio.stopReplay();
    setPlaying(null);
    setContinuous(false);
    setFailed(false);
  }
  async function play(id?:number) {
    stop();
    if (id===undefined ? continuous : playing===id) return;
    returnTo.current=null;
    follow.current=true;
    const token=session.current;
    const queue=id===undefined ? [...voiced].reverse() : [rows[id]];
    if (id===undefined) {
      setOldestFirst(true);
      setContinuous(true);
    }
    for (const row of queue) {
      const url=row.line.voice;
      if (!url) continue;
      setPlaying(row.id);
      const result=await audio.replayVoice(url);
      if (token!==session.current) return;
      if (result!=="ended") {
        setFailed(result==="failed");
        break;
      }
    }
    setPlaying(null);
    setContinuous(false);
  }
  useLayoutEffect(()=>{
    if (!list.current) return;
    returnTo.current=null;
    setReturning(false);
    list.current.scrollTop=0;
    return preservePosition(list.current);
  },[query,filter,oldestFirst]);
  useLayoutEffect(()=>{
    if (playing!==null && follow.current)
      list.current?.querySelector("[data-playing]")?.scrollIntoView({block:"nearest"});
  },[playing,continuous]);

  function browse() { follow.current=false; }
  // In landscape the tools share the scrolling pane with the lines. Offer
  // the same header shortcut once the search field leaves the viewport.
  // A short split screen already has a permanent expand/collapse button.
  useLayoutEffect(()=>{
    const pane=list.current?.parentElement;
    if (!pane) return;
    let folded=false;
    const sync=()=>setAway(pane.scrollTop>2 && !folded);
    const resize=()=>{
      folded=!!getComputedStyle(pane).getPropertyValue("--history-fold");
      sync();
    };
    const observer=new ResizeObserver(resize);
    observer.observe(pane);
    pane.addEventListener("scroll",sync);
    resize();
    return ()=>{
      observer.disconnect();
      pane.removeEventListener("scroll",sync);
    };
  },[]);
  function openTools() {
    browse();
    const el=list.current;
    if (el && el.parentElement) {
      setReturning(el.parentElement.scrollTop>2);
      returnTo.current=bookmark(el,el.parentElement);
      el.parentElement.scrollTop=0;
    }
    setAway(false);
    setToolsOpen(true);
    if (search.current?.getClientRects().length) {
      search.current.focus({preventScroll:true});
      search.current.select();
    }
  }
  function closeTools() {
    const el=list.current, body=el?.parentElement;
    // If the reader scrolled past the filters, keep the new position.
    if (el && body && el.getBoundingClientRect().top<=body.getBoundingClientRect().top)
      returnTo.current=bookmark(el,body);
    else if (body && !returnTo.current) body.scrollTop=0;
    // Keep the focused shortcut mounted through the layout-effect scroll.
    // Otherwise keyboard input falls back to the page until the next tap.
    if (returning && body && !getComputedStyle(body).getPropertyValue("--history-fold")) setAway(true);
    setReturning(false);
    setToolsOpen(false);
  }
  useLayoutEffect(()=>{
    if (toolsOpen || !list.current?.parentElement) return;
    returnTo.current?.(list.current.parentElement);
    returnTo.current=null;
  },[toolsOpen]);

  useLayoutEffect(()=>{
    // After a phone rotates, the compact toolbar button can lose focus.
    function find(e:globalThis.KeyboardEvent) {
      if (e.isComposing || e.altKey || e.defaultPrevented) return;
      if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="f") &&
          !(e.target!==search.current && e.key==="/")) return;
      e.preventDefault();
      const focus=()=>{
        search.current?.focus();
        search.current?.select();
        search.current?.scrollIntoView({block:"nearest"});
      };
      if (search.current?.getClientRects().length) {
        if (list.current?.parentElement?.scrollTop) openTools();
        focus();
      }
      else { openTools();requestAnimationFrame(focus); }
    }
    window.addEventListener("keydown",find);
    return ()=>window.removeEventListener("keydown",find);
  },[]);

  function keyboard(e:KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.altKey) return;
    if (["Home","End","PageUp","PageDown","ArrowUp","ArrowDown","Tab"].includes(e.key)) browse();
    const field=e.target===search.current;
    // The close button receives initial focus outside the scrolling area.
    // Page keys should still browse the log without changing the story.
    if (!field && !(e.target instanceof HTMLSelectElement) &&
        (e.key==="PageDown" || e.key==="PageUp")) {
      const el=list.current;
      if (!el || !el.parentElement) return;
      e.preventDefault();
      const pane=getComputedStyle(el).overflowY==="visible" ? el.parentElement : el;
      pane.scrollTop+=(e.key==="PageDown"?1:-1)*pane.clientHeight*.85;
      return;
    }
    if ((field && (e.key==="Enter" || e.key==="ArrowDown")) ||
               (!field && !(e.target instanceof HTMLSelectElement) && ["Home","End"].includes(e.key))) {
      e.preventDefault();
      const items=list.current?.querySelectorAll<HTMLElement>(".history-line p");
      if (items?.length) items[e.key==="End" ? items.length-1 : 0].focus();
    } else trapTab(e);
  }

  return <div className="overlay backlog-overlay" role="dialog" aria-modal="true" aria-label="历史"
    onClick={close} onKeyDown={keyboard}>
    <div className="panel history-panel" onClick={e=>e.stopPropagation()}>
      <header>
        <h2>历史</h2>
        <span role="status">{failed ? "语音载入失败" :
          matches.length+" / "+lines.length+" 条 · "+canRewind+" 条可回退"}</span>
        {playing!==null && <button className="history-stop" title="停止重听" aria-label="停止重听"
          data-continuous={continuous} onClick={stop}>■</button>}
        <button className="history-options" aria-expanded={toolsOpen && !away} aria-controls="history-filters"
          data-shortcut={away || returning}
          onClick={toolsOpen && !away?closeTools:openTools}>{toolsOpen && !away?"收起":"查找"}</button>
        <button autoFocus onClick={close}>关闭</button>
      </header>
      <div className="history-body" onTouchMove={browse} onWheel={browse}>
        <div id="history-filters" className="history-tools" data-open={toolsOpen}
          onFocus={()=>{browse();setToolsOpen(true);}}>
          <input type="search" ref={search} aria-label="查找台词或角色" placeholder="查找台词或角色"
            maxLength={96} value={query} onChange={e=>{stop();setQuery(e.target.value);}} />
          <select aria-label="筛选历史" value={filter} onChange={e=>{stop();setFilter(e.target.value);}}>
            <option value="all">全部历史</option>
            <option value="rewind">可回退</option>
            <option value="choice">可重选</option>
            <option value="voice">有语音</option>
            {speakers.length>0 && <optgroup label="角色">
              {speakers.map(name=><option key={name} value={"who:"+name}>{name}</option>)}
            </optgroup>}
          </select>
          <button onClick={()=>{stop();setOldestFirst(v=>!v);}}>
            {oldestFirst?"最新在前":"正序阅读"}
          </button>
          <button disabled={!voiced.length || !audio.supported} onClick={()=>void play()}
            title="按剧情顺序重听筛选出的语音" aria-pressed={continuous}>
            {continuous?"停止连播":"连续重听"}
          </button>
        </div>
        <div className="backlog" ref={list} style={readingStyle(settings)}
          onPointerDownCapture={e=>{
            touch.current=e.pointerType==="touch"
              ? {time:e.timeStamp,x:e.clientX,y:e.clientY,target:historyTarget(e.target),cancelled:!e.isPrimary} : null;
          }}
          onPointerMoveCapture={e=>{
            const start=touch.current;
            if(start && Math.hypot(e.clientX-start.x,e.clientY-start.y)>10) cancelTouch();
          }}
          onPointerCancelCapture={cancelTouch}
          onPointerUpCapture={e=>{
            // Touch capture keeps pointerup on the original row even when
            // continuous playback has already scrolled another row under it.
            if(touch.current && touch.current.target!==historyTarget(document.elementFromPoint(e.clientX,e.clientY)))
              cancelTouch();
          }}
          onContextMenu={e=>{if ((e.nativeEvent as PointerEvent).pointerType==="touch") e.stopPropagation();}}
          onClickCapture={e=>{
            // A long press can select text and still synthesize a click.
            // Never rewind or start replay when the finger lifts after that.
            const start=touch.current;
            touch.current=null;
            if (e.detail && start && (start.cancelled || start.target!==historyTarget(e.target) || e.timeStamp-start.time>=600 ||
                Math.hypot(e.clientX-start.x,e.clientY-start.y)>10)) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}>
          {!ordered.length && <div className="history-empty">
            {lines.length ? <>没有匹配的台词。
              <button onClick={()=>{setQuery("");setFilter("all");search.current?.focus();}}>清除筛选</button>
            </> : "尚无文本。"}
          </div>}
          {ordered.map(({line,id,point})=>{
            const active=playing===id;
            const replay=line.voice && audio.supported;
            const choice=point?.cursor?.kind==="choice";
            return <div key={id} className="history-line" aria-current={current===line || undefined}
              data-playing={active || undefined}>
              <p tabIndex={0} {...(replay ? {
                className:"replay",role:"button", "aria-pressed":active,
                title:active?"停止重听":"点击重听这句",
                onClick:()=>void play(id),
                onKeyDown:(e:KeyboardEvent)=>{
                  if (e.key==="Enter" || e.key===" ") {
                    e.preventDefault();
                    void play(id);
                  }
                },
              } : {})}>
                {current===line && <small>当前</small>}
                {replay && <><span className="vico" aria-hidden="true">{active?"■":"♪"}</span>
                  <span className="sr-only">{active?"停止重听":"重听"}</span></>}
                {line.speaker && <b>{line.speaker}：</b>}
                {line.text}
              </p>
              {point && <button className="rewind" onClick={()=>{stop();onRewind(line,point);}}>
                {choice?"重选":"回到此句"}
              </button>}
            </div>;
          })}
        </div>
      </div>
    </div>
  </div>;
}
