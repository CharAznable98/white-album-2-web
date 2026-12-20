import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from "react";
import type { Choice as ReaderChoice } from "../engine/runner";
import type { TextRun } from "../engine/text";
import type { Settings } from "../engine/store";
import { extraChapter } from "../engine/extras";
import { getInputPrefs, swipeDirection } from "./input";
import "./novel.css";
import { WindowPlate, type HeldWindow, type WindowTick } from "./WindowPlate";
import { usePlateMask } from "./usePlateMask";
import "./reading-touch.css";
import "./classic-window.css";

type Typography = Pick<Settings, "textSize" | "fontFamily" | "windowStyle" | "lineSpacing" | "dialogOpacity" | "lang">;

// Preview and scene use the same CSS values. Keep the original two-stop
// gradient at 90% and make the entire panel opaque at the upper limit.
export function readingStyle(s: Typography, mask?:string): React.CSSProperties {
  const alpha = s.dialogOpacity / 100;
  const contrast = Math.min(1, (1 - alpha) * 10);
  // Custom property URLs resolve against the built stylesheet in /assets/.
  // Resolve from the document first so nested deployments work too.
  const plate=(name:string)=>'url("'+new URL("assets/bgs/root/"+name+".png",document.baseURI).href+'")';
  const serif = s.lang === "jp"
    ? '"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", "Noto Serif CJK JP", serif'
    : '"Songti SC", "SimSun", "Noto Serif SC", "Source Han Serif SC", serif';
  // The UI's Simplified Chinese faces also cover Japanese code points,
  // so lang="ja" alone won't select the Japanese forms of 直 or 骨.
  const sans = s.lang === "jp"
    ? '"Hiragino Sans", "Yu Gothic", "Meiryo", "Noto Sans JP", "Noto Sans CJK JP", sans-serif'
    : "inherit";
  return {
    fontFamily: s.fontFamily === "serif" ? serif : sans,
    "--type-ratio": s.textSize / 100,
    "--line-ratio": s.lineSpacing / 100,
    "--dialog-start": alpha + .04 * contrast,
    "--dialog-end": alpha - .03 * contrast,
    "--classic-alpha": Math.min(1,(207/255)*alpha/.9),
    "--classic-base": mask??plate("sys_00001"),
    "--classic-trim": plate("sys_00000"),
    "--choice-atlas": plate("sys_00200"),
    "--choice-mark": plate("sys_00011"),
  } as React.CSSProperties;
}

export type { ReaderChoice };
export type ReaderRow = { choice: ReaderChoice; prefix: string; seen: boolean };
export type ReaderLine = {
  skipped:boolean;
  text:string; speaker:string|null; textLen:number; runs?:TextRun[];
  start:number; excerpt:string; novel:boolean;
  scene:string; paragraph:number; paragraphs:number;
  readOffset?:number;
};
export type ReadingHandle = {
  height: () => number;
  readOffset: () => number | undefined;
  reveal: (length: number) => void;
  page: () => boolean;
  previousPage: () => boolean;
  hasMore: () => boolean;
  rects: () => number[][];
  focusChoice: (index: number) => void;
  fading: () => boolean;
  tickWindow: WindowTick;
};

interface ReadingProps {
  held?: HeldWindow;
  animated?: boolean;
  line: ReaderLine | null;
  choices: ReaderChoice[];
  rows: ReaderRow[];
  selected: number;
  onPick: (option: ReaderChoice) => void;
  onHighlight: (index: number) => void;
  onAdvance: () => void;
  onInterrupt?: () => void;
  onReadOffset?: (line: ReaderLine, offset: number) => void;
  onReplay?: () => void;
  onHistory: () => void;
  onHide: () => void;
  onMenu: () => void;
  hidden: boolean;
  blocked: boolean;
  typography: Typography;
}

