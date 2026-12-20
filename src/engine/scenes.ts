import type { Scenario } from "./flow";
import { fetchData, type Manifest } from "./manifest.ts";

async function read(m:Manifest,key:string,signal:AbortSignal,priority:RequestPriority) {
  // Network responses and service-worker cache hits must match the same release.
  const response=await fetchData("data/"+key,signal,m,priority);
  if (response.status!==200 || /html/i.test(response.headers.get("Content-Type")??""))
    throw new Error("Invalid response for "+key);
  const value=new TextDecoder("utf-8",{fatal:true}).decode(await response.arrayBuffer());
  if (!value || value.includes("\uFFFD") || /^\s*</.test(value))
    throw new Error("Invalid text for "+key);
  return value;
}

async function loadSceneData(m:Manifest,id:string,scope:string,signal:AbortSignal,
                             priority:RequestPriority, known?:Scenario) {
  const uncontrolled=!globalThis.navigator?.serviceWorker?.controller;
  const [txt,program]=await Promise.all([
    read(m,"scripts/"+scope+"/"+id+".txt",signal,priority),
    known ?? read(m,"scenario/"+id+".json",signal,priority).then<Scenario>(JSON.parse),
  ]);
  signal.throwIfAborted();
  if (!Array.isArray(program?.ops) || !program.ops.length || !Number.isInteger(program.entry?.[0]) ||
      program.entry[0]<0 || program.entry[0]>=program.ops.length)
    throw new Error("Invalid program "+id);
  const tokens=txt.split(",");
  for (const op of program.ops) {
    if (("token" in op && tokens[op.token]===undefined) ||
        (op.t==="choice" && (!op.options.length || op.options.some(o=>tokens[o.token]===undefined))) ||
        (op.t==="branch" && (!Number.isInteger(op.to) || op.to<0 || op.to>program.ops.length)))
      throw new Error("Invalid script reference "+id);
  }
  return {id,scope,txt,program,uncontrolled};
}

type SceneData=Awaited<ReturnType<typeof loadSceneData>>;
type Resident={program:Scenario; languages:Map<string,SceneData>};
type Hint={
  id:string; scope:string; controller:AbortController;
  result:Promise<SceneData|undefined>; ready:boolean;
};

/** Scoped to one game session and one manifest. Retain only verified script
 * data, never a Runner, route, history, images or decoded audio. */
export class SceneLibrary {
  private readonly manifest: Manifest;
  private readonly recent=new Map<string,Resident>();
  private hint?:Hint;

  constructor(manifest:Manifest) { this.manifest=manifest; }

  cancelPending() {
    if (this.hint && !this.hint.ready) {
      this.hint.controller.abort();
      this.hint=undefined;
    }
  }

  prepare(id:string,scope:string,onReady?:(program:Scenario)=>void) {
    const recent=this.recent.get(id);
    if (recent?.languages.has(scope) || (this.hint?.id===id && this.hint.scope===scope)) return;
    const sri=this.manifest.integrity;
    if (!sri?.["scenario/"+id+".json"] || !sri["scripts/"+scope+"/"+id+".txt"]) return;
    this.cancelPending();
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),6500);
    const result=loadSceneData(this.manifest,id,scope,controller.signal,"low",recent?.program)
      .then(data=>{
        if (this.hint?.controller===controller) this.hint.ready=true;
        return data;
      }).catch(()=>{
        // Cancel the sibling fetch too. A later foreground read can retry.
        controller.abort();
        if (this.hint?.controller===controller) this.hint=undefined;
        return undefined;
      }).finally(()=>clearTimeout(timeout));
    this.hint={id,scope,controller,result,ready:false};
    if (onReady) void result.then(data=>{
      if (data && this.hint?.controller===controller) onReady(data.program);
    });
  }

  async load(id:string,scope:string,signal:AbortSignal):Promise<SceneData> {
    signal.throwIfAborted();
    const recent=this.recent.get(id);
    const cached=recent?.languages.get(scope);
    const hint=this.hint;
    this.hint=undefined;
    if (hint && hint.id===id && hint.scope===scope) {
      // Hand off cancellation to the navigation. A menu/visibility change
      // may cancel speculation, but must not interrupt the actual read.
      const abort=()=>hint.controller.abort();
      signal.addEventListener("abort",abort,{once:true});
      try {
        const data=await hint.result;
        signal.throwIfAborted();
        if (data) return data;
      } finally { signal.removeEventListener("abort",abort); }
    } else hint?.controller.abort();
    return cached ?? loadSceneData(this.manifest,id,scope,signal,"auto",recent?.program);
  }

  // Commit only after the view accepted the request ticket and restored the
  // cursor. An abandoned navigation cannot evict a working rewind point.
  commit(data:SceneData) {
    const {id,scope,program}=data;
    const entry=this.recent.get(id) ?? {program,languages:new Map<string,SceneData>()};
    entry.languages.set(scope,data);
    this.recent.delete(id);
    this.recent.set(id,entry);
    if (this.recent.size>2) this.recent.delete(this.recent.keys().next().value!);
    const worker=globalThis.navigator?.serviceWorker?.controller;
    if (data.uncontrolled && worker) {
      // A cold first visit can switch controllers between preload and use.
      try {
        worker.postMessage({type:"cache-current-scene",scene:id,
          lang:scope==="root_jp"?"ja":"zh-CN",build:this.manifest.build});
        data.uncontrolled=false;
      } catch { /* A retiring worker must not prevent navigation. */ }
    }
  }
}
