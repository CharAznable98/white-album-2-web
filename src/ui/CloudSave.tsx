import {useLayoutEffect,useRef,useState,useSyncExternalStore} from "react";
import {cloudState,listVersions,restoreVersion,signIn,signOut,syncCloud,watchCloud} from "../engine/cloudSync";
import "./cloud-save.css";

export const useCloud=()=>useSyncExternalStore(watchCloud,cloudState);
const time=(at:string)=>new Date(at).toLocaleString();
const titles:Record<string,string>={"wa2.save.auto":"自动档","wa2.save.quick":"快存","wa2.journey.v1":"路线图"};
function slot(key:string){
  const id=/^wa2\.save\.(\d+)$/.exec(key)?.[1];
  return id?"存档 "+(Number(id)+1):titles[key]??"游戏进度";
}
function Brief({raw,field}:{raw:string;field:string}){
  const data=JSON.parse(raw);
  const save=data.entries[field];
  return <span>{time(save?.at||data.at)}{!save?" · 已删除":save.label?" · "+save.label:""}</span>;
}

export function CloudSave({standalone=false}:{standalone?:boolean}){
  const account=useCloud();
  const [open,setOpen]=useState(false);
  // Clear credentials on close or account revision, but keep an expanded
  // save-library section open so a successful login can show its result.
  const body=<CloudPanel key={account.session??"guest"} account={account}/>;
  if(standalone) return <div className="cloud-save">{body}</div>;
  return <details className="cloud-save" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>云存档 · {account.conflict?"待确认":account.name||"游客"}</summary>
    {open && body}
  </details>;
}

