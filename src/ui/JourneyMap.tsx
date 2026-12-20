import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { trapTab } from "./focus";
import { activeJourney, journey, pathTo, type Decision } from "../engine/journey";
import type { SaveBlob } from "../engine/store";
import "./journey.css";

function chapter(node: Decision) {
  const scene = node.save.scene;
  return scene < "2001" ? "IC" : scene < "3001" ? "CC" : scene < "5000" ? "Coda" : "追加";
}

function caption(node: Decision) {
  const lines = node.save.history ?? [];
  const previous = lines[lines.length - 1];
  return previous?.text.slice(0, 48) ?? "分支选择";
}

export function JourneyMap({ load,current }: {load: (blob: SaveBlob) => void; current?:SaveBlob|null}) {
  const [{nodes, temporary}] = useState(journey);
  const active=useMemo(()=>activeJourney(nodes,current),[nodes,current]);
  const [filter, setFilter] = useState("全部");
  const [selected, setSelected] = useState(active.focus??nodes[nodes.length - 1]);
  const [expanded,setExpanded]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  const detail=useRef<HTMLDivElement>(null);
  const labels=useMemo(()=>{
    const names=new Map<Decision,string>();
    const counts=new Map<string,number>();
    for (const node of [...nodes].sort((a,b)=>a.save.idx-b.save.idx || a.id.localeCompare(b.id))) {
      const scene=node.save.scene;
      const number=(counts.get(scene)??0)+1;
      counts.set(scene,number);
      names.set(node,chapter(node)+" · "+scene+" / "+number);
    }
    return names;
  },[nodes]);
  if (!selected) return <p className="dim">到达第一个分支后，这里会记录你的选择。</p>;
  const path = pathTo(nodes, selected);
  const chapters = [...new Set(nodes.map(chapter))].sort();
  const arrived = nodes.filter(n => filter === "全部" || chapter(n) === filter);
  const show = (node: Decision) => {
    setSelected(node);
    if (filter !== "全部") setFilter(chapter(node));
  };
  const label = (node:Decision) => labels.get(node)!;
  const finish=(node?:Decision)=>{
    if (node) show(node);
    setExpanded(false);
    requestAnimationFrame(()=>(node ? detail : trigger).current?.focus());
  };
  const next = nodes.filter(n => n.save.route?.trail?.id === selected.id);
  return <section className="journey" aria-label="已走路线">
    {temporary && <p role="status">存储空间不足或权限受限，新的路线记录仅在本次会话中可用。</p>}
    <div className="journey-overview">
      <button ref={trigger} aria-haspopup="dialog" onClick={()=>setExpanded(true)}>查看全图</button>
      <span>已到达 {nodes.length} 个分支</span>
    </div>
    {expanded && <JourneyChart nodes={nodes} selected={selected} label={label} finish={finish} />}
    <div className="journey-select">
      {chapters.length > 1 && <select aria-label="篇章" value={filter} onChange={e => {
        const name = e.target.value;
        setFilter(name);
        const matching = nodes.filter(n => name === "全部" || chapter(n) === name);
        setSelected(matching[matching.length-1]);
      }}>
        {["全部",...chapters].map(name => <option key={name}>{name}</option>)}
      </select>}
      <select aria-label="已到达的分支" value={selected.id} onChange={e => {
        const node = nodes.find(n => n.id === e.target.value);
        if (node) show(node);
      }}>
        {arrived.slice().reverse().map(n => <option key={n.id} value={n.id}>{label(n)}　{caption(n)}</option>)}
      </select>
    </div>
    <div className="journey-focus" tabIndex={-1} ref={detail}>
      <small>{label(selected)}　{new Date(selected.save.at).toLocaleString()}</small>
      <p>{caption(selected)}</p>
      <button onClick={() => load(selected.save)}>回到此分支</button>
    </div>
    <ul className="journey-branches">
      {!selected.picked.length && <li>尚未选择</li>}
      {selected.picked.map(pick => <li key={pick.value}
        aria-current={active.picks.get(selected.id)===pick.value?"step":undefined}>
        <span>{pick.text}</span>
        {next.filter(n => n.save.route?.trail?.value === pick.value).map(child =>
          <button key={child.id} onClick={() => show(child)}>{label(child)} →</button>)}
      </li>)}
    </ul>
    {path.length > 1 && <>
      <h3>抵达路径</h3>
      <ol className="journey-path">
        {path.slice(0,-1).map((node, i) => {
          const edge = path[i+1].save.route?.trail;
          return <li key={node.id}>
            <button onClick={() => show(node)}>
              <small>{label(node)}</small>
              {node.picked.find(o=>o.value === edge?.value)?.text}
            </button>
          </li>;
        })}
        <li aria-current="step">{label(selected)}</li>
      </ol>
    </>}
  </section>;
}

