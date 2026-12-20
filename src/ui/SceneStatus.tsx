import { useEffect, useRef } from "react";

export type SceneRequest = { id:string; retry?:()=>void; offline?:boolean; timedOut?:boolean; invalidSave?:boolean };

export function SceneStatus({request,exit}:{request:SceneRequest;exit:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  const {retry,offline,id}=request;
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    if (retry && offline) window.addEventListener("online",retry,{once:true});
    return ()=>{
      dialog.close();
      if (retry) window.removeEventListener("online",retry);
    };
  },[retry,offline]);
  return <dialog ref={ref} className="panel scene-status" aria-labelledby="scene-status-title"
    role={retry || request.invalidSave?"alertdialog":"dialog"} onCancel={event=>{event.preventDefault();exit();}}>
    <h2 id="scene-status-title">{request.invalidSave?"存档不兼容":retry?"场景载入失败":"正在载入场景"} · {id}</h2>
    {retry && <p>{offline?"当前离线，联网后会自动重试。":request.timedOut?"场景加载超时，原有存档已保留。":"请检查网络或资源版本后重试。原有存档已保留。"}</p>}
    {request.invalidSave && <p>存档位置或分支记录无效，原存档已保留。</p>}
    {!retry && !request.invalidSave && <progress aria-label="场景加载中" />}
    <div className="row">
      {retry && <button onClick={retry}>重试载入</button>}
      <button className="scene-exit" onClick={exit}>返回标题</button>
    </div>
  </dialog>;
}
