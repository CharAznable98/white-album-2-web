import { decodeClip } from "./codec.ts";
import { permitsConstrainedPreload, permitsPreload } from "./lookahead.ts";
import { waitForStageArt } from "./imageCache.ts";
import { fetchMusic,resumePrefix,nextBridge,type MusicStart,type OfferMusic } from "./musicStart.ts";
import { EffectLoader } from "./effectLoader.ts";
import {EffectStream,validatedStreams,type StreamSpec} from "./streamEffect.ts";
import {assembleEffect,type EarlySound} from "./streamPlayback.ts";
import { VoicePacks, fetchBytes, type VoiceIndex, type VoiceProgress } from "./voicePacks.ts";
import { voiceDuration, VoiceIntegrityError, voiceFailure } from "./voiceDelivery.ts";
import { beginLoad } from "./loadStatus.ts";
import { voiceIndex, type VoiceMix } from "./voiceMix.ts";

/** A channel owns its scheduled sources, including any pending decode. */
type Bus = "voice" | "se" | "bgm";
export type ReplayResult = "ended" | "cancelled" | "failed";
export type MusicPosition = { part: 0 | 1; seconds: number };
type Clock = { started: number; lengths: number[] };
export type SoundPart={url:string;ch:number;loop:boolean;vol:number;fadeMs:number;offset?:MusicPosition;concert?:boolean};
type Concert={anchor?:number};
type Prepared={url:string;abort:AbortController;data:Promise<AudioBuffer|null>};
type PendingAudio={abort:AbortController;data:Promise<ArrayBuffer|null>};
export type RestorePlan=<T>(start:()=>T)=>T;
type SyncPoint=()=>Promise<number>;
type MusicOffer={offer:OfferMusic;lead?:number;prefix?:ReturnType<typeof resumePrefix>;extend?:boolean};
type EffectOffer={emit:EarlySound;seek:number};
type StartOptions={
  tail?:string;
  offset?:MusicPosition;
  complete?:(result:ReplayResult)=>void;
  sync?:SyncPoint;
  concert?:Concert;
  prepared?:Prepared;
};
interface Playing {
  url: string;
  volume:number;
  sources: AudioBufferSourceNode[];
  gain: GainNode;
  loop: boolean;
  abort: AbortController;
  tail?: string;
  offset: MusicPosition;
  clock?: Clock;
  complete?: (result:ReplayResult)=>void;
  pendingLevel?: {vol:number;ms:number};
  synchronizing?:boolean;
  concert?:Concert;
  restored?:boolean;
  awaitingTail?:boolean;
  tailLead?:number;
  // Seconds scheduled since offset, excluding any stalls. The buffer's
  // absolute cursor is offset.seconds + streamed, including after a seek.
  streamed?:number;
  resumedAt?:number;
}