const column=250, row=174;
type Point={node:Decision; x:number; y:number; parent?:Point; via?:string; children:Point[]};

// Construct only edges witnessed by both the saved trail and an actual pick.
// A missing predecessor stays independent; imported cycles cannot recurse.
function layout(nodes:Decision[]) {
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const children=new Map<Decision,Decision[]>();
  const roots:Decision[]=[];
  for (const node of byId.values()) {
    const edge=node.save.route?.trail;
    const parent=edge && byId.get(edge.id);
    if (!edge || !parent || !parent.picked.some(p=>p.value===edge.value)) roots.push(node);
    else {
      const group=children.get(parent)??[];
      group.push(node);
      children.set(parent,group);
    }
  }
  const points=new Map<Decision,Point>();
  const wrap=Math.ceil(Math.sqrt(nodes.length));
  let left=0, top=0, width=0, height=0;
  for (const root of [...roots,...byId.values()]) {
    if (points.has(root)) continue;
    const stack:{node:Decision;parent?:Point}[]=[{node:root}];
    const tree:Point[]=[];
    let leaves=0, depth=0;
    while (stack.length) {
      const {node,parent}=stack.pop()!;
      if (points.has(node)) continue;
      const via=parent?.node.picked.find(p=>p.value===node.save.route?.trail?.value)?.text;
      const point:Point={node,x:0,y:parent?parent.y+1:0,parent,via,children:[]};
      depth=Math.max(depth,point.y+1);
      parent?.children.push(point);
      points.set(node,point);
      tree.push(point);
      const next=children.get(node)??[];
      for (let i=next.length-1;i>=0;i--) stack.push({node:next[i],parent:point});
    }
    for (const p of tree) if (!p.children.length) p.x=leaves++;
    if (left && left+leaves>wrap) { left=0;top=height; }
    // Derive parent positions from their outermost children, bottom-up.
    for (let i=tree.length-1;i>=0;i--) {
      const p=tree[i], kids=p.children;
      p.x=kids.length ? (kids[0].x+kids[kids.length-1].x)/2 : (left+p.x+.5)*column;
      p.y=(top+p.y+.5)*row;
    }
    left+=leaves;
    width=Math.max(width,left);
    height=Math.max(height,top+depth);
  }
  return {points,width:width*column,height:height*row};
}

