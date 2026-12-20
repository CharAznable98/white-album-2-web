import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { readQuick } from "../engine/store";
import { ControlsButton } from "./Controls";
import { trapTab } from "./focus";
import { useInputPrefs } from "./input";
import { SaveLibrary } from "./SaveLibrary";
import "./reading-menu.css";

const titles = { save:"存档", load:"读档", journey:"路线图" };
type Page = keyof typeof titles;
export type MenuEntry = "menu" | Page;
interface Props extends ComponentProps<typeof SaveLibrary> {
  entry: MenuEntry;
  close: () => void;
  quick: (action:"save"|"load") => void;
  log: () => void;
  settings: () => void;
  exit: () => void;
  isFs: boolean;
}

export function ReadingMenu({entry,close,quick,log,settings,exit,isFs,...library}:Props) {
  const { keys } = useInputPrefs();
  const [page, setPage] = useState<Page|null>(entry === "menu" ? null : entry);
  const [hasQuick, setHasQuick] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLButtonElement|null>(null);
  const open = (target: Page) => (e: React.MouseEvent<HTMLButtonElement>) => {
    origin.current = e.currentTarget;
    setPage(target);
  };
  function back() {
    if (entry !== "menu") return close();
    setPage(null);
    requestAnimationFrame(() => origin.current?.focus({preventScroll:true}));
  }
  useLayoutEffect(() => {
    if (page) {
      const escape = (e:KeyboardEvent) => {
        if (e.key !== "Escape" || e.defaultPrevented || e.isComposing ||
          document.querySelector(".controls-guide[open]")) return;
        e.preventDefault();
        back();
      };
      window.addEventListener("keydown",escape);
      return () => window.removeEventListener("keydown",escape);
    }
    const refresh = () => setHasQuick(!!readQuick());
    // The reader's global bindings are suspended while dialogs are open.
    // Activate the corresponding menu control, including its disabled state.
    const shortcut=(e:KeyboardEvent)=>{
      if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey ||
          document.querySelector(".overlay:not(.menu-overlay),dialog[open]")) return;
      const key=e.key.toLowerCase();
      const tool=key===keys.quickSave ? "qsave" : key===keys.quickLoad ? "qload" : null;
      if (!tool) return;
      e.preventDefault();
      panel.current?.querySelector<HTMLButtonElement>('[data-tool="'+tool+'"]')?.click();
    };
    refresh();
    window.addEventListener("storage",refresh);
    window.addEventListener("keydown",shortcut);
    return () => {
      window.removeEventListener("storage",refresh);
      window.removeEventListener("keydown",shortcut);
    };
  },[page,entry,keys]);
  const saves = page && <div className="overlay save-overlay" role="dialog" aria-modal="true"
    aria-label={titles[page]} onKeyDown={trapTab} onClick={e=>{e.stopPropagation(); back();}}>
    <div className="panel save-panel" onClick={e=>e.stopPropagation()}>
      <h2>{titles[page]}<button className="close" autoFocus onClick={back}>关闭</button></h2>
      <SaveLibrary {...library} mode={page}/>
    </div>
  </div>;
  if (entry !== "menu") return saves;
  return <div className="overlay menu-overlay" role={page ? undefined : "dialog"}
      aria-modal={page ? undefined : true} aria-label={page ? undefined : "菜单"}
      onClick={close} onKeyDown={page ? undefined : trapTab}>
    <div ref={panel} className="panel reading-menu" hidden={!!page} onClick={e=>e.stopPropagation()}>
      <div className="reading-emblem" aria-hidden="true" />
      <button className="resume" autoFocus onClick={close}>继续</button>
      <div className="reading-pair save-quick">
        <button data-tool="qsave" aria-keyshortcuts={keys.quickSave} onClick={()=>{quick("save"); setHasQuick(!!readQuick());}}>
          快速存档<kbd aria-hidden="true">{keys.quickSave.toUpperCase()}</kbd>
        </button>
        <button data-tool="qload" aria-keyshortcuts={keys.quickLoad} disabled={!hasQuick} onClick={()=>quick("load")}>
          快速读档<kbd aria-hidden="true">{keys.quickLoad.toUpperCase()}</kbd>
        </button>
      </div>
      <div className="reading-pair">
        <button data-tool="save" onClick={open("save")}>存档</button>
        <button data-tool="load" onClick={open("load")}>读档</button>
      </div>
      <div className="reading-pair">
        <button onClick={log}>历史</button>
        <button onClick={open("journey")}>路线图</button>
      </div>
      <div className="reading-pair">
        <button onClick={settings}>设定</button>
        <ControlsButton/>
        {(document.fullscreenEnabled || isFs) && <button onClick={()=>{
          void (isFs ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(()=>{});
        }}>{isFs ? "退出全屏" : "全屏"}</button>}
        <button onClick={exit}>回到标题</button>
      </div>
    </div>
    {saves}
  </div>;
}