// Keep final line breaks during the reveal. DOM ownership is limited to a
// single empty div, with text nodes only, even for imported scripts.
function prepareText(host: HTMLDivElement, line: ReaderLine) {
  const {text, runs = []} = line;
  const fragment = document.createDocumentFragment();
  const intervals = [0, line.start, text.length, ...runs.flatMap(run => [run.start, run.end])]
    .filter(n => Number.isInteger(n) && n >= 0 && n <= text.length).sort((a, b) => a - b);
  const updates: ((length: number) => void)[] = [];
  let offset = 0;
  for (const boundary of intervals) {
    if (boundary <= offset) continue;
    const start = offset;
    const ruby = runs.find(run => run.start === start && run.ruby && run.end <= text.length);
    const end = ruby?.end ?? boundary;
    const size = ruby?.size ?? runs.find(run => run.size && run.start <= start && run.end >= end)?.size;
    const span = document.createElement("span");
    if (line.novel) span.dataset.start=String(start);
    if (start===line.start) span.classList.add("current-fragment");
    if (size) span.style.fontSize = Math.min(2, Math.max(.85, size/20)) + "em";
    const content = text.slice(start, end);
    if (ruby?.ruby && content.endsWith("（" + ruby.ruby + "）")) {
      const node = document.createElement("ruby");
      const rt = document.createElement("rt");
      rt.textContent = ruby.ruby;
      node.append(content.slice(0, -ruby.ruby.length-2), rt);
      span.append(node);
      updates.push(n => span.classList.toggle("pending-text", n <= start));
    } else {
      const visible = document.createTextNode("");
      const tail = document.createElement("span");
      tail.className = "pending-text";
      span.append(visible, tail);
      let previous = -1;
      updates.push(n => {
        const length = Math.min(content.length, Math.max(0, n - start));
        if (length === previous) return;
        previous = length;
        visible.data = content.slice(0, length);
        tail.textContent = content.slice(length);
      });
    }
    fragment.append(span);
    offset = end;
  }
  host.replaceChildren(fragment);
  return (length: number) => updates.forEach(update => update(length));
}

// The pixel offset is meaningless once a paragraph wraps to a different
// width. Remember the first fully visible glyph after paging or dragging.
function visibleGlyph(el: HTMLElement) {
  const view=el.getBoundingClientRect();
  const range=document.createRange();
  const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
  for (let node=walker.nextNode(); node; node=walker.nextNode()) {
    if (!node.nodeValue || node.parentElement?.closest(".pending-text,rt")) continue;
    range.selectNodeContents(node);
    const row=Array.from(range.getClientRects()).find(r=>
      r.width>0 && r.top>=view.top-1 && r.bottom<=view.bottom+1);
    if (!row) continue;
    let lo=0, hi=node.nodeValue.length-1;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      range.setStart(node,mid);
      range.setEnd(node,mid+1);
      if (range.getBoundingClientRect().top<row.top-.5) lo=mid+1;
      else hi=mid;
    }
    return {node,offset:lo,inset:row.top-view.top};
  }
}

// Offsets address the original line, including earlier paragraphs and ruby
// notation. DOM textContent alone omits the parentheses around ruby readings.
function savedGlyph(host: HTMLElement, index: number) {
  for (let span=host.lastElementChild; span; span=span.previousElementSibling) {
    const start=Number((span as HTMLElement).dataset.start);
    if (start>index) continue;
    const node=span.querySelector("ruby")?.firstChild ?? span.firstChild;
    if (!node?.nodeValue) return;
    return {node,offset:Math.min(index-start,node.nodeValue.length-1),inset:0};
  }
}

