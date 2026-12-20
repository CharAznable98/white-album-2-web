import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

type Layout = "portrait" | "desktop" | "rail" | "fold";
type Props = {
  hidden: boolean;
  dialogue: boolean;
  mode?: "自动" | "跳过";
  children: (wide: boolean) => ReactNode;
};

const atlas = new URL("assets/bgs/root/sys_00010.png", document.baseURI).href;

export function ReadingToolbar({hidden, dialogue, mode, children}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [layout, setLayout] = useState<Layout>("portrait");
  const [wide, setWide] = useState(false);
  const [open, setOpen] = useState(false);
  const folded = layout === "fold";
  const expanded = folded && open && !hidden;

  useLayoutEffect(() => {
    const bar = ref.current!;
    const stage = bar.parentElement!;
    const update = () => {
      const w = stage.clientWidth, h = stage.clientHeight;
      const style = getComputedStyle(stage);
      const safe = (edge:string) => parseFloat(style.getPropertyValue("--safe-"+edge)) || 0;
      const right = Math.max(8, safe("right"));
      // Only the space outside the contained 16:9 frame is free for a rail.
      const gutter = (w - h * 16 / 9) / 2;
      const room = h - Math.max(8,safe("top")) - Math.max(8,safe("bottom"));
      const next = w <= h ? "portrait" : w >= 960 && h >= 600 ? "desktop"
        : gutter >= right + 44 + 4 && room >= 5 * 44 ? "rail" : "fold";
      setLayout(next);
      const usable = w - Math.max(14,safe("right")) - Math.max(8,safe("left"));
      setWide(next !== "rail" && w >= 540 && usable >= 10 * 44);
      setOpen(false);
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(stage);
    window.addEventListener("resize", update);
    document.addEventListener("fullscreenchange", update);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", update);
      document.removeEventListener("fullscreenchange", update);
    };
  }, []);

  useLayoutEffect(() => {
    if (hidden || !folded) setOpen(false);
    if (!folded) return;
    const bar = ref.current!;
    const panel = dialogue ? bar.parentElement!.querySelector<HTMLElement>(".dialogue") : null;
    // The speaker, font size and number of lines can all move the top edge.
    const position = () => bar.style.setProperty("--fold-top", panel ? panel.offsetTop - 48 + "px" : "8px");
    position();
    const resize = new ResizeObserver(position);
    resize.observe(bar.parentElement!);
    if (panel) resize.observe(panel);
    return () => resize.disconnect();
  }, [folded, dialogue, hidden]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const close = (e:KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      setOpen(false);
      toggle.current?.focus({preventScroll:true});
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [expanded]);

  useLayoutEffect(() => {
    if (layout !== "desktop" || hidden) return;
    const bar = ref.current!, stage = bar.parentElement!;
    // The original brightens the strip in the bottom 56 of 720 pixels.
    // Leave all clicks outside the actual buttons available for reading.
    const move = (e:PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const r = bar.getBoundingClientRect();
      const band = Math.min(stage.clientWidth / 1280, stage.clientHeight / 720) * 56;
      bar.toggleAttribute("data-near", e.clientY >= r.bottom - band && e.clientY <= r.bottom);
    };
    const leave = () => bar.removeAttribute("data-near");
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerleave", leave);
    return () => {
      leave();
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerleave", leave);
    };
  }, [layout, hidden]);

  return <>
    {expanded && <div className="toolbar-dismiss" onClick={()=>setOpen(false)} />}
    <div ref={ref} className="topbar" hidden={hidden} data-layout={layout}
      role="group" aria-label="阅读工具栏"
      onClick={e=>{
        if (expanded && (e.target as Element).closest("[data-tool]")) setOpen(false);
      }}
      style={{"--tool-atlas":'url("'+atlas+'")'} as React.CSSProperties}>
      <img src={atlas} hidden alt="" onError={e=>e.currentTarget.parentElement?.setAttribute("data-fallback","")}/>
      {folded && <button ref={toggle} type="button" className="toolbar-toggle"
        aria-expanded={expanded} aria-label={expanded ? "收起工具栏" : "展开工具栏"+(mode ? "（"+mode+"中）" : "")}
        onClick={()=>setOpen(!expanded)}>
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
          {expanded ? <path d="M9 5l7 7-7 7" stroke="currentColor" strokeWidth="2" fill="none"/>
            : mode==="自动" ? <path d="M6 3v18l14-9z"/>
            : mode==="跳过" ? <path d="M3 5v14l9-7zm9 0v14l9-7z"/>
            : [5,12,19].map(x=><circle key={x} cx={x} cy="12" r="2"/>)}
        </svg>
      </button>}
      {(!folded || expanded) && children(wide)}
    </div>
  </>;
}
