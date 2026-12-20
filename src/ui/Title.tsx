import { mediaURL } from "../engine/mediaReader";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readAuto, type SaveBlob } from "../engine/store";
import { extraSeries } from "../engine/extras";
import { CloudSave,useCloud } from "./CloudSave";
import { SaveLibrary } from "./SaveLibrary";
import { trapTab } from "./focus";
import { Startup } from "./Startup";
import type { Manifest } from "../engine/manifest";
import { ControlsButton } from "./Controls";
import "./title.css";
import { TitleSnow } from "./TitleSnow";
import { ManualView } from "./Overlays";
import { PortCredits } from "./PortCredits";
import "./extras.css";

interface Props {
  profileKey:number;
  titleAssets?: Manifest["titleAssets"];
  lang?: "cn" | "jp";
  scenes: string[];
  startup: string | null;
  firstVisit: boolean;
  onPrepare: (scene:string) => void;
  onNew: () => void;
  onContinue: (save: SaveBlob) => void;
  onSettings: () => void;
  onManual: () => void;
  onChapter: (scene: string) => void;
  onAuto: () => void;
  onGallery: () => void;
  onExtra: (scene: string) => void;
}

function useTitleImage(png:string,variant?:string) {
  const [failed,setFailed]=useState("");
  if (!variant || variant!==png.replace(/\.png$/,".webp") || variant===failed) return {src:mediaURL(png)};
  return {src:mediaURL(variant),onError:()=>setFailed(variant)};
}

