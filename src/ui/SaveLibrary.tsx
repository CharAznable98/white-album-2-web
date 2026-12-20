import { mediaURL } from "../engine/mediaReader";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { DELETED_KEY, DELETED_LIMIT, MANUAL_KEYS, NOTE_LENGTH, PAGE_COUNT, PAGE_SIZE,
  checkpoints, exportSave, importSave, readAuto, readQuick, readSave, type SaveBlob } from "../engine/store";
import { deleteSave, deletedSaves, matchesSlot, renameSave, restoreDeleted, storageMessage,
  type DeletedSave } from "../engine/manualSaves";
import { loadManifest, sceneryPreview, type Manifest } from "../engine/manifest";
import { unavailableThumbnail } from "../engine/imageCache";
import "./saves.css";
import { JourneyMap } from "./JourneyMap";
import { ProfileTransfer } from "./ProfileTransfer";
import { CloudSave } from "./CloudSave";

interface Props {
  scenes: string[];
  current?: SaveBlob | null;
  save?: (slot: number) => void;
  mode?: "save"|"load"|"journey";
  load: (blob: SaveBlob) => void;
}

type Tab="manual"|"auto"|"journey"|"deleted";
type Edit={slot:number; target:SaveBlob; action:"note"|"remove"|"overwrite"};

