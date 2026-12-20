import { useRef, useState } from "react";
import { backupProfile, previousProfile, previewProfile, PROFILE_LIMIT, type Preview } from "../engine/profile";
import "./profile.css";

export function ProfileTransfer({ scenes }: { scenes:string[] }) {
  const input=useRef<HTMLInputElement>(null);
  const [busy,setBusy]=useState(false);
  const [open,setOpen]=useState(false);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [status,setStatus]=useState("");
  const [canUndo]=useState(()=>!!previousProfile());

  async function prepare(action:"download"|"restore"|"undo", file?: File) {
    setPreview(null);
    setBusy(true);
    setStatus("正在校验备份…");
    try {
      if (action==="download") {
        const data=await backupProfile(scenes);
        const anchor=document.createElement("a");
        anchor.href=URL.createObjectURL(new Blob([data],{type:"application/json"}));
        anchor.download="WA2-progress-"+new Date().toISOString().slice(0,10)+".json";
        anchor.click();
        setTimeout(()=>URL.revokeObjectURL(anchor.href),30000);
        setStatus("备份已生成，请妥善保存。");
      } else {
        if (file && file.size>PROFILE_LIMIT) {
          setStatus("文件超过 8 MB，请选择本游戏导出的整包备份。");
          return;
        }
        const raw=action==="undo"?previousProfile():await file?.text();
        if (!raw) throw new Error();
        setPreview(await previewProfile(raw,scenes));
        setStatus("");
      }
    } catch {
      setStatus("校验失败，未修改进度。请检查备份版本、存储权限和剧本资源。");
    } finally {setBusy(false);}
  }

  function apply() {
    if (!preview) return;
    try {
      preview.restore();
      window.location.replace(window.location.pathname);
    } catch {
      setPreview(null);
      setStatus("恢复失败，请检查剩余存储空间，或重新载入备份。");
    }
  }

  const c=preview?.counts;
  return <details className="profile-transfer" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>跨设备备份与恢复</summary>
    <div className="profile-actions">
      <button disabled={busy} onClick={()=>void prepare("download")}>导出全部进度</button>
      <button disabled={busy} onClick={()=>input.current?.click()}>导入整包</button>
      {canUndo && <button disabled={busy} onClick={()=>void prepare("undo")}>恢复导入前进度</button>}
      {open && <input hidden type="file" ref={input} accept=".json,application/json" onChange={e=>{
        const file=e.target.files?.[0];
        e.target.value="";
        if (file) void prepare("restore",file);
      }}/>}
    </div>
    <div role="status">{status}</div>
    {preview && c && <div className="profile-preview">
      <b>整包预览 · {new Date(preview.at).toLocaleString()}</b>
      <p>存档 {c.saves} · 自动备份 {c.checkpoints} · 最近删除 {preview.deleted} · 已读场景 {c.read} · 通关标记 {c.flags} · 回想 {c.gallery} · 分支 {c.decisions} · {c.settings?"含设置":"默认设置"}</p>
      <p>确认后将替换本机全部进度并刷新页面。仅保留最近一次恢复前的副本，请先关闭其他游戏标签页。</p>
      <div className="profile-actions">
        <button onClick={()=>setPreview(null)}>取消</button>
        <button onClick={apply}>确认替换全部进度</button>
      </div>
    </div>}
  </details>;
}