export default function Title(props: Props) {

  const lang = props.lang ?? "cn";
  const logo=useTitleImage("assets/bgs/root/T0010.png",props.titleAssets?.logo);
  const [backgroundReady,setBackgroundReady]=useState(false);
  const title=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const root=title.current!;
    return ()=>{
      // Detached <img> elements normally finish loading. A quick new game
      // or restore needs that bandwidth for the scene the reader selected.
      if (!root.isConnected) for (const image of root.querySelectorAll("img"))
        if (!image.complete) image.removeAttribute("src");
    };
  },[]);
  const [cloud,setCloud]=useState(false);
  const account=useCloud();
  const [library, setLibrary] = useState(false);
  const auto = readAuto();
  const {onPrepare}=props;
  const hasAuto=!!auto;
  useEffect(()=>{
    // A first visit needs just 1001's tiny text/program pair. Other
    // chapters require explicit interest. Leave the initial paint alone.
    if (hasAuto || !backgroundReady) return;
    const timer=setTimeout(()=>{
      if (!document.querySelector(".overlay,dialog[open]")) onPrepare("1001");
    },400);
    return ()=>clearTimeout(timer);
  },[hasAuto,backgroundReady,onPrepare]);
  const interest=(scene:string)=>({
    onPointerEnter:()=>onPrepare(scene),
    onFocus:()=>onPrepare(scene),
  });
  const bank=auto && auto.scene<"2001" ? "ic" : "root";
  const stem="assets/bgs/"+bank+"/T0000";
  const background=useTitleImage(stem+".png",props.titleAssets?.[bank]);
  const small=props.titleAssets?.[bank==="root"?"rootPreview":"icPreview"];
  const [poster,setPoster]=useState("");
  useEffect(()=>{
    if (backgroundReady || small!==stem+"-preview.webp") return;
    const timer=setTimeout(()=>{
      const image=title.current?.querySelector<HTMLImageElement>(".title-bg");
      const connection=(navigator as Navigator & {connection?:{saveData?:boolean}}).connection;
      if (image && !image.complete && !document.hidden && navigator.onLine && !connection?.saveData)
        setPoster(small);
    },120);
    return ()=>clearTimeout(timer);
  },[backgroundReady,small,stem]);
  const [chOpen, setChOpen] = useState(false);
  const [exOpen, setExOpen] = useState(false);
  const [credits,setCredits]=useState<"notice"|"manual"|null>(null);
  const manualLink=useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  // Restore during the same React commit that removes the focused dialog.
  // A passive effect can run after the gamepad has polled a new press.
  useLayoutEffect(() => {
    if (library || chOpen || exOpen || cloud || credits) return;
    trigger.current?.focus();
    trigger.current = null;
  }, [library, chOpen, exOpen, cloud, credits]);
  useEffect(() => {
    document.title = "WHITE ALBUM 2 ～closing chapter～";
  }, []);
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.repeat) {
        if (cloud) setCloud(false);
        else if (library) setLibrary(false);
        else if (exOpen) setExOpen(false);
        else if (chOpen) setChOpen(false);
        else if (credits==="notice") setCredits(null);
      }
      if (document.querySelector(".overlay, .controls-guide[open]")) return;
      if (e.key !== "Enter") return;
      // let a focused button handle its own activation (Enter on 设定 must
      // not also start the game)
      const el = document.activeElement;
      if (el && el.tagName === "BUTTON") return;
      props.onNew();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onNew, library, exOpen, chOpen, cloud, credits]);
  const item=(name:string, cn:string, jp:string, action:React.MouseEventHandler<HTMLButtonElement>)=>
    <button className="title-item" aria-label={name} onClick={action} {...(action===props.onNew ? interest("1001") : {})}>
      <span className="title-type" aria-hidden="true">{lang==="jp"?jp:cn}</span>
    </button>;
  return (
    <div className="title-wrap" ref={title}>
      <img className="title-bg" data-bank={bank} {...background} alt="" onLoad={()=>setBackgroundReady(true)} />
      {/* Keep the same camera clock on both planes. Cover incremental
          image scanlines until the full background has actually arrived. */}
      {!backgroundReady && small && <span aria-hidden className="title-poster" data-bank={bank}
        style={poster && poster===small ? {backgroundImage:'url("'+mediaURL(poster)+'")'} : undefined} />}
      <TitleSnow />
      <Startup src={props.startup} firstVisit={props.firstVisit} logo={logo} />
      <div className="menu">
        {item("新游戏","开始游戏","はじめから",props.onNew)}
        {item("读档","继续游戏","つづきから",e=>{trigger.current=e.currentTarget;setLibrary(true);})}
        {item("设定","系统设置","オプション",props.onSettings)}
        {item("回想","回想","スペシャル",props.onGallery)}
        {item("追加","电子小说","デジタルノベル",e=>{trigger.current=e.currentTarget;setExOpen(true);})}
        {item(lang==="jp"?"移植について":"移植说明","移植说明","移植について",e=>{
          trigger.current=e.currentTarget;
          setCredits("notice");
        })}
        <div className="title-tools">
          {auto && <button onClick={props.onAuto} aria-label="自动档" {...interest(auto.scene)}>
            <svg viewBox="0 0 24 24"><path d="M4 10a8.5 8.5 0 1 1 1 6M4 4v6h6M12 7v5l3 2"/></svg>
          </button>}
          <button aria-label="章节选择" onClick={e=>{trigger.current=e.currentTarget;setChOpen(true);}}>
            <svg viewBox="0 0 24 24"><path d="M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5"/></svg>
          </button>
          <button aria-label="手册" onClick={props.onManual}>
            <svg viewBox="0 0 24 24"><path d="M12 6q-4-3-10-1v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14"/></svg>
          </button>
          <ControlsButton icon />
          <button className="title-cloud" aria-label="云存档" data-conflict={account.conflict?true:undefined}
            aria-description={account.conflict?"待确认":account.name||"登录"}
            title={account.conflict?"待确认":account.name||"登录"}
            onClick={e=>{trigger.current=e.currentTarget;setCloud(true);}}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 18a4.5 4.5 0 0 1-.45-9A6.5 6.5 0 0 1 18 8a5 5 0 0 1 0 10"/>
              {account.conflict ? <path d="M12 9v4m0 2.5v.1" strokeWidth="2.2"/> :
                account.name ? <path d="m8 15 3 3 5-6"/>:<path d="M12 20v-9m-4 4 4-4 4 4"/>}</svg>
            <span>{account.conflict?"待确认":account.name||"登录"}</span>
          </button>
        </div>
      </div>
      <img className="title-credit" alt="©2009,2011 Leaf / AQUAPLUS" src={mediaURL("assets/bgs/root/T0020.png")} />
      {credits==="notice" && <PortCredits lang={lang} close={()=>setCredits(null)}
        manualLink={manualLink} openManual={()=>setCredits("manual")} />}
      {credits==="manual" && <ManualView initialPage="thanks" onClose={()=>{
        setCredits("notice");
        requestAnimationFrame(()=>manualLink.current?.focus());
      }}/>}
      {cloud && <div className="overlay" onClick={()=>setCloud(false)} onKeyDown={trapTab}>
        <div className="panel cloud-panel" role="dialog" aria-modal="true" aria-label="云存档" onClick={e=>e.stopPropagation()}>
          <h2>云存档<button autoFocus className="close" onClick={()=>setCloud(false)}>关闭</button></h2>
          <CloudSave standalone/>
        </div>
      </div>}
      {library && (
        <div className="overlay" onClick={() => setLibrary(false)} onKeyDown={trapTab}>
          <div className="panel save-panel" role="dialog" aria-modal="true" aria-label="读档" onClick={e => e.stopPropagation()}>
            <h2>读档<button autoFocus className="close" onClick={() => setLibrary(false)}>关闭</button></h2>
            <SaveLibrary key={props.profileKey} scenes={props.scenes} load={props.onContinue} />
          </div>
        </div>
      )}
      {exOpen && (
        <div className="overlay" onClick={() => setExOpen(false)} onKeyDown={trapTab}>
          <div className="panel extras-panel" role="dialog" aria-modal="true" aria-label="追加短篇" onClick={(e) => e.stopPropagation()}>
            <h2 lang="zh-CN">追加短篇<button className="close" onClick={() => setExOpen(false)}>关闭</button></h2>
            <div className="exlist">
              {extraSeries.map(book => (
                <section key={book.edition} aria-labelledby={"extra-" + book.edition}>
                  <div className="extra-edition">{book.edition} 特典</div>
                  <h3 id={"extra-" + book.edition}>{book[lang]}</h3>
                  <div className="extra-subtitle" lang={lang === "cn" ? "ja" : "zh-CN"}>
                    {lang === "cn" ? book.jp : book.cn}
                  </div>
                  {book.chapters.map(item => {
                    const [number, title] = item[lang].split("　");
                    return (
                      <button key={item.scene} data-scene={item.scene} aria-label={item[lang]}
                        autoFocus={item === extraSeries[0].chapters[0]} onClick={() => props.onExtra(item.scene)}>
                        <span>{number}</span>{title}
                      </button>
                    );
                  })}
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
      {chOpen && (
        <div className="overlay" onClick={() => setChOpen(false)} onKeyDown={trapTab}>
          <div className="panel" role="dialog" aria-modal="true" aria-label="章节选择" onClick={(e) => e.stopPropagation()}>
            <h2>章节选择<button className="close" onClick={() => setChOpen(false)}>关闭</button></h2>
            <div className="chapter-options">
              <button autoFocus aria-label="IC 篇" onClick={() => props.onChapter("1001")} onPointerEnter={()=>onPrepare("1001")}>-introductory chapter-</button>
              <button aria-label="CC 篇" onClick={() => props.onChapter("2001")} {...interest("2001")}>-closing chapter-</button>
              <button aria-label="Coda 篇" onClick={() => props.onChapter("3001")} {...interest("3001")}>-coda-</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