function download(blob: SaveBlob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([exportSave(blob)], { type: "application/json" }));
  link.download = `WA2-${blob.scene}-${blob.idx}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function Summary({ blob }: {blob: SaveBlob}) {
  const chapter = blob.scene < "2001" ? "IC" : blob.scene < "3001" ? "CC" : blob.scene < "5000" ? "Coda" : "追加";
  const date = new Date(blob.at);
  return <>
    {blob.note && <strong className="save-note">{blob.note}</strong>}
    <span className="save-excerpt">{chapter} · {blob.scene} · {blob.route ? blob.label : "旧存档 · 从场景开头载入"}</span>
    <small>{isNaN(date.valueOf()) ? blob.at : date.toLocaleString()}</small>
  </>;
}

// Use only scenery, never a character CG, in the small slot preview.
function Scenery({ blob, manifest }: { blob:SaveBlob; manifest?:Manifest }) {
  if (!manifest) return null;
  const name=blob.bg ?? blob.bgStems?.[0];
  const preview=name && sceneryPreview(manifest,blob.scene,name);
  if (!preview) return null;
  const {url,original}=preview;
  const src=mediaURL(url),fallback=mediaURL(original);
  return <img key={url} alt="" src={src} loading="lazy" decoding="async"
    onError={e=>{
      // Offline, the played plate may be cached even if this slot has
      // never been viewed. Online, do not replace a broken 8 KB thumbnail
      // with a surprise download of the original.
      const img=e.currentTarget;
      if (img.getAttribute("src")===src && url!==original) unavailableThumbnail(url);
      if (!navigator.onLine && img.getAttribute("src")!==fallback) img.src=fallback;
      else img.hidden=true;
    }} />;
}

function pages() {
  const counts=Array<number>(PAGE_COUNT).fill(0);
  let recent:{slot:number;blob:SaveBlob}|undefined;
  for (let slot=0;slot<MANUAL_KEYS.length;slot++) {
    const blob=readSave(slot);
    if (!blob) continue;
    counts[Math.floor(slot/PAGE_SIZE)]++;
    if (!recent || (Date.parse(blob.at)||0)>(Date.parse(recent.blob.at)||0)) recent={slot,blob};
  }
  return {counts,recent};
}

// A portrait row can be twice the landscape height. Keep the first
// browsed slot (or the control being edited) rather than a pixel offset.
function followSlot(list:HTMLElement) {
  let width=list.clientWidth,height=list.clientHeight;
  let anchor:HTMLElement|undefined;
  const resized=()=>width!==list.clientWidth || height!==list.clientHeight;
  const remember=()=>{
    if (resized()) return;
    anchor=undefined;
    if (!list.scrollTop) return;
    const box=list.getBoundingClientRect();
    const active=document.activeElement;
    if (active instanceof HTMLElement && list.contains(active) && active.closest(".save-row")) {
      const r=active.getBoundingClientRect();
      if (r.top>=box.top && r.bottom<=box.bottom) anchor=active;
    }
    if (anchor) return;
    for (const el of list.querySelectorAll<HTMLElement>(".save-row")) {
      const r=el.getBoundingClientRect();
      if (r.top>=box.bottom) break;
      if (r.bottom>box.top+Math.min(44,r.height/2)) {anchor=el;break;}
    }
  };
  const observer=new ResizeObserver(()=>{
    if (!resized()) return;
    width=list.clientWidth;
    height=list.clientHeight;
    if (anchor && list.contains(anchor)) {
      const item=anchor.getBoundingClientRect(), box=list.getBoundingClientRect();
      if (item.top<box.top || item.bottom>box.bottom)
        list.scrollTop+=item.top-box.top;
    }
    remember();
  });
  observer.observe(list);
  list.addEventListener("scroll",remember);
  list.addEventListener("focusin",remember);
  remember();
  return ()=>{
    observer.disconnect();
    list.removeEventListener("scroll",remember);
    list.removeEventListener("focusin",remember);
  };
}

export function SaveLibrary({ save, load, scenes, mode, current }: Props) {
  const input=useRef<HTMLInputElement>(null);
  const pager=useRef<HTMLSelectElement>(null);
  const list=useRef<HTMLElement>(null);
  const [manifest,setManifest]=useState<Manifest>();
  const [preview,setPreview]=useState<SaveBlob|null>(null);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [checking,setChecking]=useState(false);
  const [tab,setTab]=useState<Tab>(mode==="journey" ? "journey" : "manual");
  const [page,setPage]=useState(0);
  const [expanded,setExpanded]=useState<number|null>(null);
  const [edit,setEdit]=useState<Edit|null>(null);
  const [note,setNote]=useState("");
  const [revision,refresh]=useReducer(n=>n+1,0);
  const {counts,recent}=useMemo(pages,[revision]);
  const removed=useMemo(deletedSaves,[revision]);
  const quickSlot=useMemo(()=>mode ? null : readQuick(),[mode,revision]);
  const first=page*PAGE_SIZE;
  const slots=useMemo(()=>{
    if (tab==="manual") return Array.from({length:PAGE_SIZE},(_,i)=>readSave(first+i));
    if (tab==="auto") return [readAuto(), ...checkpoints()];
    if (tab==="deleted") return removed.map(row=>row.save);
    return [];
  },[tab,first,removed,revision]);
  const canWrite=tab==="manual" && !!save && mode!=="load";
  const browse=tab==="manual" && !canWrite;
  useLayoutEffect(()=>{
    if (list.current && tab!=="journey") return followSlot(list.current);
  },[tab,page,revision,edit]);
  const reset=()=>{setEdit(null);setNotice("");setError("")};
  const selectTab=(next:Tab)=>{reset();setExpanded(null);setTab(next)};
  const go=(n:number)=>{
    reset();
    setExpanded(null);
    setPage(Math.min(PAGE_COUNT-1,Math.max(0,n)));
    // A boundary button becomes disabled when it reaches its last page.
    if (n<=0 || n>=PAGE_COUNT-1) pager.current?.focus();
  };

  useEffect(()=>{
    if (error) list.current?.querySelector("[role=alert]")?.scrollIntoView({block:"nearest"});
  },[error,revision]);

  useEffect(()=>{
    void loadManifest().then(setManifest).catch(()=>{});
    const change=(e:StorageEvent)=>{
      if (e.key===null || e.key.startsWith("wa2.save.") || e.key===DELETED_KEY || e.key==="wa2.checkpoints") {
        setEdit(null);
        setExpanded(null);
        setNotice("其他标签页已更新存档。");
        refresh();
      }
    };
    window.addEventListener("storage",change);
    return ()=>window.removeEventListener("storage",change);
  },[]);

  async function selectFile(file: File) {
    reset();
    setPreview(null);
    setChecking(true);
    try {
      if (file.size>1024*1024) throw new Error("存档文件过大");
      setPreview(await importSave(await file.text(), scenes));
    } catch {
      setError("无法导入。请确认是本游戏导出的单个存档，且剧本版本兼容。");
    } finally {setChecking(false);}
  }

  function focusSlot(slot:number, action:Edit["action"]|"load"="load") {
    requestAnimationFrame(()=>{
      const row=list.current?.querySelector<HTMLElement>('[data-slot="'+slot+'"]');
      // A long note can be taller than the viewport. Return to its actual
      // control so the next direction key stays at this slot.
      (row?.querySelector<HTMLButtonElement>('[data-action="'+action+'"]:enabled')??row)?.focus();
    });
  }
  function run(action:()=>void) {
    setNotice("");
    setError("");
    try {action();setEdit(null);}
    catch (e) {setError(storageMessage(e));}
    refresh();
  }
  function saveHere(slot:number, target:SaveBlob|null) {
    run(()=>{
      if (!matchesSlot(slot,target)) throw new Error("存档已变更，请重新选择。");
      save?.(slot);
      if (target) focusSlot(slot,"overwrite");
    });
  }
  function begin(slot:number,target:SaveBlob,action:Edit["action"]) {
    reset();
    setNote(target.note??"");
    setEdit({slot,target,action});
  }
  function cancel(slot:number) {
    reset();
    focusSlot(slot,edit?.action);
  }
  useEffect(()=>{
    if (!edit) return;
    // Touch input may move focus to the document when the keyboard closes.
    // Escape should still cancel just this edit, leaving the save menu open.
    const escape=(e:KeyboardEvent)=>{
      if (e.key!=="Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel(edit.slot);
    };
    window.addEventListener("keydown",escape,true);
    return ()=>window.removeEventListener("keydown",escape,true);
  },[edit]);
  function undo(item:DeletedSave) {
    run(()=>{
      const slot=restoreDeleted(item);
      setTab("manual");
      setPage(Math.floor(slot/PAGE_SIZE));
      setNotice("已恢复到存档 "+(slot+1)+"。");
      focusSlot(slot);
    });
  }

  return <section className="save-library" data-browse={browse || undefined} aria-label="存档管理" ref={list} onKeyDown={e=>{
    if (e.nativeEvent.isComposing) return;
    if (!edit && tab==="manual" && (e.key==="PageUp" || e.key==="PageDown") &&
        !(e.target instanceof HTMLInputElement) &&
        (!(e.target instanceof HTMLSelectElement) || e.target===pager.current)) {
      e.preventDefault();
      go(page+(e.key==="PageUp"?-1:1));
      pager.current?.focus();
    }
  }}>
    {browse && recent &&
      <button className="save-recent" key={recent.slot+":"+recent.blob.at} onClick={()=>{
        if (matchesSlot(recent.slot,recent.blob)) load(recent.blob);
        else {refresh(); setNotice("其他标签页已更新存档。");}
      }}>
        <b>存档 {recent.slot+1}</b>
        <span>{recent.blob.note || recent.blob.label || recent.blob.scene}</span>
        <small>{Number.isFinite(Date.parse(recent.blob.at)) ? new Date(recent.blob.at).toLocaleString() : recent.blob.at}</small>
        <strong>读</strong>
      </button>}
    {quickSlot && <section className="save-quick" aria-label="快速存档">
      <div className="save-quick-actions">
        <button onClick={()=>load(quickSlot)}>快速读档</button>
        <button onClick={()=>download(quickSlot)}>导出快速存档</button>
      </div>
      <div className="save-quick-info"><Summary blob={quickSlot}/></div>
    </section>}
    <div className="save-tabs">
      <button aria-pressed={tab==="manual"} onClick={()=>selectTab("manual")}>手动存档</button>
      <button aria-pressed={tab==="auto"} onClick={()=>selectTab("auto")}>自动与备份</button>
      <button className="journey-tab" aria-pressed={tab==="journey"} onClick={()=>selectTab("journey")}>路线图</button>
      <button disabled={checking} onClick={()=>input.current?.click()}>{checking?"校验中…":"导入存档"}</button>
      <input ref={input} type="file" hidden accept=".json,application/json" onChange={e=>{
        const file=e.target.files?.[0];
        e.target.value="";
        if (file) void selectFile(file);
      }}/>
      {(removed.length>0 || tab==="deleted") && <button aria-pressed={tab==="deleted"}
        onClick={()=>selectTab("deleted")}>最近删除 ({removed.length})</button>}
    </div>
    <div className="save-transfer">
      {tab!=="journey" && <CloudSave/>}
      {!save && <ProfileTransfer scenes={scenes}/>}
    </div>
    {preview && <div className="save-row save-preview">
      <div><b>导入预览</b><Summary blob={preview}/><small>载入后将更新自动档，保留手动存档。</small></div>
      <div className="save-actions">
        <button onClick={()=>setPreview(null)}>取消</button>
        <button onClick={()=>load(preview)}>确认载入</button>
      </div>
    </div>}
    {tab==="manual" && <nav className="save-pages" aria-label="手动存档翻页">
      <button aria-label="上一页" disabled={page===0} onClick={()=>go(page-1)}>‹</button>
      <select ref={pager} value={page} aria-label="存档页" onChange={e=>go(Number(e.target.value))}>
        {counts.map((n,p)=><option key={p} value={p}>第 {p+1} 页 · {p*PAGE_SIZE+1}–{(p+1)*PAGE_SIZE} · 已用 {n}/{PAGE_SIZE}</option>)}
      </select>
      <button aria-label="下一页" disabled={page===PAGE_COUNT-1} onClick={()=>go(page+1)}>›</button>
    </nav>}
    {notice && <div role="status" className="save-notice">{notice}
      {tab==="manual" && removed.length>0 && notice.startsWith("已删除") &&
        <button onClick={()=>undo(removed[0])}>撤销删除</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {tab==="journey" ? <JourneyMap load={load} current={current}/> : slots.map((blob,index)=>{
      const slot=first+index;
      const editing=tab==="manual" && edit?.slot===slot ? edit : null;
      const compact=browse && expanded!==slot;
      const title=tab==="manual" ? "存档 "+(slot+1) : tab==="deleted" ? "原存档 "+(removed[index].slot+1)
        : index===0 ? "自动档" : "备份 "+index;
      return <div key={tab+slot} className="save-row" role="group" aria-label={title}
        data-compact={compact || undefined}
        data-slot={tab==="manual"?slot:undefined} tabIndex={-1}>
        <div className="save-info">
          {blob ? <Scenery manifest={manifest} blob={blob}/> : <span className="save-vacant" aria-hidden="true"/>}
          <div><b>{title}</b>{blob ? <Summary blob={blob}/> : <span className="dim">空</span>}</div>
        </div>
        {editing?.action==="note" ? <form className="save-edit" onSubmit={e=>{
          e.preventDefault();
          run(()=>{
            renameSave(slot,editing.target,note);
            setNotice(note.trim()?"备注已保存。":"备注已清除。");
            focusSlot(slot,"note");
          });
        }}>
          <input autoFocus aria-label="存档备注" placeholder="添加备注，留空可清除" value={note}
            maxLength={NOTE_LENGTH} onChange={e=>setNote(e.target.value)}/>
          <button type="button" onClick={()=>cancel(slot)}>取消</button>
          <button type="submit">保存备注</button>
        </form> : editing ? <div key="confirm" className="save-confirm">
          <span>{editing.action==="remove" ? "删除"+title+"？最近删除只保留 "+DELETED_LIMIT+" 个。"
            : "覆盖"+title+"？保留备注，旧进度移至备份。"}</span>
          <button autoFocus onClick={()=>cancel(slot)}>取消</button>
          {editing.action==="remove" ?
            <button className="save-danger" onClick={()=>run(()=>{
              deleteSave(slot,editing.target);
              setNotice("已删除"+title+"。");
              requestAnimationFrame(()=>list.current?.querySelector<HTMLButtonElement>(".save-notice button")?.focus());
            })}>确认删除</button> :
            <button onClick={()=>saveHere(slot,editing.target)}>确认覆盖</button>}
        </div> : <div key="actions" className="save-actions">
          {canWrite && <button data-action="overwrite" onClick={()=>blob?begin(slot,blob,"overwrite"):saveHere(slot,null)}>存</button>}
          {tab==="deleted" ? <button onClick={()=>undo(removed[index])}>恢复</button>
            : <button data-action="load" disabled={!blob} onClick={()=>blob && load(blob)}>读</button>}
          {blob && browse && <button className="save-more" aria-label="备注、导出、删除"
            aria-expanded={!compact} onClick={e=>{
              const row=e.currentTarget.closest(".save-row");
              setExpanded(compact?slot:null);
              requestAnimationFrame(()=>row?.scrollIntoView({block:"nearest"}));
            }}>⋯</button>}
          {blob && !compact && <>
            {tab==="manual" && <button data-action="note" onClick={()=>begin(slot,blob,"note")}>备注</button>}
            <button onClick={()=>download(blob)}>导出</button>
            {tab==="manual" && <button className="save-danger" data-action="remove" onClick={()=>begin(slot,blob,"remove")}>删除</button>}
          </>}
        </div>}
      </div>;
    })}
  </section>;
}
