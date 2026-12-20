import {useSyncExternalStore} from "react";
import {currentLoads,observeLoads,type LoadFailure} from "../engine/loadStatus";
import "./load-indicator.css";

const labels={voice:"语音",image:"画面",script:"场景",movie:"影片"};
const failures:Record<LoadFailure,string>={
  offline:"离线",timeout:"加载超时",network:"网络异常",missing:"资源缺失",
  blocked:"播放受限",unsupported:"浏览器不支持",integrity:"校验失败",decode:"解码失败",unknown:"加载失败",
};
export function LoadIndicator({hidden}:{hidden:boolean}) {
  const loads=useSyncExternalStore(observeLoads,currentLoads);
  if (hidden || !loads.length) return null;
  return <div className="load-indicator">
    {loads.map(item=>{
      const error=item.failure, amount=item.fraction;
      const label=labels[item.kind];
      return <div key={item.id} className="load-row" data-kind={item.kind} data-failure={error}>
        {error ? <>
          <span role="status" title={item.path}>{label} · {failures[error]}</span>
          {item.retry && <button type="button" aria-label={"重试"+label}
            onClick={e=>{e.stopPropagation();item.retry?.();}}>重试</button>}
        </> : <>
          <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true"
            className={amount===undefined?"load-spin":undefined}>
            <circle cx="10" cy="10" r="8" opacity=".25"/>
            <circle cx="10" cy="10" r="8" pathLength="100" strokeDasharray={`${amount??28} 100`}/>
          </svg>
          <span role="progressbar" aria-label={label+"加载中"} aria-valuenow={amount}>
            {label}{amount===undefined?"加载中":" "+amount+"%"}
          </span>
        </>}
      </div>;
    })}
  </div>;
}
