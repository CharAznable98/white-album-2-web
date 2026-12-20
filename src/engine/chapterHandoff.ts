import {preloadImage,preloadPreview} from "./imageCache.ts";
import {entryCast,entryPlate,indexedPlate,permitsPreload,permitsConstrainedPreload,type Destination} from "./lookahead.ts";
import type {Manifest} from "./manifest.ts";
import type {SceneLibrary} from "./scenes.ts";

type Preparation={
  scene:string; url?:string; controller:AbortController;
  compact:boolean; full:boolean; cast?:string[]; castDue?:boolean;
};

// A confirmed chapter change has two useful windows on a slow link:
// the outgoing pause can carry the scripts and a small preview, and a
// visible chapter card can carry full artwork. Don't predict either on
// a metered opt-out, at a choice, or while reading on 3G.
export class ChapterHandoff {
  private current?:Preparation;
  private shot?:AbortController;
  constructor(private readonly manifest:Manifest,private readonly library:SceneLibrary) {}

  get constrained() {
    return !!(this.current?.compact || this.shot) && permitsConstrainedPreload();
  }
  cancel() {
    this.shot?.abort();
    this.shot=undefined;
    this.current?.controller.abort();
    this.current=undefined;
  }
  enter(scene:string,restoring:boolean) {
    this.shot?.abort();
    this.shot=undefined;
    if (restoring || this.current?.scene!==scene) this.cancel();
  }
  nextShot(urls:string[]) {
    this.shot?.abort();
    this.shot=new AbortController();
    for (const url of urls) preloadImage(url,this.shot.signal,"chapter");
  }
  // A long, already decoded final voice can carry the next backdrop
  // before the chapter pause. Leave scripts and sprites at their cues.
  voicedExit(dest:Destination) {
    const url=indexedPlate(this.manifest,dest);
    if (!url || !this.manifest.losslessPlates?.includes(url) || !permitsConstrainedPreload()) return;
    if (this.current?.scene===dest.scene && this.current.url===url && this.current.full) return;
    this.cancel();
    const controller=new AbortController();
    if (preloadImage(url,controller.signal,"chapter"))
      this.current={scene:dest.scene,url,controller,compact:true,full:true};
  }
  entry(scene:string,url?:string) {
    if (!url || !permitsPreload()) return;
    const prior=this.current;
    if (prior?.scene===scene && prior.url===url && prior.full) return;
    this.cancel();
    const controller=new AbortController();
    if (preloadImage(url,controller.signal,"entry"))
      this.current={scene,url,controller,compact:false,full:true};
  }

  prepare(dest:Destination,scope:string,reduced:boolean,phase:"reading"|"pause"|"card") {
    const compact=!permitsPreload();
    if (compact && (phase==="reading" || reduced || !permitsConstrainedPreload())) return;
    const first=indexedPlate(this.manifest,dest,reduced);
    let task=this.current;
    if (!task || task.scene!==dest.scene || (first && task.url!==first)) {
      this.cancel();
      task=this.current={scene:dest.scene,url:first,controller:new AbortController(),compact,full:false};
    }
    const active=task;
    const {signal}=active.controller;
    const full=!compact || phase==="card";
    const warm=(url?:string)=>{
      if (!url || signal.aborted) return;
      active.url=url;
      // An early tap can reach the pause before the voiced exit's full
      // transfer finishes. A decoded plate suppresses the preview itself.
      if (full) active.full=preloadImage(url,signal,"chapter");
      else if (this.manifest.savePreviews) preloadPreview(url,signal);
    };
    warm(active.url);
    this.library.prepare(dest.scene,scope,program=>{
      if (signal.aborted) return;
      const url=first??entryPlate(this.manifest,dest,program,reduced);
      if (!url) return;
      if (!first) warm(url);
      active.cast=entryCast(this.manifest,dest,program,url);
      if (active.castDue) this.cast(dest.scene);
    });
  }

  cast(scene:string) {
    const task=this.current;
    if (!task || task.scene!==scene || (!permitsPreload() && !this.constrained)) return;
    task.castDue=true;
    for (const url of task.cast??[]) preloadImage(url,task.controller.signal,"chapter");
  }
}
