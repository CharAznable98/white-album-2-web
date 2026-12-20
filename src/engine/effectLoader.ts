// Keep the compression worker out of the script interpreter and Node tools.
// One decoder handles the queue. Large samples transfer without copying.
type Job={resolve:(wav:ArrayBuffer)=>void; reject:(reason:unknown)=>void; detach:()=>void};
export class EffectLoader {
  private worker?:Worker;
  private jobs=new Map<number,Job>();
  private id=0;
  private idle?:number;
  private files=new Set<string>();
  private create:()=>Worker;
  constructor(names:string[],create:()=>Worker) {
    this.create=create;
    for (const name of names) {
      if (!/^se\/(root|ic)\/se\d{5}\.ogg$/.test(name)) throw new Error("音效索引损坏");
      this.files.add("assets/audio/"+name);
    }
  }
  path(logical:string) {
    return this.files.has(logical) ? logical.slice(0,-4)+".bin" : logical;
  }
  private stop() {
    this.worker?.terminate();
    this.worker=undefined;
    for (const job of this.jobs.values()) {
      job.detach();
      job.reject(new Error("音效解压失败"));
    }
    this.jobs.clear();
    clearTimeout(this.idle);
  }
  private start() {
    const worker=this.worker=this.create();
    worker.onmessage=({data:{id,wav}})=>{
      const job=this.jobs.get(id);
      if (!job) return;
      this.jobs.delete(id);
      job.detach();
      if (wav instanceof ArrayBuffer) job.resolve(wav);
      else job.reject(new Error("音效校验失败"));
      if (!this.jobs.size) this.idle=window.setTimeout(()=>this.stop(),30000);
    };
    worker.onerror=worker.onmessageerror=()=>this.stop();
    return worker;
  }
  decode(raw:ArrayBuffer,signal:AbortSignal) {
    signal.throwIfAborted();
    clearTimeout(this.idle);
    const worker=this.worker ?? this.start();
    const id=++this.id;
    return new Promise<ArrayBuffer>((resolve,reject)=>{
      const abort=()=>{
        this.jobs.delete(id);
        reject(signal.reason);
        if (!this.jobs.size) this.stop();
      };
      signal.addEventListener("abort",abort,{once:true});
      this.jobs.set(id,{resolve,reject,detach:()=>signal.removeEventListener("abort",abort)});
      try { worker.postMessage({id,raw},[raw]); }
      catch { this.stop(); }
    });
  }
}
