import { mediaURL } from "../engine/mediaReader";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { audio } from "../engine/audio";
import { gallery, type Chapter, type Picture } from "../engine/gallery";
import { assetScope, type Manifest } from "../engine/manifest";
import { readAuto } from "../engine/store";
import { trapTab } from "./focus";
import "./gallery.css";

const categories = [["cg","CG"],["scenes","场景"],["music","音乐"]] as const;
type Category = typeof categories[number][0];

// Scene previews are full-sized. Native lazy loading can fetch many screens
// at once, especially while search results are being reordered.
function watchGrid(grid:HTMLDivElement, selected:number|null) {
  const list=grid.parentElement!, album=list.parentElement!;
  const viewport=()=>getComputedStyle(list).overflowY==="visible" ? album : list;
  let pane=viewport(), width=pane.clientWidth, height=pane.clientHeight;
  const item=selected===null ? null : grid.children[selected] as HTMLButtonElement;
  if (item) {
    item.focus({preventScroll:true});
    const rect=item.getBoundingClientRect(), box=pane.getBoundingClientRect();
    if(rect.top<box.top || rect.bottom>box.bottom) item.scrollIntoView({block:"center"});
  } else pane.scrollTop=0;

  let anchor:Element|null=null;
  const resized=()=>pane!==viewport() || width!==pane.clientWidth || height!==pane.clientHeight;
  const remember=()=>{
    if(resized()) return;
    const box=pane.getBoundingClientRect(), focus=document.activeElement;
    const rect=focus?.getBoundingClientRect();
    if(focus && grid.contains(focus) && rect && rect.top<box.bottom && rect.bottom>box.top) {
      anchor=focus;
      return;
    }
    anchor=null;
    if(!pane.scrollTop) return;
    // Probe the first column, stepping beyond a gap if two rows straddle
    // the centre. Avoid reading layout for hundreds of offscreen buttons.
    const x=grid.getBoundingClientRect().left+16, y=box.top+box.height/2;
    for(const dy of [0,16,-16]) {
      const hit=document.elementFromPoint(x,y+dy)?.closest("button");
      if(hit && grid.contains(hit)) {anchor=hit;break;}
    }
  };
  const resize=new ResizeObserver(()=>{
    if(!resized()) return;
    pane=viewport();
    width=pane.clientWidth;
    height=pane.clientHeight;
    anchor?.scrollIntoView({block:"center"});
  });
  resize.observe(list);
  resize.observe(album);
  list.addEventListener("scroll",remember);
  album.addEventListener("scroll",remember);
  grid.addEventListener("focusin",remember);
  remember();
  // The outer dialog also clips the list in compact mode. The list itself
  // expands to the full grid height when its scrollbar moves to the dialog.
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries) {
      if(!entry.isIntersecting) continue;
      const image=entry.target as HTMLImageElement;
      image.src=mediaURL(image.dataset.src!);
      observer.unobserve(image);
    }
  },{root:album,rootMargin:"80px 0px"});
  grid.querySelectorAll("img:not([src])").forEach(image=>observer.observe(image));
  return ()=>{
    observer.disconnect();
    resize.disconnect();
    list.removeEventListener("scroll",remember);
    album.removeEventListener("scroll",remember);
    grid.removeEventListener("focusin",remember);
  };
}

function Photo({picture,onLoaded,onRetry}:{picture:Picture;onLoaded:(src:string)=>void;onRetry:()=>void}) {
  const [state,setState]=useState<"loading"|"ready"|"failed">("loading");
  const [src,setSrc]=useState(picture.image);
  return <div className="album-frame">
    <img alt={picture.name} src={mediaURL(src)} hidden={state!=="ready"}
      onLoad={()=>{setState("ready");onLoaded(mediaURL(src));}} onError={()=>setState("failed")}/>
    {state!=="ready" && <div role="status">
      {state==="loading"?"正在加载图片…":<>图片加载失败
        <button onClick={()=>{
          onRetry();
          setState("loading");
          setSrc(picture.image+"?wa2-retry="+Date.now());
        }}>重新加载</button>
      </>}
    </div>}
  </div>;
}

