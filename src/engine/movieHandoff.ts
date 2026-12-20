import {audio} from "./audio.ts";
import {hasEntryPreview,preloadImage,preloadPreview,preparedImages} from "./imageCache.ts";
import {mediaCached} from "./mediaReader.ts";
import {startupTransfer} from "./network.ts";
import {permitsPreload,permitsConstrainedPreload,plateAfterClear,postMovieSong,postMovieWipe} from "./lookahead.ts";
import type {Manifest} from "./manifest.ts";
import type {Runner} from "./runner.ts";

// At most one new mask may share the first wipe with the two effects.
// Require a recent real delivery of the previous mask. This conservative
// rate includes contention from the loop that starts during the download.
export function wipeTransfers(entries:PerformanceResourceTiming[],pattern:string,now:number,base=document.baseURI) {
  const path=new URL(pattern,base).href;
  const packed=path.replace(/\.png$/,".webp");
  let item:PerformanceResourceTiming|undefined;
  for (const r of entries) {
    // A controlled image carries an abort token in its fragment and
    // worker-delivered responses report zero network transfer bytes.
    const name=r.name.split("#",1)[0];
    if (name===packed || name===path) item=r;
  }
  if (!item || !(item.transferSize>300 || item.workerStart>0) || item.encodedBodySize<65536 ||
      item.responseStart<=0 || now<item.responseEnd || now-item.responseEnd>5000 ||
      item.responseEnd-item.responseStart<300) return 0;
  const speed=item.encodedBodySize/(item.responseEnd-item.responseStart);
  return speed>=110 ? 2 : speed>=62 ? 1 : 0;
}