export const ReadingLayer = forwardRef<ReadingHandle, ReadingProps>(function ReadingLayer({
  held, animated=true, onReadOffset, onInterrupt,
  line, choices, rows, selected, onPick, onHighlight, onAdvance, onReplay, onHistory, onHide, onMenu, hidden, blocked, typography,
}, ref) {
  const group = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const tickWindow = useRef<WindowTick>(null);
  const body = useRef<HTMLDivElement>(null);
  const textHost = useRef<HTMLDivElement>(null);
  const renderText = useRef<(length: number) => void>(() => {});
  const progress = useRef(-1);
  const notifyOffset=useRef(onReadOffset);
  notifyOffset.current=onReadOffset;
  const bookmark=useRef<(flush?:boolean)=>number|undefined>(()=>undefined);
  const chapter=line?.novel ? extraChapter(line.scene,typography.lang) : null;
  const mask=usePlateMask(typography.windowStyle==="modern" && (line?.novel??held?.novel)===false);

  // A prompt can open with two disabled rows before its only valid answer.
  // Keep the current answer in view on entry and reflow, without stealing
  // focus or moving a list the player has deliberately scrolled.
  useLayoutEffect(()=>{
    const list=group.current;
    if (!list) return;
    const edges=()=>{
      list.toggleAttribute("data-above",list.scrollTop>1);
      list.toggleAttribute("data-below",list.scrollHeight-list.clientHeight-list.scrollTop>1);
    };
    const position=()=>{
      const row=list.querySelector<HTMLButtonElement>('button[data-highlighted="true"]');
      if (row) {
        const first=row.offsetTop-5;
        const last=row.offsetTop+row.offsetHeight+5-list.clientHeight;
        if (first<list.scrollTop || last>list.scrollTop)
          list.scrollTop=Math.min(first,Math.max(last,list.scrollTop));
      }
      edges();
    };
    position();
    const observer=new ResizeObserver(position);
    observer.observe(list);
    for (const row of list.children) observer.observe(row);
    list.addEventListener("scroll",edges);
    return ()=>{
      list.removeEventListener("scroll",edges);
      observer.disconnect();
    };
  },[rows,choices]);

  function hasMore() {
    const el = body.current;
    return !!el && el.scrollHeight - el.clientHeight - el.scrollTop > 1;
  }

  function updateCue() {
    panel.current?.classList.toggle("has-more", hasMore());
    const el = body.current;
    panel.current?.classList.toggle("scrollable", !!el && el.scrollHeight > el.clientHeight);
  }

  function reveal(length: number) {
    if (!line || length === progress.current) return;
    progress.current = length;
    renderText.current(length);
    panel.current?.classList.toggle("revealed", length >= line.textLen);
  }

  useLayoutEffect(() => {
    progress.current = -1;
    if (!line || !body.current || !panel.current || !textHost.current) return;
    renderText.current = prepareText(textHost.current, line);
    panel.current.classList.remove("expanded");
    body.current.scrollTop = 0;
    const resume=line.novel ? line.readOffset : undefined;
    reveal(resume===undefined ? line.start : line.textLen);
    // Keep the beginning of the new passage in view even on a short screen.
    // Do not scroll to the end of a paragraph which may span several screens.
    const anchor=textHost.current.querySelector(".current-fragment");
    const el=body.current;
    let width=0, height=0, contentHeight=0, top=0;
    // Font and line-spacing changes can reflow the entire novel without
    // changing the dimensions of its viewport.
    const resized=()=>el.clientWidth!==width || el.clientHeight!==height ||
      (line.novel && el.scrollHeight!==contentHeight);
    let offset=resume, published=resume;
    let glyph: ReturnType<typeof visibleGlyph> = resume!==undefined && resume<line.textLen
      ? savedGlyph(textHost.current,resume) : undefined;
    let timer:number|undefined;
    const publish=()=>{
      window.clearTimeout(timer);
      if (offset===undefined || published===offset) return;
      published=offset;
      notifyOffset.current?.(line,offset);
    };
    const remember=()=>{
      // A browser can clamp scrollTop before notifying ResizeObserver.
      // Neither that clamp nor our own restoration is reader input.
      if (top===el.scrollTop || resized()) return;
      top=el.scrollTop;
      glyph=visibleGlyph(el);
      if (!line.novel || progress.current<line.textLen) return;
      // At the bottom preserve the final character and the next action
      // (advance to the next passage) even on a narrower device.
      if (!hasMore()) offset=line.textLen;
      else {
        const start=glyph?.node.parentElement?.closest<HTMLElement>("[data-start]")?.dataset.start;
        if (!glyph || start===undefined) return;
        offset=Number(start)+glyph.offset;
      }
      window.clearTimeout(timer);
      timer=window.setTimeout(publish,150);
    };
    const layout=()=>{
      const viewport=el.getBoundingClientRect();
      const changed=resized();
      if (changed && offset===line.textLen) {
        el.scrollTop=el.scrollHeight;
      } else if (changed && glyph) {
        const range=document.createRange();
        range.setStart(glyph.node,glyph.offset);
        range.setEnd(glyph.node,glyph.offset+1);
        const rect=range.getBoundingClientRect();
        if (!width) glyph.inset=(parseFloat(getComputedStyle(el).lineHeight)-rect.height)/2;
        const inset=Math.max(0,Math.min(glyph.inset,viewport.height-rect.height));
        el.scrollTop+=rect.top-viewport.top-inset;
      } else if (anchor && line.start>0 && (line.novel ? changed : el.clientWidth!==width)) {
        const first=anchor.getClientRects()[0];
        if (first) el.scrollTop=Math.max(0,el.scrollTop+first.top-viewport.top-viewport.height*.15);
      }
      width=el.clientWidth;
      height=el.clientHeight;
      contentHeight=el.scrollHeight;
      top=el.scrollTop;
      updateCue();
    };
    layout();
    bookmark.current=(flush=false)=>{
      remember();
      if (flush) publish();
      return offset;
    };
    el.addEventListener("scroll",remember);
    el.addEventListener("scrollend",publish);
    const observer = new ResizeObserver(layout);
    observer.observe(body.current);
    if (body.current.firstElementChild) observer.observe(body.current.firstElementChild);
    return () => {
      el.removeEventListener("scroll",remember);
      el.removeEventListener("scrollend",publish);
      window.clearTimeout(timer);
      bookmark.current=()=>undefined;
      observer.disconnect();
    };
  }, [line]);

  useImperativeHandle(ref, () => ({
    height:()=>panel.current?.getBoundingClientRect().height??0,
    readOffset:()=>bookmark.current(),
    reveal, hasMore,
    previousPage() {
      const el=body.current;
      if (!el || el.scrollTop<=1) return false;
      const row=parseFloat(getComputedStyle(el).lineHeight);
      el.scrollTop-=Math.max(1,Math.floor(el.clientHeight/row))*row;
      if (line?.novel) bookmark.current(true);
      updateCue();
      return true;
    },
    page() {
      const el = body.current;
      if (!el || !hasMore()) return false;
      const height = el.clientHeight;
      panel.current?.classList.add("expanded");
      if (el.clientHeight <= height + 1) {
        const row = parseFloat(getComputedStyle(el).lineHeight);
        el.scrollTop += Math.max(1, Math.floor(el.clientHeight / row)) * row;
      }
      if (line?.novel) bookmark.current(true);
      updateCue();
      return true;
    },
    fading: () => !!group.current?.getAnimations().length,
    tickWindow: ms => tickWindow.current?.(ms),
    focusChoice(index) { group.current?.querySelectorAll<HTMLButtonElement>("button:enabled")[index]?.focus(); },
    rects() {
      // Preserve the virtual 1280x720 coordinate contract for game probes.
      const s = Math.min(innerWidth / 1280, innerHeight / 720);
      return Array.from(group.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [], b => {
        const r = b.getBoundingClientRect();
        return [(r.left - innerWidth / 2) / s + 640, (r.top - innerHeight / 2) / s + 360,
          r.width / s, r.height / s];
      });
    },
  }));

  const surface=useRef<HTMLDivElement>(null);
  const lastAdvance=useRef<{x:number;y:number;at:number;fromOverlay?:boolean}|null>(null);
  const press = useRef<{ id: number; x: number; y: number; started:number; moved: boolean; canSwipe: boolean;
    line: ReaderLine | null; choices: ReaderChoice[]; interrupted:boolean } | null>(null);
  const cancelClick = useRef(false);
  useLayoutEffect(()=>{
    const viewport=window.visualViewport;
    let tap:{button:Element|null;width:number;height:number;scale:number;
      strip?:{id:number;x:number;y:number;started:number}}|undefined;
    const cancel=()=>{
      press.current=null;
      cancelClick.current=true;
    };
    // A deliberate keyboard action (e.g. opening and closing help)
    // separates two touches even when they occur at the same coordinates.
    const endCluster=()=>{lastAdvance.current=null;};
    const checkSize=()=>{
      if (tap && (tap.width!==innerWidth || tap.height!==innerHeight ||
          tap.scale!==(viewport?.scale??1))) cancel();
    };
    const resize=()=>{
      checkSize();
      surface.current?.toggleAttribute("data-zoomed",(viewport?.scale??1)>1.01);
    };
    // A second contact can land outside the reader (e.g. on the menu bar).
    // Invalidate the whole gesture even if the browser never starts a pinch.
    const controls=".stage > .topbar,.stage .reading-menu";
    const contact=(e:PointerEvent)=>{
      if (!e.isPrimary) {
        if (e.pointerType==="touch" && tap) cancel();
        return;
      }
      tap=undefined;
      if (e.pointerType!=="touch" || !(e.target instanceof Element) ||
          !e.target.closest(".reading-layer,"+controls)) return;
      cancelClick.current=false;
      tap={button:e.target.closest("button"),width:innerWidth,height:innerHeight,scale:viewport?.scale??1};
      if (tap.button?.closest(controls))
        tap.strip={id:e.pointerId,x:e.clientX,y:e.clientY,started:e.timeStamp};
    };
    // Both the strip and the menu sit outside the reading surface. Touch
    // capture can activate quick save after a hold or a drag off the button.
    const track=(e:PointerEvent)=>{
      if (e.type==="pointerup") checkSize();
      // Resuming, loading or rewinding can uncover a branch under the very
      // same finger. Record the release before the click removes the layer.
      if (e.type==="pointerup" && e.pointerType==="touch" && e.isPrimary &&
          e.target instanceof Element && e.target.closest(".stage :is(.menu-overlay,.save-overlay,.backlog-overlay)")) {
        lastAdvance.current={x:e.clientX,y:e.clientY,at:e.timeStamp,fromOverlay:true};
      }
      const strip=tap?.strip;
      if (!strip || strip.id!==e.pointerId || cancelClick.current) return;
      if (e.type==="pointercancel" || e.timeStamp-strip.started>=600 ||
          Math.hypot(e.clientX-strip.x,e.clientY-strip.y)>10 ||
          !tap?.button?.contains(document.elementFromPoint(e.clientX,e.clientY))) cancel();
    };
    // Touch pointerup stays captured by the original element, but Chrome
    // hit-tests its click again after rotation. It may land on a different
    // branch or even outside the reading layer on a toolbar control.
    const guardClick=(e:MouseEvent)=>{
      if (!tap || !e.detail) return;
      checkSize();
      const button=e.target instanceof Element ? e.target.closest("button") : null;
      const reject=cancelClick.current || button!==tap.button;
      tap=undefined;
      if (!reject) return;
      e.preventDefault();
      e.stopPropagation();
    };
    resize();
    window.addEventListener("resize",resize);
    viewport?.addEventListener("resize",resize);
    window.addEventListener("pointerdown",contact,true);
    window.addEventListener("pointermove",track,true);
    window.addEventListener("pointerup",track,true);
    window.addEventListener("pointercancel",track,true);
    window.addEventListener("click",guardClick,true);
    window.addEventListener("keydown",endCluster,true);
    window.addEventListener("blur",cancel);
    // A lock screen / app switch need not send blur or pointercancel.
    // Never turn the release of an old contact into a new page or choice.
    document.addEventListener("visibilitychange",cancel);
    window.addEventListener("pagehide",cancel);
    return ()=>{
      window.removeEventListener("resize",resize);
      viewport?.removeEventListener("resize",resize);
      window.removeEventListener("pointerdown",contact,true);
      window.removeEventListener("pointermove",track,true);
      window.removeEventListener("pointerup",track,true);
      window.removeEventListener("pointercancel",track,true);
      window.removeEventListener("click",guardClick,true);
      window.removeEventListener("keydown",endCluster,true);
      window.removeEventListener("blur",cancel);
      document.removeEventListener("visibilitychange",cancel);
      window.removeEventListener("pagehide",cancel);
    };
  },[]);
  return (
    <div
      ref={surface}
      className={"reading-layer" + (hidden ? " hidden-dialogue" : "") + ((line?.novel??held?.novel) ? " novel-page" : "") +
        (typography.windowStyle==="classic" ? " classic-window" : "")}
      style={readingStyle(typography,mask)}
      onContextMenu={e=>{
        if ((e.nativeEvent as PointerEvent).pointerType==="touch") {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onPointerDown={e => {
        cancelClick.current = false;
        if (!e.isPrimary || e.button !== 0 || blocked) {
          press.current = null;
          cancelClick.current = true;
          return;
        }
        const button=(e.target as Element).closest("button");
        const touch=e.pointerType==="touch";
        const last=lastAdvance.current;
        lastAdvance.current=null;
        // A repeated page tap can land on a choice that was not there on
        // the first tap. Guard only this contact cluster, not the whole list.
        if (touch && last && (last.fromOverlay || (choices.length && button)) && e.timeStamp-last.at<260 &&
            Math.hypot(e.clientX-last.x,e.clientY-last.y)<32) {
          lastAdvance.current={x:e.clientX,y:e.clientY,at:e.timeStamp,fromOverlay:last.fromOverlay};
          press.current=null;
          cancelClick.current=true;
          e.preventDefault();
          return;
        }
        // Stop before the next auto/skip tick can invalidate this contact.
        // Its release must not also advance the newly paused passage.
        const interrupt=touch && !button && !choices.length && !hidden ? onInterrupt : undefined;
        interrupt?.();
        const el = body.current;
        press.current = {
          id: e.pointerId, x: e.clientX, y: e.clientY, started:e.timeStamp, moved: false, line, choices, interrupted:!!interrupt,
          canSwipe: !e.currentTarget.hasAttribute("data-zoomed") && !button &&
            !(el && el.contains(e.target as Node) && el.scrollHeight > el.clientHeight),
        };
      }}
      onPointerMove={e => {
        const p = press.current;
        if (p?.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) p.moved = true;
      }}
      onPointerCancel={() => { press.current = null; cancelClick.current = true; }}
      onPointerUp={e => {
        const p = press.current;
        press.current = null;
        if (!p || p.id !== e.pointerId || blocked || p.line !== line || p.choices !== choices) {
          cancelClick.current = true;
          return;
        }
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        cancelClick.current = p.moved || Math.hypot(dx, dy) > 10;
        // A stationary press must not commit a choice on release. Keep normal
        // mouse activation, accessible synthetic clicks and slow swipes intact.
        if (e.pointerType==="touch" && !cancelClick.current && e.timeStamp-p.started>=600) {
          cancelClick.current=true;
          return;
        }
        // A browser may suppress the first synthetic click after rotating or
        // swiping. Resolve the touch itself and consume any duplicate click.
        if (!cancelClick.current && e.pointerType === "touch" && !choices.length &&
          !(e.target as Element).closest("button")) {
          cancelClick.current = true;
          if (p.interrupted) return;
          lastAdvance.current={x:e.clientX,y:e.clientY,at:e.timeStamp};
          onAdvance();
          return;
        }
        if (!line || choices.length || !p.canSwipe || hidden) return;
        const prefs = getInputPrefs();
        const dir = swipeDirection(dx, dy);
        if (!prefs.enabled || !dir) return;
        switch (prefs.swipe[dir]) {
          case "log": onHistory(); break;
          case "hide": onHide(); break;
          case "menu": onMenu(); break;
          case "advance": if (!p.interrupted) onAdvance(); break;
        }
      }}
      onClickCapture={e => {
        if (blocked || (e.detail && cancelClick.current)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onClick={() => { if (!choices.length) onAdvance(); }}
    >
      <div className="reading-gesture" />
      {(line || held) && (
        <article className={"dialogue"+(!line?" window-only":"")} ref={panel}
          style={!line && !held?.novel ? {height:held?.height} : undefined}
          aria-hidden={!line || hidden || blocked || undefined}>
          <WindowPlate ref={tickWindow} novel={!!(line?.novel??held?.novel)} frames={held?.frames}
            animated={animated} paused={blocked}/>
          {line && <>
          {chapter && <header className="novel-heading">
            <span>{chapter.series}</span>
            {line.paragraphs>1 && <small>{line.paragraph+1} / {line.paragraphs}</small>}
          </header>}
          {line.speaker && <div className="dialogue-speaker" aria-hidden="true">{line.speaker}</div>}
          {onReplay && line.speaker && (
            <button
              type="button" className="dialogue-replay" title="重听本句" aria-label="重听本句"
              tabIndex={hidden || blocked ? -1 : 0}
              onClick={e => { e.stopPropagation(); e.currentTarget.blur(); onReplay(); }}
            >
              <svg width="24" height="20" viewBox="0 0 24 20" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" aria-hidden="true">
                <path d="M2 8v4m5-8v12m5-14v16m5-13v10m5-7v4" />
              </svg>
            </button>
          )}
          <div className="dialogue-body" ref={body} onScroll={updateCue} aria-hidden="true">
            <div ref={textHost} />
          </div>
          <span className="dialogue-cue" />
          </>}
        </article>
      )}
      {!!choices.length && (
        <div className="story-choices" ref={group} role="group" aria-label="剧情分支" aria-hidden={blocked || undefined}>
          {rows.map(({choice:c,prefix,seen}) => {
            const index=choices.indexOf(c);
            return <button
              key={c.value}
              type="button"
              tabIndex={blocked ? -1 : 0}
              disabled={index<0}
              aria-label={c.text}
              data-seen={seen || undefined}
              data-highlighted={selected === index}
              onPointerMove={e => {
                if (index<0 || e.pointerType!=="mouse") return;
                // WebKit can synthesize a stationary mouse move over a
                // different row when the phone turns. A focused button
                // owns Enter, so keep focus and highlight in agreement.
                if (group.current?.contains(document.activeElement)) {
                  if (e.movementX || e.movementY) e.currentTarget.focus({preventScroll:true});
                } else onHighlight(index);
              }}
              onFocus={() => onHighlight(index)}
              onClick={e => { e.stopPropagation(); onPick(c); }}
            >
              <span data-prefix={prefix}>{c.text}</span>
            </button>;
          })}
        </div>
      )}
    </div>
  );
});