export function GalleryView(props: { manifest: Manifest; onClose: () => void }) {
  const [saved] = useState(()=>readAuto());
  const [chapter,setChapter] = useState<Chapter>(()=>saved && assetScope(props.manifest,saved.scene)==="root" ? "root" : "ic");
  const [category,setCategory] = useState<Category>("cg");
  const [query,setQuery] = useState("");
  const [zoom,setZoom] = useState<number|null>(null);
  const [now,setNow] = useState(()=>audio.state().bgm);
  const grid = useRef<HTMLDivElement>(null);
  const selected = useRef<number|null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const start = useRef<[number,number]|null>(null);
  const shelf=useMemo(()=>gallery(props.manifest,chapter),[props.manifest,chapter]);
  const term=query.trim().toLowerCase();
  const pictures=useMemo(()=>(category==="cg"?shelf.cg:shelf.scenes)
    .filter(p=>(p.name+" "+p.id).toLowerCase().includes(term)),[category,shelf,term]);
  const music=shelf.music.filter(t=>t.name.includes(term));
  const active = zoom===null ? undefined : pictures[zoom];
  const current=category==="music"?music.length:pictures.length;
  const viewing=!!active;
  useLayoutEffect(()=>{
    if(!grid.current || viewing) return;
    const index=selected.current;
    selected.current=null;
    return watchGrid(grid.current,index);
  },[pictures,viewing]);
  const closePhoto=()=>{
    selected.current=zoom;
    setZoom(null);
  };
  const move=(step:number)=>{
    if(document.activeElement?.closest(".album-frame")) back.current?.focus();
    setZoom(i=>i===null ? null : (i+step+pictures.length)%pictures.length);
  };
  const close=props.onClose;
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if (e.key==="Escape") {
        if (active) closePhoto();
        else if (query) setQuery("");
        else close();
      } else if(active && ["ArrowLeft","ArrowRight"].includes(e.key)) {
        move(e.key==="ArrowLeft"?-1:1);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown",key,true);
    return ()=>window.removeEventListener("keydown",key,true);
  });
  useEffect(()=>{
    if (category!=="music") return;
    const timer=setInterval(()=>setNow(audio.state().bgm),400);
    return ()=>clearInterval(timer);
  },[category]);

  return <div className="overlay album-overlay">
    <div className="album" role="dialog" aria-modal="true" aria-label="回想" onKeyDown={trapTab} hidden={!!active}>
      <header>
        <h2>回想</h2>
        <div className="album-group" role="group" aria-label="篇章">
          {(["ic","root"] as const).map(s=><button key={s} aria-pressed={chapter===s}
            onClick={()=>{setChapter(s);setQuery("");}}>{s==="ic"?"IC":"CC / Coda"}</button>)}
        </div>
        <button autoFocus onClick={close}>关闭</button>
      </header>
      <div className="album-bar">
        <div className="album-group" role="group" aria-label="分类">
          {categories.map(([id,label])=><button key={id} aria-pressed={category===id}
            onClick={()=>{setCategory(id);setQuery("");}}>{label}</button>)}
        </div>
        <span aria-live="polite">{current} {category==="music"?"首":"幅"}</span>
        <input type="search" aria-label="搜索回想" tabIndex={0} placeholder="名称或编号" value={query}
          onChange={e=>setQuery(e.target.value)}/>
      </div>
      <div className="album-scroll" key={category+chapter}>
        {current===0 ? <div className="album-empty">
          <svg viewBox="0 0 56 56" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <rect x="12" y="23" width="32" height="25" rx="5"/>
            <path d="M18 23v-6a10 10 0 0 1 20 0v6M28 33v6"/>
            <circle cx="28" cy="33" r="2"/>
          </svg>
          <strong>{term?"没有匹配的内容":"尚未解锁 CG"}</strong>
          <span>{term?"试试其他名称或编号":"阅读剧情后，看过的画面会自动收录在这里。"}</span>
          <button onClick={()=>{setQuery("");if(!term)setCategory("scenes");}}>{term?"清除搜索":"浏览场景"}</button>
        </div> : category==="music" ?
        <div className="album-music">
          {music.map(t=><button key={t.url} aria-pressed={now===t.url} onClick={()=>{
            void audio.playBgm(t.url,200,t.tail);
            setNow(t.url);
          }}><span>{t.name}</span><small>{now===t.url?"播放中":t.tail?"前奏 · 循环":"单曲"}</small></button>)}
        </div> :
        <div className="album-grid" ref={grid} onKeyDown={e=>{
          if(e.key!=="Home" && e.key!=="End") return;
          e.preventDefault();
          const tile=e.key==="Home"?e.currentTarget.firstElementChild:e.currentTarget.lastElementChild;
          (tile as HTMLButtonElement)?.focus();
        }}>
          {pictures.map((p,i)=><button type="button" key={p.image}
            onClick={()=>setZoom(i)}>
            <img alt="" data-src={p.preview} decoding="async"
              onError={e=>{e.currentTarget.alt="预览加载失败";}}
              onLoad={e=>{e.currentTarget.alt="";}}/>
            <span>{p.name}</span>
          </button>)}
        </div>}
      </div>
      <footer>
        {category==="music" ? <>
          <span>{now ? "正在播放" : "选择曲目试听"}</span>
          <button disabled={!now} onClick={()=>{audio.stopBgmNow();setNow(null);}}>停止播放</button>
        </> : <span>{category==="cg"?"只展示在本篇章看过的 CG":"收录开场与已到访的场景"}</span>}
      </footer>
    </div>
    {active && <div role="dialog" aria-modal="true" aria-label="查看原图" className="album-photo" onKeyDown={trapTab}
      onTouchStart={e=>{const p=e.touches[0];start.current=e.touches.length===1?[p.clientX,p.clientY]:null;}}
      onTouchEnd={e=>{
        if (!start.current) return;
        const [x,y]=start.current; start.current=null;
        const p=e.changedTouches[0],dx=p.clientX-x;
        if(Math.abs(dx)>55 && Math.abs(dx)>Math.abs(p.clientY-y)*1.4)move(dx<0?1:-1);
      }}>
      <Photo key={active.image} picture={active} onRetry={()=>back.current?.focus()} onLoaded={src=>{
        const preview=grid.current?.children[zoom!]?.querySelector("img");
        if(preview?.alt) preview.src=src;
      }}/>
      <nav>
        <button aria-label="上一张" disabled={pictures.length<2} onClick={()=>move(-1)}>‹</button>
        <span aria-live="polite">{active.name}　{(zoom??0)+1}/{pictures.length}</span>
        <button aria-label="下一张" disabled={pictures.length<2} onClick={()=>move(1)}>›</button>
        <button ref={back} autoFocus onClick={closePhoto}>返回</button>
      </nav>
    </div>}
  </div>;
}