// A single confirmed transition owns the requests. The video and
// its trailing WAIT hand off to the same production images and SE channels.
// No scene state, audio clock or canvas is advanced by preparing them.
export class MovieHandoff {
  // The first line releases speculative requests. Its actual effect keeps
  // downloading. Match the exact image command, even if the same artwork
  // returns a few lines later. A stalled stream cannot hold it forever.
  private mix=new WeakMap<Runner,{stems:string[];after:string;idx:number;until:number;cached:boolean}>();
  private protect(runner:Runner,url:string,stems:string[],after:string,idx:number) {
    const mix={stems,after,idx,until:performance.now()+14000,cached:false};
    this.mix.set(runner,mix);
    void mediaCached(url.replace(/\.png$/,".webp")).then(hit=>{mix.cached=hit;});
  }
  // The next scene can arrive while the effect and music are both
  // streaming. Use the authored fade for its preview, not a third
  // full transfer. No lookahead beyond this confirmed image.
  afterClear(manifest:Manifest,runner:Runner) {
    const mix=this.mix.get(runner);
    if (!mix || !audio.volumes.se || !audio.streamingEffect(mix.after)) return;
    const next=plateAfterClear(manifest,runner);
    if (!next) return;
    this.cancel();
    const controller=new AbortController();
    this.active={runner,idx:runner.idx,controller};
    this.protect(runner,next.url,next.stems,mix.after,mix.idx);
    preloadPreview(next.url,controller.signal);
  }
  prioritizeEffect(runner:Runner,url:string) {
    const mix=this.mix.get(runner);
    if (!mix || mix.cached || runner.bgStems!==mix.stems || !audio.volumes.se ||
        !hasEntryPreview(url)) return false;
    // Once playback claims the effect its own cancellation and timeout
    // govern the stream. A competing image midway can drain the buffer.
    return runner.idx===mix.idx ? performance.now()<mix.until : audio.streamingEffect(mix.after);
  }
  private active?:{runner:Runner;idx:number;controller:AbortController;after?:string;afterIdx?:number;pattern?:string;nextPattern?:string;deferEffectUntil?:number};
  get awaitingCue() {return this.active?.afterIdx!==undefined;}
  // After a movie skip, the ambient channel gets the first blocks. Once
  // audible, the remaining wipe can carry the next confirmed one-shot.
  duringWipe(runner:Runner) {
    const task=this.active;
    if (!task?.after || task.runner!==runner || task.afterIdx!==runner.idx ||
        audio.effectStarting || !permitsConstrainedPreload()) return;
    if (task.deferEffectUntil && performance.now()<task.deferEffectUntil) return;
    const mask=task.nextPattern;
    const transfers=task.pattern && mask ? wipeTransfers(
      performance.getEntriesByType("resource") as PerformanceResourceTiming[],task.pattern,performance.now()) : 0;
    if (transfers===1) {
      // The current loop can share with one transfer. Give the mask
      // the first part of this fade, then let the script claim the cue
      // immediately on skip or prefetch it during the remaining fade.
      task.nextPattern=undefined;
      task.deferEffectUntil=performance.now()+1400;
      return mask;
    }
    const url=task.after;
    task.after=undefined;
    void audio.preloadEffect(url,task.controller.signal);
    if (transfers===2) return mask;
  }
  private openingMask=new WeakMap<Runner,number>();
  cancel() {
    this.active?.controller.abort();
    this.active=undefined;
  }
  // The opening WAIT has no video transfer on 3G. Leaving the wait
  // cancels both the delay and an unfinished image before playback.
  prepareOpening(manifest:Manifest,runner:Runner) {
    if (!permitsConstrainedPreload()) return;
    const plan=postMovieWipe(manifest,runner,true);
    if (!plan) return;
    this.cancel();
    const idx=runner.idx;
    const delay=450,wait=runner.events[idx-1];
    // f0000 is 191666 B as WebP or 232308 B as PNG. Leave 200 ms for
    // request setup and decode. A transfer that cannot fit would be
    // discarded at movie start, then downloaded again after buffering.
    if (wait?.t==="effect" && wait.rec.ev==="wait" && performance.getEntriesByType) {
      const sample=startupTransfer(performance.getEntriesByType("resource") as PerformanceResourceTiming[],location.origin);
      const bytes=manifest.losslessPlates?.includes(plan.pattern) ? 192000 : 233000;
      const budget=Number(wait.rec.frames)*1000/60-delay-200;
      if (sample && bytes*sample.ms>budget*sample.bytes) return;
    }
    const controller=new AbortController();
    const {signal}=controller;
    this.active={runner,idx,controller};
    const timer=setTimeout(async()=>{
      if (signal.aborted || runner.idx!==idx || !permitsConstrainedPreload()) return;
      preloadImage(plan.pattern,signal,"chapter");
      if (await preparedImages([plan.pattern],signal) && !signal.aborted)
        this.openingMask.set(runner,plan.idx);
    },delay);
    signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  }
  async prepare(manifest:Manifest,runner:Runner,watching:boolean,remainingMs=0) {
    const fast=permitsPreload();
    if (!fast && !permitsConstrainedPreload()) return;
    const plan=postMovieWipe(manifest,runner,watching);
    if (!plan || this.active?.runner===runner && this.active.idx===plan.idx) return;
    this.cancel();
    const end=performance.now()+remainingMs;
    const {idx,pattern,plate,ambient,after,afterIdx}=plan;
    const controller=new AbortController();
    const {signal}=controller;
    this.active={runner,idx,controller,...(!fast && !watching && ambient && after && manifest.pcmStreams
      ? {after,afterIdx,pattern,nextPattern:postMovieSong(manifest,runner,false)?.pattern} : {})};
    preloadImage(pattern,signal,"chapter");
    // The player can skip at any time. Finish the mask first: sharing
    // that request with ambient audio can stall the entire transition.
    const readyAtExit=!watching && this.openingMask.get(runner)===idx;
    if (readyAtExit) this.openingMask.delete(runner);
    // On a skip, use the post-film WAIT for the small first frame too.
    // An uninterrupted buffered movie already owns the full plate.
    if (!fast && !watching && manifest.savePreviews) preloadPreview(plate,signal);
    if (!fast && !watching) {
      if (ambient && after && manifest.pcmStreams && manifest.entryPreviews?.includes(plate) &&
          audio.supported && audio.volumes.se) {
        this.protect(runner,plate,plan.stems,after,afterIdx);
        if (readyAtExit) void audio.preloadEffect(ambient,signal);
        return;
      }
      if (!readyAtExit) return;
    }
    if (fast) preloadImage(plate,signal,"chapter");
    if (!await preparedImages([pattern],signal) || signal.aborted || runner.idx>idx) return;
    if (!permitsPreload() && !((readyAtExit || watching && runner.idx<idx) && permitsConstrainedPreload())) return;
    if (!fast) preloadImage(plate,signal,"chapter");
    const sound=ambient && audio.preloadEffect(ambient,signal);
    if (!after) return;
    // The one-shot can be much larger than the entire opening shot.
    // Only use spare time after both the art and the loop have arrived.
    const [ready]=await Promise.all([preparedImages([plate],signal),sound]);
    if (!ready || signal.aborted || runner.idx>afterIdx ||
        !(permitsPreload() || watching && runner.idx<idx && permitsConstrainedPreload())) return;
    await audio.preloadEffect(after,signal);
    // A buffered film can leave tens of seconds idle. Finish the smaller
    // mask first. A skip while either SE is loading must not start another
    // large transfer during the following WAIT or on the first line.
    const idle=()=>watching && runner.idx===idx-2 && !signal.aborted &&
      (permitsPreload() || permitsConstrainedPreload());
    if (!idle()) return;
    const next=postMovieSong(manifest,runner);
    if (!next) return;
    preloadImage(next.pattern,signal,"chapter");
    if (!await preparedImages([next.pattern],signal) || !idle() || !audio.volumes.bgm) return;
    const start=performance.now();
    if (!await audio.preloadSong(next.song,signal) || !idle() || !next.following) return;
    // The next confirmed original is smaller than the introductory song.
    // Allow a full song transfer again plus two seconds for jitter. With
    // little time remaining, leave the regular stage preview in charge.
    const now=performance.now();
    if (end-now>Math.max(6000,now-start+2000))
      preloadImage(next.following,signal,"chapter");
  }
}