type CloudPanelState=ReturnType<typeof cloudState>;
function CloudPanel({account}:{account:CloudPanelState}){
  const {name,status,busy,date,conflict,versions,session,progress}=account;
  const container=useRef<HTMLDivElement>(null);
  const notice=useRef<HTMLDivElement>(null);
  const confirm=useRef<HTMLDivElement>(null);
  const [register,setRegister]=useState(false);
  const [username,setUsername]=useState("");
  const [password,setPassword]=useState("");
  const [repeat,setRepeat]=useState("");
  const [warning,setWarning]=useState("");
  const [editing,setEditing]=useState(false);
  const [action,setAction]=useState<"delete"|"versions">();
  const [selected,setSelected]=useState("");
  const reset=()=>{
    setWarning("");setPassword("");setRepeat("");setSelected("");
    setAction(undefined);setRegister(false);
  };
  const version=versions?.find(v=>v.tag===selected);
  const message=warning || (!name && editing && !busy ? "" : status);
  const checking=busy && progress && progress.total>0 ? progress : undefined;
  // The on-screen keyboard can shrink only the visual viewport. Keep the
  // dialog inside it without overriding the browser's pinch zoom.
  useLayoutEffect(()=>{
    const viewport=window.visualViewport;
    const root=container.current!;
    const overlay=root.closest<HTMLElement>(".overlay");
    if(!viewport || !overlay) return;
    const resize=()=>{
      const compact=viewport.scale===1 && viewport.height<innerHeight-2;
      overlay.style.setProperty("--cloud-top",compact?viewport.offsetTop+"px":"");
      overlay.style.setProperty("--cloud-height",compact?viewport.height+"px":"");
      const field=document.activeElement;
      if(field instanceof HTMLInputElement && root.contains(field)) field.scrollIntoView({block:"nearest"});
    };
    resize();
    viewport.addEventListener("resize",resize);
    viewport.addEventListener("scroll",resize);
    return ()=>{
      viewport.removeEventListener("resize",resize);
      viewport.removeEventListener("scroll",resize);
      overlay.style.removeProperty("--cloud-top");
      overlay.style.removeProperty("--cloud-height");
    };
  },[]);
  useLayoutEffect(()=>{
    if (message || checking) notice.current?.scrollIntoView({block:"nearest"});
  },[message,!!checking]);
  useLayoutEffect(()=>{
    if (version) confirm.current?.scrollIntoView({block:"nearest"});
  },[version]);
  const feedback=<div ref={notice} role="status" aria-atomic="true">
    {message}
    {checking && <div className="cloud-progress">
      <progress aria-label="校验进度" value={checking.done} max={checking.total}/>
      <span>{checking.done} / {checking.total}</span>
    </div>}
  </div>;
  return <div ref={container} className="cloud-content">
    {conflict && feedback}
    {!globalThis.crypto?.subtle ? <p>本浏览器不支持加密，请用整包备份。</p> :
    <fieldset disabled={busy}>
      {!name?<form onChange={()=>{setEditing(true);setWarning("");}} onSubmit={e=>{
        e.preventDefault();
        if(busy) return;
        if(register && password!==repeat) {setWarning("两次输入的密码不一致");return;}
        setWarning("");setEditing(false);
        void signIn(username,password,register).then(ok=>{if(ok) reset();});
      }}>
        <label>用户名<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
          value={username} onChange={e=>setUsername(e.target.value)} required maxLength={48}/></label>
        {register && <p id="cloud-warning" className="cloud-warning">账号仅用于云存档和跨平台同步。安全防护未经严谨设计，请勿使用常用密码，以防撞库。</p>}
        <label>密码<input aria-describedby={register?"cloud-warning":undefined} name="password" type="password" autoComplete={register?"new-password":"current-password"}
          value={password} onChange={e=>setPassword(e.target.value)} required maxLength={128}/></label>
        {register && <label>确认密码<input name="confirm" type="password" autoComplete="new-password"
          value={repeat} onChange={e=>setRepeat(e.target.value)} required maxLength={128}/></label>}
        <p>{register?"密码至少 12 位，忘记后无法找回。注册时会备份本机进度。":"游客进度保存在本机。登录后自动同步，关闭页面后保持登录。"}</p>
        <div className="profile-actions">
          <button type="submit">{register?"注册并同步":"登录"}</button>
          <button type="button" onClick={()=>{
            reset();setEditing(true);setRegister(!register);
            container.current?.querySelector("input")?.scrollIntoView({block:"nearest"});
          }}>{register?"返回登录":"注册"}</button>
        </div>
      </form>:<>
        <div className="cloud-identity"><strong>{name}</strong>{date && <time>{time(date)}</time>}</div>
        {action==="delete"?<>
          <p>永久删除「{name}」账户、云存档和全部历史版本？本机进度保留。</p>
          <div className="profile-actions">
            <button onClick={reset}>取消</button>
            <button className="save-danger" onClick={()=>void signOut(session!,true).then(reset)}>确认删除账户</button>
          </div>
        </>:action==="versions"?<>
          {versions?.map(v=><button key={v.tag} className="cloud-version" aria-pressed={selected===v.tag}
            onClick={()=>setSelected(v.tag)}>{time(v.at)} · 存档 {v.counts.saves} · 回想 {v.counts.gallery}</button>)}
          {version && <p>恢复会替换本机和云端进度，当前云端进度将保留在历史版本中。</p>}
          <div ref={confirm} className="profile-actions">
            <button onClick={reset}>返回</button>
            {version && <button onClick={()=>void restoreVersion(version).then(reset)}>确认恢复</button>}
          </div>
        </>:<>
          {conflict && <div className="cloud-conflict">
            {conflict.owner && <p>本机进度来自另一个账户。采用云端会替换本机进度，上传本机会替换此账户的云端进度。</p>}
            {conflict.keys.map(key=><div key={key}><b>{slot(key)}</b>
              <p>本机 · <Brief raw={conflict.local} field={key}/></p>
              <p>云端 · <Brief raw={conflict.remote} field={key}/></p>
            </div>)}
            {!conflict.owner && <p>仅选择以上冲突的进度，其余更改会自动合并。</p>}
            <div className="profile-actions">
              <button onClick={()=>void syncCloud("local",true)}>{conflict.owner?"上传本机进度":"保留本机"}</button>
              <button onClick={()=>void syncCloud("remote",true)}>采用云端</button>
            </div>
          </div>}
          <div className="profile-actions">
            <button onClick={()=>void syncCloud(undefined,true)}>立即同步</button>
            {!conflict && <button onClick={()=>{setAction("versions");void listVersions();}}>历史版本</button>}
            <button onClick={()=>void signOut(session!).then(reset)}>退出登录</button>
            <button className="save-danger" onClick={()=>setAction("delete")}>删除账户</button>
          </div>
        </>}
      </>}
    </fieldset>}
    {!conflict && feedback}
  </div>;
}