function JourneyChart({nodes,selected,label,finish}:{
  nodes:Decision[]; selected:Decision; label:(node:Decision)=>string; finish:(node?:Decision)=>void;
}) {
  const modal=useRef<HTMLDialogElement>(null);
  const view=useRef<HTMLDivElement>(null);
  const cards=useRef(new Map<Decision,HTMLButtonElement>());
  const drag=useRef<{x:number;y:number;left:number;top:number;moved:boolean}>();
  const {points,width,height}=useMemo(()=>layout(nodes),[nodes]);
  const [focus,setFocus]=useState(selected);
  const [zoom,setZoom]=useState<number|null>(1);
  const [fit,setFit]=useState(1);
  const scale=zoom??fit;
  const overview=scale<.5;
  const path=new Set<Decision>();
  for (let p=points.get(focus);p;p=p.parent) path.add(p.node);
  const center=(node:Decision)=>cards.current.get(node)?.scrollIntoView({block:"center",inline:"center"});
  const adjust=(factor:number)=>setZoom(Math.max(.5,Math.min(2,scale*factor)));

  useLayoutEffect(()=>{
    const dialog=modal.current!, pane=view.current!;
    dialog.showModal();
    const resize=()=>{
      setFit(Math.min(1.5,pane.clientWidth/width,pane.clientHeight/height));
    };
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(pane);
    cards.current.get(selected)?.focus({preventScroll:true});
    return ()=>{observer.disconnect();dialog.close();};
  },[width,height,selected]);
  // A pointer-down focuses the card before the click. Moving it then would
  // drop the click or select its neighbour. Recenter only on zoom changes.
  useLayoutEffect(()=>{center(focus);},[scale]);
  useLayoutEffect(()=>{
    // A controller's cancel key is dispatched on window. Consume it before
    // the title screen or game menu also closes the underlying save library.
    const key=(e:KeyboardEvent)=>{
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
      const point=points.get(focus);
      if (e.key==="Escape") finish();
      else if (e.key==="+" || e.key==="=") adjust(1.25);
      else if (e.key==="-") adjust(.8);
      else if (e.key==="0") setZoom(null);
      else if (e.key==="1") setZoom(1);
      else {
        const node=e.key==="Home"?nodes[0]:e.key==="End"?nodes[nodes.length-1]:
          e.key==="PageUp"?point?.parent?.node:e.key==="PageDown"?point?.children[0]?.node:undefined;
        if (!node) return;
        cards.current.get(node)?.focus();
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown",key,true);
    return ()=>window.removeEventListener("keydown",key,true);
  });

  return createPortal(<dialog className="overlay journey-chart" aria-label="已到达的路线全图"
    ref={modal} onCancel={e=>{e.preventDefault();finish();}}>
    <div className="chart-window" onKeyDown={e=>{trapTab(e);e.stopPropagation();}}>
      <header>
        <button onClick={()=>finish()}>返回</button>
        <strong>路线全图</strong>
        <button aria-label="缩小" disabled={scale<=.5} onClick={()=>adjust(.8)}>−</button>
        <button aria-label="还原缩放" onClick={()=>setZoom(1)}>{scale<.01?"<1":Math.round(100*scale)}%</button>
        <button aria-label="放大" disabled={scale>=2} onClick={()=>adjust(1.25)}>＋</button>
        <button aria-pressed={zoom===null} onClick={()=>setZoom(null)}>适应</button>
        <button onClick={()=>{setZoom(1);cards.current.get(selected)?.focus();center(selected);}}>定位</button>
      </header>
      <div className="chart-viewport" ref={view} data-overview={overview || undefined}
        title={overview?"轻触任意位置以放大附近分支":undefined}
        onPointerDown={e=>{
          drag.current=e.pointerType==="mouse" && e.button===0 ?
            {x:e.clientX,y:e.clientY,left:e.currentTarget.scrollLeft,top:e.currentTarget.scrollTop,moved:false} : undefined;
        }}
        onPointerMove={e=>{
          const d=drag.current;
          if (!d || !(e.buttons&1)) return;
          const dx=d.x-e.clientX,dy=d.y-e.clientY;
          if (!d.moved && Math.hypot(dx,dy)<6) return;
          d.moved=true;
          e.currentTarget.setPointerCapture(e.pointerId);
          e.currentTarget.scrollTo(d.left+dx,d.top+dy);
        }}
        onClickCapture={e=>{
          if (!e.detail) return;
          if (drag.current?.moved) {e.stopPropagation();e.preventDefault();return;}
          // A very long route can fit only as a thin overview. Let the whole
          // viewport target the nearest point, not a sub-pixel button.
          if (overview) {
            e.preventDefault();
            e.stopPropagation();
            const rect=e.currentTarget.firstElementChild!.getBoundingClientRect();
            let nearest=focus, best=Infinity;
            for (const {x,y,node} of points.values()) {
              const distance=Math.hypot(e.clientX-rect.left-x*scale,e.clientY-rect.top-y*scale);
              if (distance<best) {best=distance;nearest=node;}
            }
            setZoom(1);
            cards.current.get(nearest)?.focus({preventScroll:true});
          }
        }}>
        <div className="chart-board" style={{width:width*scale,height:height*scale}}>
          <svg viewBox={"0 0 "+width+" "+height} aria-hidden="true">
            {[...points.values()].sort((a,b)=>Number(path.has(a.node))-Number(path.has(b.node))).map(({node,x,y,parent})=>{
              if (!parent) return null;
              const mid=(y+parent.y)/2;
              return <path key={node.id} className={path.has(node)?"on-path":undefined}
                d={["M",parent.x,parent.y,"V",mid,"H",x,"V",y].join(" ")} />;
            })}
          </svg>
          {[...points.values()].map(({node,x,y,via})=>
            <button key={node.id} className="chart-node" aria-current={node===selected?"step":undefined}
              data-path={path.has(node)||undefined} ref={el=>{
                if (el) cards.current.set(node,el);else cards.current.delete(node);
              }}
              style={{left:x*scale,top:y*scale,transform:"translate(-50%,-50%) scale("+scale+")"}}
              onFocus={()=>setFocus(node)} onClick={()=>finish(node)}>
              <strong>{label(node)}</strong>
              <span>{via??(node.save.route?.trail?"前序未记录":"起点")}</span>
              <small>{caption(node)}</small>
            </button>)}
        </div>
      </div>
      <footer>
        <span>{overview?"轻触放大　":""}{label(focus)}　{caption(focus)}</span>
        <small>方向键移动 · 回车查看详情 · 0 适应全图</small>
        <button onClick={()=>finish(focus)}>查看详情</button>
      </footer>
    </div>
  </dialog>, document.body);
}