// Positions are relative to the actual decoded part, not the containing song.
// AudioContext.currentTime freezes on suspend, unlike performance.now().
export function musicPosition(start: MusicPosition, lengths: number[], loop: boolean, elapsed: number): MusicPosition {
  let part = start.part;
  let seconds = start.seconds + Math.max(0, elapsed);
  if (!part && lengths.length===2 && seconds>=lengths[0]) {
    part=1;
    seconds-=lengths[0];
  }
  const duration=lengths[part];
  return {part,seconds:loop && seconds>=duration ? seconds%duration : Math.min(seconds,duration)};
}
function contextType() {
  return window.AudioContext ?? (window as unknown as {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
}

function ramp(gain: AudioParam, value: number, ms: number, now: number) {
  gain.cancelScheduledValues(now);
  gain.setValueAtTime(gain.value, now);
  if (ms > 0) gain.linearRampToValueAtTime(value, now + ms/1000);
  else gain.setValueAtTime(value, now);
}

// Keep enough time for the second file at the measured intro throughput,
// plus 35% and 2.5 seconds for jitter and decoding. Never delay a short
// intro, a near-end resume, or a song that lacks verified size metadata.
export function loopSlack(remainingMs:number,elapsedMs:number,introBytes?:number,loopBytes?:number,
    sharedBytes=0,openingBytes=0,watchdogMs=elapsedMs,extensionBytes=0) {
  if (!introBytes || !loopBytes || remainingMs<12000 || elapsedMs<0) return 0;
  const transfer=(bytes:number)=>elapsedMs*bytes/(introBytes+sharedBytes)*1.35+2500;
  let reserve=Math.max(12000,transfer(loopBytes));
  // A single loop download may have two usable cuts. Reserve time for
  // every handoff: the first at the cue, the longer prefix at +12 s, and
  // the complete track at +32 s. Keep the original budget without them.
  const first=openingBytes>0 && openingBytes<loopBytes;
  const extended=first && extensionBytes>openingBytes && extensionBytes<loopBytes;
  if (sharedBytes && first)
    reserve=Math.max(8000,transfer(openingBytes),extended ?
      Math.max(transfer(extensionBytes)-12000,reserve-32000) : reserve-12000);
  // Early playback restarted the watchdog. Keep elapsedMs (including
  // contention) for the rate estimate, but use wall time since that
  // restart for the remaining wait. The loop gets a separate deadline.
  const budget=sharedBytes || first ? Math.min(remainingMs-reserve,29000-watchdogMs) :
    Math.min(remainingMs,30000-elapsedMs)-reserve;
  const cap=sharedBytes ? (extended ? 12000 : 10000) : 6500;
  return Number.isFinite(budget) ? Math.max(0,Math.min(cap,budget)) : 0;
}

function waitForEffects(streams:Iterable<EffectStream>,signal:AbortSignal,ms:number) {
  return new Promise<void>(resolve=>{
    const done=()=>{
      clearTimeout(timer);
      signal.removeEventListener("abort",done);
      resolve();
    };
    const timer=setTimeout(done,ms);
    signal.addEventListener("abort",done,{once:true});
    if (signal.aborted) done();
    else void Promise.all(Array.from(streams,stream=>stream.complete)).then(done);
  });
}

export class AudioManager {
  private activeEffects=new Set<EffectStream>();
  anticipateWipe() {
    // One native-size WebP alpha plane, rounded up from 249,986 B.
    for (const stream of this.activeEffects) stream.competingBytes=256*1024;
  }
  streamingEffect(logical:string) {
    const url=this.physical.get(logical)??logical;
    const spec=this.streams.get(url);
    if (!spec) return false;
    for (const stream of this.activeEffects) if (stream.uses(spec)) return true;
    return false;
  }
  get sharingAudio() {
    const music=this.channels.get("bgm");
    return this.activeEffects.size>0 && !!music?.tail && (!music.clock || !!music.streamed);
  }
  private introAt=0;
  get prioritizingIntro() {
    const music=this.channels.get("bgm");
    // Restores start both downloads together, without a chapter pause
    // to buffer the ambience. Only defer full art behind a usable preview.
    return !!music?.tail && (!music.clock || !!music.restored && this.effectStarting) &&
      !!this.volumes.bgm && !!this.volumes.se && this.activeEffects.size>0 &&
      performance.now()-this.introAt<(music.restored ? 6500 : 3500);
  }
  private musicBytes?:Record<string,number>;
  private musicStarts?:Record<string,MusicStart>;
  configureMusic(bytes?:Record<string,number>,starts?:Record<string,MusicStart>) {
    this.musicBytes=bytes;
    this.musicStarts=starts;
  }
  private packs?:VoicePacks;
  private effects?:EffectLoader;
  private retryAudio=new Set<string>();
  private streams=new Map<string,StreamSpec>();
  configureEffects(names:string[]|undefined,create:()=>Worker,index?:Record<string,StreamSpec>) {
    this.effects=names?.length ? new EffectLoader(names,create) : undefined;
    this.streams=validatedStreams(this.effects && globalThis.crypto?.subtle ? index : undefined);
  }
  private physical=new Map<string,string>();
  private lookahead?:AbortController;
  private restoring?:Map<string,PendingAudio>;
  private effectHints=new Map<string,PendingAudio & {stream?:EffectStream;detach:()=>void;cancel:()=>void}>();
  private songHint?:{url:string;cancel:()=>void;bytes?:ArrayBuffer};
  configureVoicePacks(index?:VoiceIndex,aliases:Record<string,string>={}) {
    const map=new Map<string,string>();
    const valid=/^(bgm|se)\/(root|ic)\/\1\d{5}\.ogg$/;
    for (const [from,to] of Object.entries(aliases)) {
      const type=valid.exec(from)?.[1];
      if (!type || typeof to!=="string" || valid.exec(to)?.[1]!==type ||
          Object.prototype.hasOwnProperty.call(aliases,to))
        throw new Error("音频资源索引损坏");
      map.set("assets/audio/"+from,"assets/audio/"+to);
    }
    this.physical=map;
    this.packs=index ? new VoicePacks(index) : undefined;
  }
  cancelLookahead() {
    this.lookahead?.abort();
    this.lookahead=undefined;
  }
  preloadVoice(url:string) {
    this.cancelLookahead();
    if(!this.packs || this.cache.has(url) || !this.volumes.voice || !permitsPreload()) return;
    this.lookahead=new AbortController();
    // Speculation must never block playback, create an AudioContext or
    // decode PCM. A failed prefetch is retried on actual demand.
    void this.packs.preload(url,this.lookahead.signal).catch(()=>{});
  }

  // The movie may finish long before the first music cue. Hold one
  // complete, compressed intro through the following lines. Never start
  // playback or allocate decoded PCM during the movie.
  async preloadSong(logical:string,signal:AbortSignal) {
    const url=this.physical.get(logical)??logical;
    const start=this.musicStarts?.[url],total=this.musicBytes?.[url];
    if (signal.aborted || !this.volumes.bgm || typeof window==="undefined" || !this.supported || !start ||
        !total || total>4*1024*1024 || this.retryAudio.has(url) || this.channels.has("bgm") ||
        !/^assets\/audio\/bgm\/(?:ic|root)\/bgm\d{5}\.ogg$/.test(url)) return false;
    if (this.cache.has(url)) return true;
    if (this.songHint?.url===url) return !!this.songHint.bytes;
    this.cancelSongPreload();
    const controller=new AbortController();
    const cancel=()=>{
      clearTimeout(timer);
      controller.abort();
      if (this.songHint?.cancel===cancel) this.songHint=undefined;
    };
    this.songHint={url,cancel};
    let timer=setTimeout(cancel,30000);
    signal.addEventListener("abort",cancel,{once:true});
    try {
      const bytes=await fetchMusic(url,controller.signal,total,start);
      if (this.songHint?.cancel!==cancel) return false;
      this.songHint.bytes=bytes;
      clearTimeout(timer);
      timer=setTimeout(cancel,90000);
      return true;
    } catch { cancel(); return false; }
    finally { signal.removeEventListener("abort",cancel); }
  }
  cancelSongPreload() { this.songHint?.cancel(); }

  // Only the caller knows when the movie has enough buffered data to
  // spare the link. Keep compressed bytes until a real sound cue arrives.
  async preloadEffect(logical:string,signal:AbortSignal):Promise<void> {
    if (signal.aborted || !this.volumes.se || typeof window==="undefined" || !this.supported ||
        !/^assets\/audio\/se\/(?:ic|root)\/se\d{5}\.ogg$/.test(logical)) return;
    const url=this.physical.get(logical)??logical;
    const path=this.effects?.path(url)??url;
    const existing=this.effectHints.get(path);
    if (existing) { await (existing.stream?.complete??existing.data); return; }
    if (this.effectHints.size>=2 || this.cache.has(url) || this.retryAudio.has(path)) return;
    for (const playing of this.channels.values())
      if ((this.physical.get(playing.url)??playing.url)===url) return;
    for (const prepared of this.prepared.values())
      if ((this.physical.get(prepared.url)??prepared.url)===url) return;

    const abort=new AbortController();
    const detach=()=>{
      clearTimeout(timer);
      signal.removeEventListener("abort",cancel);
      if (this.effectHints.get(path)?.abort===abort) this.effectHints.delete(path);
    };
    const cancel=()=>{detach();abort.abort();};
    const timer=setTimeout(cancel,30000);
    signal.addEventListener("abort",cancel,{once:true});
    const spec=this.streams.get(url);
    const stream=spec ? new EffectStream(spec,abort.signal,true) : undefined;
    const data=stream ? Promise.resolve(null) : fetchBytes(path,abort.signal,true).catch(()=>null);
    this.effectHints.set(path,{abort,data,stream,detach,cancel});
    const bytes=await (stream?.complete??data);
    clearTimeout(timer);
    if (!bytes) detach();
  }

  cancelEffectPreloads() {
    for (const task of this.effectHints.values()) task.cancel();
  }

  // A save already identifies the exact clips. Fetch only their compressed
  // bytes while validating the scene. The playing scene keeps its own audio.
  prepareRestore(urls:string[],signal:AbortSignal):RestorePlan|undefined {
    if (!urls.length || signal.aborted || typeof window==="undefined" || !this.supported || !permitsPreload() ||
        (navigator as Navigator & {connection?:{type?:string}}).connection?.type==="cellular") return;
    const loose=new Map<string,PendingAudio>();
    const packed=new AbortController();
    const discard=()=>{
      packed.abort();
      for (const task of loose.values()) task.abort.abort();
      loose.clear();
    };
    signal.addEventListener("abort",discard,{once:true});
    for (const logical of urls.slice(0,2)) {
      const url=this.physical.get(logical) ?? logical;
      if (this.cache.has(url) || this.retryAudio.has(url) || loose.has(url)) continue;
      if (url.startsWith("assets/audio/voice/") && this.mix[this.performer(url)]===0) continue;
      if (this.packs?.packed(url)) {
        // The decoder can consume an early clip before the entire pack
        // arrives. Its own reader takes over when restore is committed.
        void this.packs.preload(url,packed.signal).catch(()=>{});
      } else {
        const abort=new AbortController();
        const data=fetchBytes(url,abort.signal,true).catch(()=>null);
        loose.set(url,{abort,data});
      }
    }
    return start=>{
      if (packed.signal.aborted) return start();
      signal.removeEventListener("abort",discard);
      // Only synchronous channel starts from this particular restore may
      // claim these transfers. Never publish them to unrelated playback.
      this.restoring=loose;
      try { return start(); }
      finally { this.restoring=undefined; discard(); }
    };
  }
  private ctx: AudioContext | null = null;
  private buses!: Record<Bus, GainNode>;
  private cache = new Map<string, AudioBuffer>();
  private bytes = 0;
  private channels = new Map<string, Playing>();
  private prepared = new Map<number,Prepared>();
  private mix:VoiceMix={};
  private roles?:Record<string,string>;
  private performer=voiceIndex();
  private speakers=new Map<number,GainNode>();
  private fading = new Set<Playing>();
  private effectId = 0;
  private duck = false;
  volumes = { bgm: 0.8, se: 0.9, voice: 0.9 };
  lastVoice: string | null = null;
  lastSe: string | null = null;
  voicePlays = 0;
  sePlays = 0;

  state() {
    const active = [...this.channels].map(([key,c]) => ({key, url:c.url, scheduled:c.sources.length, loop:c.loop,
      level:c.gain.gain.value,role:key.startsWith("voice") ? this.performer(c.url) : undefined,
      mix:key.startsWith("voice") ? this.speakers.get(this.performer(c.url))?.gain.value : undefined}));
    return {ctx:this.ctx?.state ?? null, bgm:this.channels.get("bgm")?.url ?? null, active, cacheBytes:this.bytes};
  }

  bgmPosition(url:string,tail?:string):MusicPosition | undefined {
    return this.position("bgm",url,tail);
  }

  position(key:string,url:string,tail?:string):MusicPosition | undefined {
    const clip=this.channels.get(key);
    if (!clip || clip.url!==url || clip.tail!==tail || !this.ctx) return;
    if (!clip.clock) return this.pendingPosition(clip,this.ctx.currentTime);
    if (clip.resumedAt!==undefined && this.ctx.currentTime-clip.clock.started<clip.resumedAt)
      return {part:clip.offset.part,seconds:clip.offset.seconds+clip.resumedAt};
    if (clip.streamed!==undefined) return {part:clip.offset.part,seconds:clip.offset.seconds+
      Math.min(clip.streamed,Math.max(0,this.ctx.currentTime-clip.clock.started))};
    // A stalled connection can outlast the intro. Do not count a gap
    // as music the listener heard when saving the cursor.
    if (clip.awaitingTail) {
      const played=this.ctx.currentTime-clip.clock.started+clip.offset.seconds-clip.clock.lengths[0];
      if (played>=0) return {part:1,seconds:Math.min(played,clip.tailLead??0)};
    }
    return musicPosition(clip.offset,clip.clock.lengths,clip.loop,this.ctx.currentTime-clip.clock.started);
  }

  private pendingPosition(clip:Playing,now:number) {
    const anchor=clip.concert?.anchor;
    return {...clip.offset,seconds:clip.offset.seconds+(anchor===undefined?0:Math.max(0,now-anchor))};
  }

  get waitingForConcert() {
    if (!this.volumes.se || this.ctx?.state!=="running") return false;
    for (const clip of this.channels.values()) if (clip.concert && clip.concert.anchor===undefined) return true;
    return false;
  }
  get waitingForEnsemble() {
    for (const clip of this.channels.values()) if (clip.synchronizing && !clip.concert) return true;
    return this.waitingForConcert;
  }

  ensure(replacing?:string):AudioContext|null {
    if (this.ctx && this.ctx.state!=="closed") return this.ctx;
    const AC=contextType();
    if (!AC) return null;
    let ctx:AudioContext;
    try { ctx=new AC(); } catch { return null; }
    if (ctx.state==="closed") return null;
    // A closed graph cannot be resumed. Retain decoded PCM, but all gain
    // nodes and sources are bound to the old context. Never resurrect a
    // finished one-shot effect or a history queue after a device change.
    const restart:Array<()=>void>=[];
    if (this.ctx) {
      const {lastVoice,lastSe}=this;
      for (const [key,clip] of this.channels) {
        if (key===replacing || clip.complete || (!clip.loop && key!=="voice0" && key!=="bgm")) continue;
        const bus=key==="bgm" ? "bgm" : key.startsWith("voice") ? "voice" : "se";
        const offset=this.position(key,clip.url,clip.tail);
        restart.push(()=>{void this.start(bus,key,clip.url,clip.loop,clip.volume,0,{offset,tail:clip.tail});});
      }
      // A pointer-up unlock may run before the retry button's click.
      // A failed line with no node still owns that action across the
      // device change. A new line, on the other hand, replaces it.
      this.resetGraph(replacing!=="voice0" && !this.channels.has("voice0"));
      this.lastVoice=lastVoice;
      this.lastSe=lastSe;
      this.speakers.clear();
    }
    this.ctx=ctx;
    ctx.addEventListener?.("statechange",()=>{
      if (ctx!==this.ctx) return;
      // The platform can return audio focus without a visibility event.
      if (ctx.state!=="running") this.discardFades();
      else if (this.paused) this.suspend();
    });
    this.buses = {bgm:ctx.createGain(), voice:ctx.createGain(), se:ctx.createGain()};
    Object.values(this.buses).forEach(g => g.connect(ctx.destination));
    this.applyVolumes();
    if (this.paused || (typeof document!=="undefined" && document.hidden)) this.suspend();
    for (const start of restart) start();
    return ctx;
  }

  get supported() {
    return !!this.ctx || typeof window.AudioContext==="function" || "webkitAudioContext" in window;
  }

  configureVoices(roles:Record<string,string>|undefined, mix:VoiceMix) {
    if (roles!==this.roles) {
      this.performer=voiceIndex(roles);
      this.roles=roles;
    }
    this.mix=mix;
    if (this.ctx) for (const [id,node] of this.speakers)
      ramp(node.gain,mix[id]??1,20,this.ctx.currentTime);
  }

  private speakerBus(url:string) {
    const id=this.performer(url);
    let gain=this.speakers.get(id);
    if (!gain) {
      gain=this.ctx!.createGain();
      gain.gain.value=this.mix[id]??1;
      gain.connect(this.buses.voice);
      this.speakers.set(id,gain);
    }
    return gain;
  }

  applyVolumes() {
    if (!this.volumes.se) this.cancelEffectPreloads();
    if (!this.volumes.bgm) this.cancelSongPreload();
    if (!this.ctx) return;
    for (const bus of ["voice","se","bgm"] as const)
      ramp(this.buses[bus].gain,this.volumes[bus] * (bus === "bgm" && this.duck ? .3 : 1),0,this.ctx.currentTime);
  }

  private async decode(url:string,signal:AbortSignal,offer?:EffectOffer,music?:MusicOffer,
      voice?:VoiceProgress):Promise<AudioBuffer> {
    const decode=async(raw:ArrayBuffer)=>{
      // Prepared voices, replay and parallel channels share the PCM cache
      // with dialogue even when they have no progress indicator.
      if (!url.startsWith("assets/audio/voice/")) return decodeClip(this.ctx!,raw,signal);
      const duration=voiceDuration(raw);
      if (!duration) throw new VoiceIntegrityError("Invalid Ogg voice");
      try { return await decodeClip(this.ctx!,raw,signal,duration); }
      catch {
        signal.throwIfAborted();
        throw new DOMException("Cannot decode voice","EncodingError");
      }
    };
    const packed=this.packs?.decodePacked(url,signal,decode,voice);
    if (packed) return packed;
    const path=this.effects?.path(url) ?? url;
    const source=this.retryAudio.has(path) ? path+"?wa2-retry="+Date.now() : path;
    // Network errors and user cancellation do not imply bad cached bytes.
    const effect=this.effectHints.get(path);
    const spec=this.streams.get(url);
    if (spec && this.effects) {
      const abort=effect?.abort??new AbortController();
      effect?.detach();
      const cancel=()=>abort.abort();
      signal.addEventListener("abort",cancel,{once:true});
      try {
        signal.throwIfAborted();
        const stream=effect?.stream??new EffectStream(spec,abort.signal,false);
        this.activeEffects.add(stream);
        void stream.complete.then(()=>this.activeEffects.delete(stream));
        const protectMusic=!!this.volumes.bgm && typeof document!=="undefined" && !this.channels.has("bgm");
        return await assembleEffect(this.ctx!,this.effects,spec,stream,signal,offer?.emit,protectMusic,offer?.seek);
      } catch {
        signal.throwIfAborted();
        // Old and offline deployments may still have the complete WA2P
        // file. Resume at the first unscheduled sample. A transient
        // outage must not disable streaming on subsequent plays.
      } finally {
        signal.removeEventListener("abort",cancel);
        abort.abort();
      }
    }
    const ready=(!effect?.stream && effect) || this.restoring?.get(path);
    let data:ArrayBuffer|null=null;
    if (ready) {
      // Transfer cancellation to the playing channel before the first await.
      if (effect) effect.detach();
      else this.restoring!.delete(path);
      const cancel=()=>ready.abort.abort();
      signal.addEventListener("abort",cancel,{once:true});
      try { data=await ready.data; }
      finally { signal.removeEventListener("abort",cancel); }
      signal.throwIfAborted();
    }
    let hinted=!!effect && data!==null;
    if (this.songHint?.url===url) {
      if (!data && this.songHint.bytes) {
        data=this.songHint.bytes;
        hinted=true;
      }
      this.cancelSongPreload();
    }
    const start=music?.prefix??this.musicStarts?.[url],total=this.musicBytes?.[url];
    // A cache hit for the application tells us nothing about a cold
    // effect. Check its own progress before sharing with a long intro.
    if (!data && music?.lead===20 && music.prefix?.lead===20 && this.activeEffects.size && this.volumes.se &&
        typeof document!=="undefined") {
      const measure=!permitsConstrainedPreload();
      await Promise.all(Array.from(this.activeEffects,stream=>stream.beforeMusic(signal,measure)));
      signal.throwIfAborted();
    }
    if (!data && music && start && total && path===source && globalThis.crypto?.subtle)
      data=await fetchMusic(source,signal,total,start,music.offer,music.lead,music.extend);
    data??=await fetchBytes(source,signal,false,voice);
    signal.throwIfAborted();
    try {
      const raw=path!==url && this.effects ? await this.effects.decode(data,signal) : data;
      const buf=await decode(raw);
      this.retryAudio.delete(path);
      return buf;
    } catch(error) {
      if (!signal.aborted) this.retryAudio.add(path);
      // A corrupt speculative payload gets one normal repair attempt.
      if (hinted && !signal.aborted) return this.decode(url,signal,offer,music);
      throw error;
    }
  }

  private async buffer(url: string, signal: AbortSignal,offer?:EffectOffer,music?:MusicOffer,voice?:VoiceProgress) {
    // Save files and channels keep their original IDs. Only I/O and PCM
    // caching share the canonical copy across the two game archives.
    url=this.physical.get(url) ?? url;
    const cached = this.cache.get(url);
    if (cached) return cached;
    let buf:AudioBuffer;
    try { buf=await this.decode(url,signal,offer,music,voice); }
    catch (error) {
      // One repair for the same request, before any source is scheduled.
      // A replacement line owns its own signal and never inherits this retry.
      if (!voice || signal.aborted || globalThis.navigator?.onLine===false ||
          voiceFailure(error)==="timeout" || (error as {status?:number}|null)?.status===429) throw error;
      // A corrupt response may already have reached the last byte.
      // Don't leave a stale 100% indicator while the replacement starts.
      voice(0,1);
      if (!this.packs?.packed(url)) this.retryAudio.add(url);
      buf=await this.decode(url,signal,offer,music,voice);
    }
    signal.throwIfAborted();
    const size = (b:AudioBuffer) => b.length * b.numberOfChannels * 4;
    // Bound decoded PCM, not just the number of files. Long songs can exceed 60 MiB.
    const max = 48*1024*1024;
    if (size(buf) <= max && !this.cache.has(url)) {
      for (const [key,old] of this.cache) {
        if (this.bytes+size(buf)<=max) break;
        this.bytes -= size(old);
        this.cache.delete(key);
      }
      this.cache.set(url,buf);
      this.bytes += size(buf);
    }
    return buf;
  }

  private audioUnavailableShown=false;
  private voiceLoad?:ReturnType<typeof beginLoad>;
  private unwatchVoice?:()=>void;
  private clearVoiceLoad() {
    this.unwatchVoice?.();
    this.unwatchVoice=undefined;
    this.voiceLoad?.finish();
    this.voiceLoad=undefined;
  }
  private watchVoice(ctx:AudioContext,clip:Playing) {
    // start() can succeed while the context is suspended by autoplay
    // policy. Keep the single queued source. A gesture should resume it
    // rather than schedule a duplicate or fetch the same clip again.
    if (typeof document==="undefined" || !ctx.addEventListener) return;
    let timer:ReturnType<typeof setTimeout>;
    let recover:ReturnType<typeof setTimeout>|undefined;
    let wasRunning=false,recoveryTried=false;
    const notify=()=>{
      if (this.channels.get("voice0")!==clip || document.hidden || this.paused || ctx.state==="running") return;
      // History has its own failure state. A queued replay cannot finish
      // while the audio clock is stopped.
      if (clip.complete) {
        this.stop("voice0",0,"failed");
        return;
      }
      this.voiceLoad?.finish();
      const load=this.voiceLoad=beginLoad("voice",clip.url);
      load.fail("blocked",()=>{
        if (this.voiceLoad!==load || this.channels.get("voice0")!==clip) return;
        this.resume();
        timer=setTimeout(notify,800);
      });
    };
    const changed=()=>{
      clearTimeout(timer);
      // Keep listening after the first audible frame. The OS can take
      // audio focus away in the middle of an otherwise healthy line.
      if (ctx.state==="running" || document.hidden || this.paused) {
        clearTimeout(recover);
        wasRunning=ctx.state==="running" && !document.hidden && !this.paused;
        this.voiceLoad?.finish();
        this.voiceLoad=undefined;
      } else {
        // An audio route can change under a visible page. Give the device
        // a moment to settle, then try once on the same graph. Never wake
        // a hidden page, bypass initial autoplay or retry in a loop.
        if (wasRunning && !recoveryTried && !clip.complete && ctx.state!=="closed") {
          wasRunning=false;
          recover=setTimeout(()=>{
            if (this.channels.get("voice0")===clip && !this.paused && !document.hidden &&
                ctx.state!=="closed" && ctx.state!=="running") {
              recoveryTried=true;
              this.resume();
            }
          },150);
        }
        timer=setTimeout(notify,800);
      }
    };
    ctx.addEventListener("statechange",changed);
    document.addEventListener("visibilitychange",changed);
    window.addEventListener("pageshow",changed);
    this.unwatchVoice=()=>{
      clearTimeout(timer);
      clearTimeout(recover);
      ctx.removeEventListener("statechange",changed);
      document.removeEventListener("visibilitychange",changed);
      window.removeEventListener("pageshow",changed);
    };
    changed();
  }
  leaveVoiceLine() {
    this.clearVoiceLoad();
    // A line already audible may run into the next silent line. Don't
    // start its speech for the first time after the player has advanced.
    const clip=this.channels.get("voice0");
    if (clip && !clip.loop && !clip.complete && (!clip.sources.length || this.ctx?.state!=="running"))
      this.stop("voice0");
  }

  private discard(clip:Playing) {
    for (const src of clip.sources) {
      src.onended=null;
      src.disconnect();
      if (this.ctx?.state!=="closed") src.stop();
    }
    clip.sources=[];
    clip.gain.disconnect();
  }

  private discardFades() {
    for (const clip of this.fading) this.discard(clip);
    this.fading.clear();
  }

  stop(key: string, fadeMs = 0, result:ReplayResult="cancelled") {
    const clip = this.channels.get(key);
    if (key==="voice0" && (result!=="failed" || clip?.complete)) this.clearVoiceLoad();
    if (!clip || !this.ctx) return;
    this.channels.delete(key);
    clip.complete?.(result);
    clip.abort.abort();
    clip.awaitingTail=false;
    clip.streamed=undefined;
    if (!clip.sources.length || this.ctx.state!=="running") {
      // Suspended clocks never reach a scheduled fade deadline. Sever
      // the graph immediately so unlocking cannot play a stack of tails.
      this.discard(clip);
      return;
    }
    const now = this.ctx.currentTime;
    ramp(clip.gain.gain,0,fadeMs,now);
    this.fading.add(clip);
    for (const src of clip.sources) src.stop(now+fadeMs/1000);
  }

  stopAll() {
    this.resetGraph(false);
  }

  private resetGraph(keepRetry:boolean) {
    if (!keepRetry) this.clearVoiceLoad();
    this.cancelLookahead();
    this.cancelSongPreload();
    this.cancelEffectPreloads();
    for (const part of this.prepared.values()) part.abort.abort();
    this.prepared.clear();
    for (const key of this.channels.keys()) this.stop(key);
    this.discardFades();
    this.lastVoice = this.lastSe = null;
  }

  private source(key:string,clip:Playing,buffer:AudioBuffer,loop:boolean) {
    const src=this.ctx!.createBufferSource();
    src.buffer=buffer;
    src.loop=loop;
    src.connect(clip.gain);
    clip.sources.push(src);
    src.onended=()=>{
      src.disconnect();
      clip.sources=clip.sources.filter(s=>s!==src);
      if (clip.sources.length || clip.awaitingTail || clip.streamed!==undefined) return;
      clip.gain.disconnect();
      this.fading.delete(clip);
      if (this.channels.get(key)===clip) {
        if (key==="voice0") this.clearVoiceLoad();
        this.channels.delete(key);
        clip.complete?.("ended");
      }
    };
    return src;
  }

  private async start(bus:Bus,key:string,url:string,loop:boolean,vol:number,fadeMs:number,options:StartOptions={}) {
    const {tail,offset={part:0,seconds:0},complete,sync,prepared}=options;
    const dialogue=key==="voice0" && !loop && !complete && vol && this.volumes.voice &&
      this.mix[this.performer(url)]!==0;
    const ctx = this.ensure(key);
    if (!ctx) {
      // Even if the replacement device is unavailable, this command
      // supersedes the old channel. Don't resurrect it on the next unlock.
      this.stop(key);
      // Some embedded browsers have no Web Audio. Distinguish that from
      // a temporary refusal to create a context, and never fetch a clip
      // we cannot play. A permanent limitation needs only one notice.
      if (dialogue) {
        if (contextType()) {
          const load=this.voiceLoad=beginLoad("voice",url);
          load.fail("blocked",()=>{
            if (this.voiceLoad===load) void this.playVoice(url,0,false,vol,offset);
          });
        } else if (!this.audioUnavailableShown) {
          this.audioUnavailableShown=true;
          this.voiceLoad=beginLoad("voice",url);
          this.voiceLoad.fail("unsupported");
        }
      }
      complete?.("failed");
      void sync?.();
      return;
    }
    this.stop(key, bus==="voice" ? 12 : bus==="bgm" ? Math.min(400,fadeMs) : 0);
    const gain = ctx.createGain();
    gain.connect(bus==="voice" ? this.speakerBus(url) : this.buses[bus]);
    const clip:Playing = {url,volume:vol,gain,loop,abort:prepared?.abort??new AbortController(),sources:[],tail,offset,complete};
    this.channels.set(key,clip);
    const load=dialogue ? beginLoad("voice",url) : undefined;
    if (load) this.voiceLoad=load;
    const failVoice=(error:unknown)=>{
      if (!load || this.voiceLoad!==load) return;
      load.fail(voiceFailure(error),()=>{
        if (this.voiceLoad===load && !this.channels.has(key))
          void this.playVoice(url,0,false,vol,offset);
      });
    };
    if (sync) {
      clip.synchronizing=true;
      clip.concert=options.concert;
      clip.abort.signal.addEventListener("abort",()=>{ void sync(); },{once:true});
    }
    // An unanswered request must not block an LSCR sound wait indefinitely.
    const requestedAt=performance.now();
    if (bus==="bgm") {
      this.introAt=requestedAt;
      clip.restored=!!options.offset;
    }
    const expire = () => {
      if (this.channels.get(key)!==clip) return;
      failVoice(new DOMException("Voice timed out","TimeoutError"));
      if (clip.awaitingTail && clip.sources.length) clip.abort.abort();
      else this.stop(key,0,"failed");
    };
    let deadline=setTimeout(expire,30000);
    let watchdogAt=requestedAt;
    // A slow link can spend most of the startup deadline buffering. Give
    // the remaining transfer a bounded window when playback actually
    // begins. Later blocks must never perpetually extend a stalled request.
    const started=(timeout=30000)=>{
      clearTimeout(deadline);
      watchdogAt=performance.now();
      deadline=setTimeout(expire,timeout);
    };
    try {
      const beginLevel=(when:number)=>{
        gain.gain.value=clip.pendingLevel ? vol : 0;
        ramp(gain.gain,clip.pendingLevel?.vol??vol,clip.pendingLevel?.ms??fadeMs,when);
      };
      const nextTime=()=>{
        const elapsed=clip.streamed??0;
        const due=Math.round(((clip.clock?.started??0)+elapsed)*ctx.sampleRate)/ctx.sampleRate;
        if (due>=ctx.currentTime+.004) return due;
        // Align to an output sample. Rebase only if playback actually
        // ran out of data, keeping gaps out of the saved clip position.
        const when=Math.ceil((ctx.currentTime+.025)*ctx.sampleRate)/ctx.sampleRate;
        if (clip.clock) {
          clip.clock.started=when-elapsed;
          clip.resumedAt=elapsed;
        }
        return when;
      };
      // A solo loop can start at its saved PCM frame. No position changes
      // until the first segment actually wins the race with full decoding.
      const offer:EffectOffer|undefined=bus==="se" && !sync && !prepared ? {
        seek:offset.seconds,
        emit:(part,duration)=>{
          clip.abort.signal.throwIfAborted();
          const when=nextTime();
          if (!clip.clock) {
            started();
            clip.offset={part:0,seconds:Math.round(offset.seconds*part.sampleRate)/part.sampleRate};
            clip.clock={started:when,lengths:[duration]};
            beginLevel(when);
          }
          const source=this.source(key,clip,part,false);
          source.start(when,0,.5);
          if (part.duration>.5) source.stop(when+.5);
          clip.streamed=(clip.streamed??0)+.5;
        },
      } : undefined;
      // The verified prefix ends at an absolute sample in the active
      // part. Only the remaining duration can cover the rest of the fetch.
      const active=offset.part ? tail : url;
      const start=bus==="bgm" && loop && active && !sync && !prepared &&
        this.musicStarts?.[this.physical.get(active)??active];
      let accepting=true;
      const seek=Math.round(offset.seconds*ctx.sampleRate)/ctx.sampleRate;
      const prefix=start ? resumePrefix(start,seek,offset.part===1) : undefined;
      const lead=prefix?.lead??12;
      const available=lead-seek;
      const offerIntro=async(raw:ArrayBuffer,until=lead)=>{
        const pending=()=>accepting && this.channels.get(key)===clip && !clip.abort.signal.aborted &&
          until>seek+(clip.streamed??0);
        if (!pending()) return;
        const part=await ctx.decodeAudioData(raw);
        if (!pending() || part.duration<until+1 || part.numberOfChannels!==2) return;
        const when=nextTime();
        const src=this.source(key,clip,part,false);
        if (clip.streamed!==undefined && clip.clock) {
          // A slower first decode can finish after this one. Only extend
          // the existing timeline, without restarting its gain or timeout.
          const cursor=seek+clip.streamed;
          src.start(when,cursor,until-cursor);
          clip.streamed=until-seek;
          clip.clock.lengths[offset.part]=until;
          // A 32s prefix must not be silenced at second 30. This deadline
          // stays relative to the first audible source, never the extension.
          clearTimeout(deadline);
          deadline=setTimeout(expire,watchdogAt+35000-performance.now());
          return;
        }
        if (seek) {
          // Chromium may round a fractional duration one sample beyond
          // the join. Both sources must use the same absolute output frame.
          src.start(when,seek);
          src.stop(Math.round((when+available)*ctx.sampleRate)/ctx.sampleRate);
        } else src.start(when,0,until);
        clip.offset={part:offset.part,seconds:seek};
        clip.streamed=until-seek;
        started(until===32 && !seek ? 35000 : 30000);
        clip.clock={started:when,lengths:offset.part ? [0,until] : [until]};
        beginLevel(when);
      };
      const music=prefix && available>=2 ? {offer:offerIntro,lead:available,prefix} : undefined;
      const readCurrent=(path:string)=>this.buffer(path,clip.abort.signal,offer,music,load?.progress)
        .finally(()=>{accepting=false;});
      // A save inside B can resume immediately without downloading the intro.
      const first=prepared ? await prepared.data : offset.part===0 ? await readCurrent(url) : null;
      if (first && bus==="se" && clip.streamed!==undefined && clip.clock) {
        if (this.channels.get(key)!==clip) return;
        // Hand the final samples to the complete buffer. Looping then
        // returns to sample zero without repeating the initial prefix.
        const when=nextTime();
        this.source(key,clip,first,loop).start(when,clip.offset.seconds+clip.streamed);
        clip.streamed=undefined;
        return;
      }
      const buffers=[first];
      if (tail) {
        // Give the intro the entire link first. Only hold a short remaining
        // fragment for a joint start (e.g. restoring right at the join).
        clip.awaitingTail=!!first && first.duration-offset.seconds>=2;
        buffers.push(offset.part===1 ? await readCurrent(tail) :
          clip.awaitingTail ? null : await this.buffer(tail,clip.abort.signal));
      }
      if (prepared && !buffers[0]) throw new Error("Prepared sound unavailable");
      const introLead=clip.streamed;
      let when=sync ? await sync() : introLead ? nextTime() : ctx.currentTime;
      clip.synchronizing=false;
      if (this.channels.get(key)!==clip) return;
      if (clip.concert && when<ctx.currentTime) {
        // The performance clock was released while this channel was still
        // downloading. Start on the current beat, including any saved seek.
        when=ctx.currentTime;
        clip.offset=this.pendingPosition(clip,when);
      }
      // The spoken line's clock is used for preloading only. captureSound
      // still omits the main voice offset so a load replays the whole line.
      if (bus==="bgm" || key.startsWith("se") || bus==="voice") {
        const lengths=buffers.map(buf=>buf?.duration ?? 0);
        clip.offset=musicPosition(clip.offset,lengths,loop,0);
        clip.clock={started:when-(introLead??0),lengths};
        if (!loop && clip.offset.seconds>=lengths[clip.offset.part]) {
          this.stop(key);
          return;
        }
      }
      // A scripted volume command can arrive during download/decode.
      // Keep that ramp instead of resetting the gain when the clip is ready.
      if (!introLead) beginLevel(when);
      // Schedule both parts on the audio clock. Only the B section loops.
      const schedule=(buffer:AudioBuffer|null,i:number)=>{
        if (!buffer || i<clip.offset.part) return;
        const seconds=i===offset.part && introLead ? seek+introLead : i===clip.offset.part ? clip.offset.seconds : 0;
        const src=this.source(key,clip,buffer,loop && i===buffers.length-1);
        try { src.start(when,seconds); }
        catch (error) {
          // A refused node was never started. stop() on that node throws
          // InvalidStateError and would mask the actual playback failure.
          clip.sources=clip.sources.filter(source=>source!==src);
          src.disconnect();
          throw error;
        }
        when+=buffer.duration-seconds;
      };
      buffers.forEach(schedule);
      if ((load && this.voiceLoad===load) || (key==="voice0" && complete)) {
        this.clearVoiceLoad();
        this.watchVoice(ctx,clip);
      }
      clip.streamed=undefined;
      if (tail && clip.awaitingTail && clip.clock) {
        const physical=this.physical.get(tail)??tail;
        const cut=introLead && loop && globalThis.crypto?.subtle && !this.retryAudio.has(physical)
          ? this.musicStarts?.[physical] : undefined;
        const bridge=cut?.bytes;
        const total=this.musicBytes?.[physical];
        const extension=cut && cut.lead===undefined && total ? nextBridge(cut,total) : undefined;
        if (!this.cache.has(physical)) {
          // The intro may only have had half the link. Once it is
          // playing, let the current scenery and ambience share the
          // connection before requesting the much larger looping part.
          let shared=0;
          for (const effect of this.activeEffects) shared+=effect.bytesSince(requestedAt);
          const now=performance.now();
          const slack=loopSlack((when-ctx.currentTime)*1000,now-requestedAt,
            this.musicBytes?.[this.physical.get(url)??url],total,shared,bridge,now-watchdogAt,extension?.bytes);
          if (slack>0) {
            // A fast intro can end before the next frame claims its
            // deferred plate. The live stream is already known here.
            if (this.activeEffects.size && shared && extension) {
              // The crowd can finish just ahead of the full-size plate.
              // Wait concurrently, never add an image budget to the sound's.
              await Promise.all([waitForEffects(this.activeEffects,clip.abort.signal,slack),
                waitForStageArt(clip.abort.signal,slack)]);
            } else if (this.activeEffects.size) await waitForEffects(this.activeEffects,clip.abort.signal,slack);
            else await waitForStageArt(clip.abort.signal,slack);
            clip.abort.signal.throwIfAborted();
          }
        }
        // The intro is already playing. Give the separate loop transfer
        // its own bounded timeout, excluding intro load and artwork waits.
        started();
        // Short intros can end while voice and sprites are still arriving.
        // Only decode the verified opening pages if the complete loop is
        // still missing three seconds before its cue. This temporary source
        // never enters the PCM cache or plays the end of a partial page.
        const pending=()=>this.channels.get(key)===clip && clip.awaitingTail && !clip.abort.signal.aborted;
        let timer:ReturnType<typeof setTimeout>|undefined;
        let longer:ArrayBuffer|undefined;
        const scheduleCut=(raw:ArrayBuffer,from:number,until:number)=>{
          timer=setTimeout(async()=>{
            if (!pending()) return;
            try {
              const part=await ctx.decodeAudioData(raw);
              if (!pending() || part.duration<until+1 || part.numberOfChannels!==2) return;
              const at=Math.max(when,ctx.currentTime);
              this.source(key,clip,part,false).start(at,from,until-from);
              clip.clock!.started+=at-when;
              clip.tailLead=until;
              when=at+until-from;
              // A long loop may take over 30 s on a shared link. Only the
              // first successful cut can renew that download's deadline.
              if (!from && extension) started(36000); // 3 s ahead + 32 s checked audio + 1 s
              if (!from && longer) scheduleCut(longer,until,32);
            } catch { /* A decoder can require the final Ogg page. */ }
          },Math.max(0,(when-ctx.currentTime-3)*1000));
        };
        const offerMusic:OfferMusic=(raw,until)=>{
          if (!pending()) return;
          // Hashes may resolve out of order. Only decode the extension if
          // the complete song is still missing near the end of the first cut.
          if (until===32 && extension) {
            longer=raw;
            if (clip.tailLead===12) scheduleCut(raw,12,32);
          } else if (until===undefined) scheduleCut(raw,0,12);
        };
        const second=await this.buffer(tail,clip.abort.signal,undefined,
          loop && (bridge || when-ctx.currentTime<16) ? {offer:offerMusic,extend:!!extension} : undefined).finally(()=>clearTimeout(timer));
        if (this.channels.get(key)!==clip) return;
        clip.awaitingTail=false;
        clip.clock.lengths[1]=second.duration;
        if (ctx.currentTime>when) {
          // Preserve every sample even if the tail missed its deadline.
          when=ctx.currentTime;
          clip.offset={part:1,seconds:clip.tailLead??0};
          clip.clock.started=when;
        }
        if (clip.tailLead) this.source(key,clip,second,loop).start(when,clip.tailLead);
        else schedule(second,1);
      }
    } catch (err) {
      if (this.channels.get(key)!==clip) return;
      failVoice(err);
      // An unavailable loop must not cut off an already audible intro.
      if (clip.awaitingTail && clip.sources.length) clip.awaitingTail=false;
      else this.stop(key,0,"failed");
      console.warn("Audio load failed",url,err);
    } finally { clearTimeout(deadline); void sync?.(); }
  }

  // SEP mode 1 prepares a track, sometimes several seconds before mode 2.
  prepareSe(url:string,ch:number) {
    if (!this.ensure()) return;
    this.prepared.get(ch)?.abort.abort();
    const abort=new AbortController();
    const timeout=setTimeout(()=>abort.abort(),30000);
    const data=this.buffer(url,abort.signal).catch(()=>null).finally(()=>clearTimeout(timeout));
    this.prepared.set(ch,{url,abort,data});
  }

  playTogether(parts:SoundPart[]) {
    const ctx=this.ensure();
    if (!ctx || !parts.length) return;
    // Decodes may finish out of order. Each track arrives once, including a
    // failed or cancelled track, so the rest can still start in phase.
    let remaining=parts.length;
    let release!:(time:number)=>void;
    const ready=new Promise<number>(resolve=>{release=resolve;});
    const concert:Concert|undefined=parts.some(p=>p.concert)?{}:undefined;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    const start=()=>{
      clearTimeout(timeout);
      if (concert?.anchor!==undefined) return;
      const when=ctx.currentTime+.02;
      if (concert) concert.anchor=when;
      release(when);
    };
    // Never hold automatic dialogue for the 30 s transfer watchdog. A
    // suspended or muted context must not delay the script at all.
    if (concert) {
      if (ctx.state==="running" && this.volumes.se) timeout=setTimeout(start,2000);
      else start();
    }
    return Promise.all(parts.map(({url,ch,loop,vol,fadeMs,offset})=>{
      let arrived=false;
      const sync=()=>{
        if (!arrived && --remaining===0) start();
        arrived=true;
        return ready;
      };
      this.lastSe=url;
      this.sePlays++;
      const part=this.prepared.get(ch);
      this.prepared.delete(ch);
      if (part && part.url!==url) part.abort.abort();
      // A single looping ambience has no ensemble to wait for. Keep
      // short remainders and out-of-bounds legacy seeks on the full clip.
      const spec=this.streams.get(this.physical.get(url)??url);
      const solo=parts.length===1 && loop && !part && offset?.part===0 && spec &&
        offset.seconds>=0 && offset.seconds+.5<spec.frames/spec.rate;
      return this.start("se","se"+ch,url,loop,vol,fadeMs,{sync:solo ? undefined : sync,offset,concert,
        prepared:part?.url===url ? part : undefined});
    }));
  }

  playBgm(url:string,fadeMs=0,tail?:string,loop=true,vol=1,position?:MusicPosition) {
    const current=this.channels.get("bgm");
    if (!position && this.ctx?.state!=="closed" && current?.url===url && current.tail===tail && current.loop===loop) {
      this.level("bgm",vol,fadeMs);
      return;
    }
    return this.start("bgm","bgm",url,loop,vol,fadeMs,{tail,offset:position});
  }
  stopBgmNow(){ this.stop("bgm"); }
  playSe(url:string,ch?:number,loop=false,vol=1,fadeMs=0) {
    this.lastSe=url;
    this.sePlays++;
    return this.start("se",ch===undefined ? "fx"+(this.effectId++%8) : "se"+ch,url,loop,vol,fadeMs);
  }
  playVoice(url:string,ch=0,loop=false,vol=1,offset?:MusicPosition) {
    if (!ch) this.lastVoice=url;
    this.voicePlays++;
    return this.start("voice","voice"+ch,url,loop,vol,0,{offset});
  }
  replayVoice(url:string):Promise<ReplayResult> {
    this.lastVoice=url;
    this.voicePlays++;
    return new Promise(resolve=>{
      void this.start("voice","voice0",url,false,1,0,{complete:resolve})
        .catch(()=>resolve("failed"));
    });
  }
  stopReplay() {
    if (this.channels.get("voice0")?.complete) this.stop("voice0",12);
  }
  voiceBusy(channel=0) {
    const clip=this.channels.get("voice"+channel);
    return this.ctx?.state==="running" && !!clip && !clip.loop;
  }
  // Auto and timed dialogue already observe text and page timing. A
  // network request alone shouldn't hold a completed line for 30 s.
  // Explicit script waits and preload observers still use voiceBusy().
  voicePlaying() {
    const clip=this.channels.get("voice0");
    return !!clip && this.voiceBusy() && clip.sources.length>0 && !!this.volumes.voice &&
      !!clip.gain.gain.value && this.speakers.get(this.performer(clip.url))?.gain.value!==0;
  }
  voicesReady(urls:string[]) {
    return urls.every(url=>this.cache.has(url) || this.packs?.cached(url));
  }
  // Only an already scheduled, audible line has a predictable quiet
  // network window. A replay, a pending decode or a muted actor does not.
  voiceWindow(url:string) {
    const clip=this.channels.get("voice0");
    if (!this.ctx || this.ctx.state!=="running" || !this.volumes.voice || !clip?.clock ||
        !clip.sources.length || clip.url!==url || clip.complete || clip.loop ||
        !clip.gain.gain.value || this.speakers.get(this.performer(url))?.gain.value===0) return;
    const elapsed=this.ctx.currentTime-clip.clock.started;
    return {elapsed,remaining:clip.clock.lengths[0]-clip.offset.seconds-elapsed};
  }
  effectBusy(channel:number) {
    const clip=this.channels.get("se"+channel);
    return this.ctx?.state==="running" && !!clip && !clip.loop;
  }
  effectLoading(channel:number) {
    const clip=this.channels.get("se"+channel);
    return !!clip && (!clip.sources.length || clip.streamed!==undefined);
  }
  get effectStarting() {
    for (const [key,clip] of this.channels)
      if (key.startsWith("se") && !clip.sources.length) return true;
    return false;
  }
  private paused=false;
  suspend() {
    this.paused=true;
    const ctx=this.ctx;
    if (ctx?.state==="running") void ctx.suspend().then(()=>{
      if (this.ctx===ctx && !this.paused && ctx.state==="suspended") this.resume();
    }).catch(()=>{});
  }
  resume() {
    if (typeof document!=="undefined" && document.hidden) return;
    this.paused=false;
    const ctx=this.ctx?.state==="closed" ? this.ensure() : this.ctx;
    if (ctx && (ctx.state==="suspended" || String(ctx.state)==="interrupted"))
      void ctx.resume().then(()=>{
        if (this.ctx===ctx && this.paused && ctx.state==="running") this.suspend();
      }).catch(()=>{});
  }
  setBgmDuck(on:boolean) {
    this.duck=on;
    if (this.ctx) ramp(this.buses.bgm.gain,this.volumes.bgm*(on ? .3 : 1),300,this.ctx.currentTime);
  }
  level(key:string,value:number,ms:number) {
    const clip=this.channels.get(key);
    if (!clip || !this.ctx) return;
    clip.volume=value;
    if (!clip.sources.length && !clip.clock) clip.pendingLevel={vol:value,ms};
    else ramp(clip.gain.gain,value,ms,this.ctx.currentTime);
  }
}

export const audio = new AudioManager();
