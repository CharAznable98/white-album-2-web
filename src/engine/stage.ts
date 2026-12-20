import { bgUrl, getImage, spriteUrl, type Manifest } from "./manifest.ts";
import { chapterPreview, imageFailure, interimPlate, retryImage } from "./imageCache.ts";
import { beginLoad } from "./loadStatus.ts";
import type { Runner } from "./runner.ts";
import type { Chroma } from "./types.ts";
import { shakeOffset } from "./shake.ts";
import { WeatherField } from "./weatherField.ts";
import { weatherSheets } from "./weather.ts";
import { rememberArtwork } from "./gallery.ts";
import { drawOverlays, prepareOverlays, VISUAL_EPSILON_MS } from "./overlays.ts";
import { paintExposure } from "./exposure.ts";
import { cameraRect, cameraSnapshot, sampleCamera, type Camera } from "./camera.ts";
import { maskName, Wipe } from "./transitions.ts";
import { alphaAt, makeBuiltinWipe, type StageWipe } from "./builtinWipe.ts";

const WIDTH = 1280, HEIGHT = 720;
const FRAME = 1000 / 60;

// Retain sub-frame interpolation on fast displays, but treat the end of
// a script tick identically when compositing, interrupting or retiring it.
function transitionProgress(elapsed:number,duration:number) {
  if (!duration || elapsed+VISUAL_EPSILON_MS>=duration) return 1;
  const boundary=Math.round(elapsed/FRAME)*FRAME;
  return (Math.abs(elapsed-boundary)<VISUAL_EPSILON_MS ? boundary : elapsed)/duration;
}

// Position IDs in the script describe a 1/2/3/4-person arrangement. Slot
// identity stays fixed as one character enters or leaves a group.
// Both supplied executables use (1280 - width)/2 + offset[slot] in
// 0x402280..0x4022c7. Signed offsets come from the table at 0x4be0bc.
const centers = [-288, 0, 288, -384, 384, -480, 480, -480, -160, 160, 480].map(x=>640+x);

export function characterCenter(slot: number | undefined, index: number, count: number) {
  if (slot !== undefined && centers[slot] !== undefined) return centers[slot];
  // Older saves only recorded the order.
  return WIDTH * (index+1) / (count+1);
}

// Both clients apply the channel curve first, then the composite curve
// (0x439160, 0x4392f0). The fifth AMP table never modifies texture alpha.
function mapLevel(lut:number[], channel:number, input:number) {
  if (lut.length===256) return lut[input];
  if (lut.length===768) return lut[channel*256+input];
  if (lut.length===1280) return lut[lut[(channel+1)*256+input]];
  return input;
}

/** The 32-bit loader runs chroma, the per-plate lighting table for actors,
 * then the explicit scene curve (0x441646, 0x4416b5 and 0x441724).
 * Precompose the mappings rather than doing two full passes per texture. */
export function grade(data: Uint8ClampedArray, lut: number[] | undefined, chroma: Chroma, lighting?:number[]) {
  const monochrome=chroma===0;
  const table=new Uint8Array(768);
  for(let c=0;c<3;c++) for(let n=0;n<256;n++) {
    // The 255 mode uses floor(255*n/256), before both AMP lookups.
    const channel=chroma===255 ? (255*n)>>8 : n;
    const lit=lighting ? mapLevel(lighting,c,channel) : channel;
    table[c*256+n]=lut ? mapLevel(lut,c,lit) : lit;
  }
  for (let i=0; i<data.length; i+=4) {
    if (!data[i+3]) continue;
    // 0x4388a0 uses a truncated 77/151/28 luminance for SetChromaMode(0).
    const l = monochrome ? (77*data[i] + 151*data[i+1] + 28*data[i+2]) >> 8 : 0;
    data[i]=table[monochrome ? l : data[i]];
    data[i+1]=table[256+(monochrome ? l : data[i+1])];
    data[i+2]=table[512+(monochrome ? l : data[i+2])];
  }
}

// 0x415ce4..0x415d88 loads the Bxxxxxx.amp override when present.
// 0x4be328 otherwise maps opcode 170 to a sprite-only LUT.
const lightNames=["","evening","night","indoor"];
function actorLight(m:Manifest, background:string|undefined, tod:number|null) {
  const key=background?.match(/\/(b\d{6})\.png$/i)?.[1].toLowerCase();
  return key && m.curves?.[key] ? key : lightNames[tod??0]??"";
}

type Graded={filter?:number[]; lighting?:number[]; chroma:Chroma; canvas:HTMLCanvasElement};

function layer(restored:()=>void) {
  const canvas = document.createElement("canvas");
  canvas.addEventListener?.("contextrestored",restored);
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  return ctx;
}

// Actor updates share the last image cue, so a skip must identify the
// complete visual target as it stood at the moment the user tapped.
function plateKey(r:Runner) {
  // After a clear, grading commands can prepare the next scene before
  // its image arrives (1001 PC19). They cannot change the empty target
  // or revive its skipped mask. A new image still has its own cue.
  if (!r.bg && !r.bgStems?.length && !Object.keys(r.sprites).some(k=>k!=="__grp")) return "empty";
  return JSON.stringify([r.bg,r.bgStems,r.filter,r.chroma,r.tod,r.sprites,r.positions,r.spriteStyle]);
}

export { shakeOffset } from "./shake.ts";

export class Stage {
  private readonly prioritizeAudio?:(runner:Runner,background:string)=>boolean;
  constructor(prioritizeAudio?:(runner:Runner,background:string)=>boolean) { this.prioritizeAudio=prioritizeAudio; }
  // Detached canvases can be discarded independently of the viewport.
  // Keep the drawing inputs instead of reading back full frames.
  private recover=false;
  private buffersDirty=false;
  private restoreBuffers=()=>{
    this.buffersDirty=true;
    this.restoreSurface();
  };
  restoreSurface() {
    this.still=undefined;
    this.recover=true;
  }
  private front = layer(this.restoreBuffers);
  private back = layer(this.restoreBuffers);
  private frontPaint?:()=>void;
  private backPaint?:()=>void;
  private held?:{runner:Runner; canvas:HTMLCanvasElement; light:ReturnType<Runner["light"]>};
  private graded=new Map<HTMLImageElement,Graded>();
  private backgroundTone?:{runner:Runner; stems:Runner["bgStems"]; url?:string; name:string; chroma:Chroma};
  private key = "";
  private missing = "";
  private pendingArtwork?: string;
  private camera?: Camera;
  private moving = false;
  snapshot(r:Runner) {
    return cameraSnapshot(r.camera,r.cameraMs);
  }
  weatherSnapshot(r:Runner) {
    if (r.weather && !r.weather.enabled && r.weather.flight) {
      const {flight,...inactive}=r.weather;
      return inactive;
    }
    if (this.field && this.field.state===r.weather) return this.field.snapshot();
    return r.weather ? {...r.weather} : null;
  }
  private started = 0;
  private duration = 0;
  private transition?: Runner["transition"];
  private skipped?: {cue:Runner["transition"];key:string};
  private wipe?: StageWipe;
  private shake?: Runner["shake"];
  private shaking?: {start:number; seed:number};
  messageOffset:[number,number]=[0,0];
  private lastTime = 0;
  private field?:WeatherField;
  private split=false;
  private repaintWeather?: (dt:number, copyBack?:boolean)=>void;
  private sharedRear?: (dt:number, copyBack:boolean)=>void;
  private outgoing?: (dt:number)=>void;
  private outgoingRain?:WeatherField;
  private decoding?:Runner;
  // A usable frame can still have outstanding actors or overlays.
  frameReady=false;
  private presented?:{runner:Runner;background?:string;actors:Map<string,HTMLImageElement>};
  private still?:{ctx:CanvasRenderingContext2D;plate:Stage["presented"];light:string};
  // The visual cue starts with the script, even if its pixels arrive late.
  private pendingCut?:{runner:Runner;key:string;cue:Runner["transition"];camera:Runner["camera"];at:number};
  private readonly waiting=new Set<string>();
  private progress?:{runner:Runner; path:string; paths:Set<string>; load:ReturnType<typeof beginLoad>; failed:boolean; done:number};
  dispose() {
    this.progress?.load.finish();
    this.progress=undefined;
  }
  // Only count required layers which were actually pending at this cut.
  // A decoded preview is already playable. Its eventual lossless upgrade
  // and all speculative transfers stay silent.
  private trackImages(runner:Runner) {
    const waiting=this.waiting;
    if (!waiting.size) {
      if (this.progress) this.dispose();
      return;
    }
    const paths=[...waiting],failed=paths.find(path=>imageFailure(path));
    let current=this.progress;
    if (!current || current.runner!==runner || (failed && current.path!==failed) ||
        (!failed && current.failed) || paths.some(path=>!current!.paths.has(path))) {
      this.dispose();
      const path=failed??paths[0],load=beginLoad("image",path);
      this.progress=current={runner,path,paths:new Set(paths),load,failed:false,done:-1};
    }
    if (failed && !current.failed) {
      current.failed=true;
      current.load.fail(imageFailure(failed)!,()=>{
        if (this.progress!==current) return;
        for (const path of this.waiting) retryImage(path);
        this.dispose();
      });
    }
    const done=current.paths.size-waiting.size;
    if (!failed && current.done!==done && current.paths.size>1) {
      current.done=done;
      current.load.progress(done,current.paths.size);
    }
  }
  private redrawLayers=false;
  hasLayers=false;
  loadingLayers=false;
  fading = false;
  get loadingPlate() { return !!this.decoding; }
  finishTransition(r=this.decoding) {
    // A wait can be dismissed before the first animation frame or while
    // its textures are in flight. Do not start that cue again on decode.
    this.skipped=r ? {cue:r.transition,key:plateKey(r)} : undefined;
    this.duration=0;
    this.fading=false;
    this.sharedRear=undefined;
    this.outgoing=undefined;
    this.outgoingRain=undefined;
    this.wipe=undefined;
  }

  // Text, choice highlighting and music are independent of the canvas.
  // Keep polling until every layer is ready, including delayed image retries.
  get needsRedraw() {
    return !!(this.recover || this.waiting.size || this.redrawLayers || this.decoding || this.missing || this.pendingArtwork || this.moving ||
      this.fading || this.shaking || this.field?.animated);
  }

  private composite(ctx: CanvasRenderingContext2D, alpha: number) {
    this.fading = alpha < 1;
    if (this.fading) ctx.drawImage(this.back.canvas, 0, 0);
    if (this.fading && this.wipe) {
      this.wipe.paint(ctx,this.front.canvas,alpha,this.back.canvas);
      return;
    }
    if (!this.fading) this.wipe=undefined;
    ctx.globalAlpha = alphaAt(alpha)/255;
    ctx.drawImage(this.front.canvas, 0, 0);
    ctx.globalAlpha = 1;
  }

  // Freeze an interrupted blend into its own outgoing plate. On a lost
  // backing store, rebuild those inputs first, then repeat the same mix
  // before painting the incoming scene. Released at the end of the fade.
  private freezeBlend(alpha:number) {
    const {back,front,backPaint,frontPaint,wipe}=this;
    const mix=()=>{
      if (wipe) return wipe.paint(back,front.canvas,alpha);
      back.globalAlpha=alphaAt(alpha)/255;
      back.drawImage(front.canvas,0,0);
      back.globalAlpha=1;
    };
    mix();
    this.backPaint=()=>{
      if (backPaint) backPaint();
      else {
        back.fillStyle="black";
        back.fillRect(0,0,WIDTH,HEIGHT);
      }
      frontPaint?.();
      mix();
    };
  }

  private refresh(r: Runner, m: Manifest, scope: string, background: string | undefined, now: number, animated: boolean, dt:number) {
    const keys = Object.keys(r.sprites).filter(k=>k !== "__grp");
    const filter = r.filter?.toLowerCase() ?? "";
    const light=keys.length ? actorLight(m,background,r.tod) : "";
    // Opcode 172 changes a filename (0x4018c0), not the already uploaded
    // background. 1005 PC984 loads a new actor 15 ticks before the next
    // plate. 2316 PC667 holds the previous plate for another 10 ticks.
    const old=this.backgroundTone;
    if (!old || old.runner!==r || old.stems!==r.bgStems || old.url!==background)
      this.backgroundTone={runner:r,stems:r.bgStems,url:background,name:filter,chroma:r.chroma};
    const {name:plateFilter,chroma:plateChroma}=this.backgroundTone!;
    const key = JSON.stringify([scope,background,plateFilter,plateChroma,keys.length ? [filter,r.chroma] : "",light,r.sprites,r.positions,r.spriteStyle]);
    const newCamera = this.camera !== r.camera;
    const changed = key !== this.key || newCamera;
    const skipped=this.skipped && this.skipped.cue===r.transition && this.skipped.key===plateKey(r);
    if (!skipped || !changed) this.skipped=undefined;
    // An image command and a later expression change can be consumed by
    // the same Runner step. The image command owns that transition.
    const cue=changed && this.transition!==r.transition ? r.transition : undefined;
    if (!changed) this.transition=r.transition;
    const pending=this.pendingCut;
    const sameCut=pending && pending.runner===r && pending.key===key && pending.cue===r.transition;
    const at=sameCut ? pending.at : now;
    const duration=animated && !skipped ? Math.max(0,cue ? cue.frames*FRAME : r.bgFadeMs) : 0;
    this.pendingCut=undefined;
    this.decoding=undefined;
    const next=r.weather?.enabled ? r.weather : null;
    const field=next
      ? this.field?.matches(next,animated,scope) ? this.field : new WeatherField(next,animated,m,scope)
      : undefined;
    const reset=field!==this.field;
    let split=!!(field?.behindActors && keys.length);
    const reuse=!changed && !this.moving && !split && !this.split && !reset && (!field || field.animated===animated);
    if (reuse && !this.missing) return;

    // Only an existing chapter preview can yield bandwidth to the intro.
    // A missing or stalled preview must never hold back the full plate.
    const compact=background && animated && m.savePreviews && this.prioritizeAudio?.(r,background) &&
      m.losslessPlates?.includes(background) ? chapterPreview(background) : undefined;
    const original = background && compact===undefined ? getImage(background) : undefined;
    // Keep the real scene's transitions, lighting and camera. Repaint in
    // place on decode, without starting the scene or its fade a second time.
    const preview = compact!==undefined ? compact :
      !original && background && m.savePreviews && m.losslessPlates?.includes(background) ? interimPlate(background) : undefined;
    const bg = preview===null ? null : preview || original;
    const active=transitionProgress(now-at,duration)<1;
    const mask=active && cue?.frames ? maskName(cue.code) : null;
    const maskURL=mask && bgUrl(m,scope,mask);
    const pattern=maskURL ? getImage(maskURL) : undefined;
    const figures = keys.map((name,i) => {
      const url = spriteUrl(m,scope,r.sprites[name].replace(/\.tga$/i,""));
      const center = characterCenter(r.positions[name],i,keys.length);
      const style=r.spriteStyle[name];
      const alpha=(style?.alpha??256)/256;
      return { name, url, image: url ? getImage(url) : undefined, center, alpha,
        priority:style?.priority??0,slot:style?.slot??i };
    });
    // 0x40e15e assigns z=2+priority. 0x4422e3 inserts equal z before
    // previous handles, so higher actor IDs draw first. Sort after layout
    // to avoid changing the fallback positions of older saves.
    figures.sort((a,b)=>a.priority-b.priority || b.slot-a.slot);
    // A missing backdrop is not a scripted clear. An actor, on the other
    // hand, must not hide a decoded background or the rest of the cast.
    if (background && !bg) this.waiting.add(background);
    if (maskURL && pattern===null) this.waiting.add(maskURL);
    for (const f of figures) if (f.url && !f.image) this.waiting.add(f.url);
    const prior=this.presented;
    const retained=prior && prior.runner===r && prior.background===background ? prior.actors : undefined;
    if (this.waiting.size) {
      this.decoding=r;
      // Keep a same-room expression change intact during its authored fade.
      // A late replacement beyond the deadline paints in place. Never carry
      // another room's actors or a different save's cast into the new cut.
      const replacing=retained && figures.some(f=>f.url && !f.image && retained.has(f.name));
      if ((background && !bg) || (maskURL && pattern===null) ||
          (!bg && !figures.some(f=>f.image || retained?.has(f.name))) ||
          (replacing && changed && active)) {
        if (changed) this.pendingCut={runner:r,key,cue:r.transition,camera:r.camera,at};
        this.frameReady=false;
        return;
      }
    }
    this.skipped=undefined;
    const missing = [background && !original ? background+(preview?.src??"") : "", ...figures.filter(f=>f.url && !f.image).map(f=>f.url)].join("|");
    if (reuse && this.missing === missing) return;
    if (this.missing !== missing && original?.naturalWidth) this.pendingArtwork = background;
    this.missing = missing;
    const visible=new Map<string,HTMLImageElement>();
    for (const f of figures) {
      if (!f.image && f.url) f.image=retained?.get(f.name);
      if (f.image) visible.set(f.name,f.image);
    }
    this.presented={runner:r,background,actors:visible};
    // A pan issued after a fixed hold starts on the existing plate. It must
    // not trigger the plate's previous fade a second time (2001/2024/2503).
    const cameraOnly = newCamera && !!this.camera && this.transition===r.transition && key===this.key;
    const previous=this.fading ? transitionProgress(now-this.started,this.duration) : 1;
    const interrupted=previous<1;
    if (reset || !animated || !interrupted || !field?.behindActors) this.sharedRear=undefined;
    if (changed && !cameraOnly) {
      // Local weather belongs to the outgoing plate throughout the wipe.
      // Interrupted blends already have two occupied buffers, so freeze
      // their last composite instead of painting into the new foreground.
      // Rain uses the independent 0x1043 layer, outside the pair of
      // background buffers. It also ends with the transition.
      const departing=reset && animated && !interrupted && !this.field?.state.persistent;
      this.outgoingRain=departing && this.field?.state.kind===0 ? this.field : undefined;
      this.outgoing=departing && !this.outgoingRain ? this.repaintWeather : undefined;
      // C on an existing actor sets retention (0x455496). The snow
      // renderer writes the same flake to both plates before advancing
      // its age (0x408c10..30, 0x408f15..26). Petals share the targets
      // on entry and removal, but not a plate swap (0x4094a8).
      this.sharedRear=!reset && !interrupted && !cue && animated && !skipped && r.bgFadeMs>0 &&
        field?.behindActors && !field.state.persistent && (split || this.split) &&
        (field.state.kind===3 || !split || !this.split) ? this.repaintWeather : undefined;
    }
    if (this.sharedRear) split=true;
    this.field=field;
    if (field) field.animated=animated;
    this.split=split;
    if (changed && !cameraOnly && interrupted) {
      // Interrupted transition: freeze the exact mixed frame in the old back
      // buffer. Opaque layers let us do this without a third full-size canvas.
      this.freezeBlend(previous);
    } else if (changed && !cameraOnly) {
      [this.front,this.back] = [this.back,this.front];
      this.backPaint=this.frontPaint;
    }

    if (changed && !cameraOnly) {
      this.key = key;
      this.pendingArtwork = original?.naturalWidth ? background : undefined;
      this.started = at;
      this.transition=r.transition;
      this.duration = active ? duration : 0;
      this.wipe=!this.duration ? undefined : pattern?.naturalWidth && cue
        ? new Wipe(pattern,cue.code)
        : mask ? undefined : makeBuiltinWipe(cue?.code,cue?.frames);
    }
    if (newCamera) this.camera = r.camera;
    if (!animated) r.cameraMs = Number.POSITIVE_INFINITY;
    const pose = sampleCamera(r.camera,r.cameraMs);
    this.moving = pose.moving;
    const target = this.front;
    // Grade before alpha blending or camera resampling. Never apply actor
    // lighting to the background, snow or overlays. Retain only the active
    // textures across weather frames and camera movement.
    const graded=new Map<HTMLImageElement,Graded>();
    const texture=(image:HTMLImageElement,tone:string,chroma:Chroma,lighting?:number[])=>{
      const sceneCurve=m.curves?.[tone];
      if (!sceneCurve && !lighting && chroma===256) return image;
      const saved=this.graded.get(image);
      if (saved && saved.filter===sceneCurve && saved.lighting===lighting && saved.chroma===chroma) {
        graded.set(image,saved);
        return saved.canvas;
      }
      const canvas=document.createElement("canvas");
      canvas.width=image.naturalWidth;
      canvas.height=image.naturalHeight;
      const surface=canvas.getContext("2d")!;
      const recolour=()=>{
        surface.drawImage(image,0,0);
        const pixels=surface.getImageData(0,0,canvas.width,canvas.height);
        grade(pixels.data,sceneCurve,chroma,lighting);
        surface.putImageData(pixels,0,0);
      };
      recolour();
      canvas.addEventListener?.("contextrestored",()=>{
        recolour();
        this.restoreBuffers();
      });
      graded.set(image,{filter:sceneCurve,lighting,chroma,canvas});
      return canvas;
    };
    const plate=bg?.naturalWidth ? texture(bg,plateFilter,plateChroma) : undefined;
    const actors=figures.map(({image,center,alpha})=>image?.naturalWidth
      ? {source:texture(image,filter,r.chroma,m.curves?.[light]),x:center-image.naturalWidth/2,y:HEIGHT-image.naturalHeight,alpha}
      : undefined);
    this.graded=graded;
    const paint=(ticks:number,copyBack=false)=>{
      target.fillStyle = "black";
      target.fillRect(0,0,WIDTH,HEIGHT);
      if (bg && plate) {
        const {x,y,w,h}=cameraRect(pose,preview ? WIDTH : bg.naturalWidth,preview ? HEIGHT : bg.naturalHeight);
        target.drawImage(plate,x,y,w,h);
      }
      if (split || copyBack) field!.behind(target,ticks,copyBack);
      for (const actor of actors) {
        if (!actor) continue;
        target.globalAlpha=actor.alpha;
        target.drawImage(actor.source,actor.x,actor.y);
      }
      target.globalAlpha=1;
    };
    paint(dt);
    this.frontPaint=()=>paint(0);
    this.repaintWeather=field ? (ticks,copyBack)=>{
      paint(ticks,copyBack);
      if (!copyBack) field.above(target,ticks,split);
    } : undefined;
  }

  draw(ctx: CanvasRenderingContext2D, r: Runner, m: Manifest, scope: string, animated: boolean, now=performance.now()) {
    const recover=this.recover;
    this.recover=false;
    if (this.buffersDirty) {
      this.buffersDirty=false;
      this.backPaint?.();
      this.frontPaint?.();
    }
    const dt = this.lastTime ? Math.max(0,Math.min(6,(now-this.lastTime)/FRAME)) : 0;
    // Match the stage clock's 100 ms cap even on 10–15 Hz devices. A camera
    // introduced by a pending cue follows the same clock as a visible one.
    const pending=this.pendingCut;
    const pan=this.camera===r.camera ? this.moving && this.lastTime>0 :
      pending?.runner===r && pending.camera===r.camera && (r.camera.pan || r.camera.scale);
    if (pan && !r.camera.paused && !document.hidden && animated)
      r.cameraMs+=Math.max(0,Math.min(now-this.lastTime,250));
    this.lastTime = now;
    const names = [...(r.bg ? [r.bg] : []), ...(r.bgStems ?? [])];
    const urls = names.map(name=>bgUrl(m,scope,name)).filter((url):url is string=>!!url);
    this.waiting.clear();
    this.frameReady=true;
    this.refresh(r,m,scope,urls[0],now,animated,animated ? dt : 0);
    const stack=prepareOverlays(m,scope,r.layers);
    this.hasLayers=stack.length>0;
    this.loadingLayers=false;
    for (const item of stack) if (item.url && !item.image) {
      this.waiting.add(item.url);
      this.loadingLayers=true;
    }
    // In layer-only shots (1010_030), the lowest layer is the backdrop.
    // A transparent actor arriving first cannot replace it on its own.
    if (this.loadingLayers && !urls.length && !this.presented?.actors.size &&
        !stack.find(item=>item.url)?.image) this.frameReady=false;
    // A weather atlas is a foreground transfer even before the first
    // particle appears. Include it in a single retry with the current
    // plate and cast, without withholding a usable frame or the next cue.
    if (r.weather?.enabled) for (const name of weatherSheets(r.weather.kind)) {
      const url=bgUrl(m,scope,name);
      if (url && !getImage(url)) this.waiting.add(url);
    }
    this.trackImages(r);
    // Message motion and the shake deadline belong to the script as well.
    let offset:[number,number]=[0,0];
    this.messageOffset=[0,0];
    if (r.shake!==this.shake) {
      this.shake=r.shake;
      this.shaking=this.shake ? {start:now,seed:Math.floor(Math.random()*2**32)} : undefined;
    }
    if (this.shaking && this.shake) {
      const {start,seed}=this.shaking;
      const {type,direction,strength,frames,amount,flags}=this.shake;
      if (!animated || now-start>=frames*FRAME) this.shaking=undefined;
      else {
        const point=shakeOffset(type,direction,strength,frames,now-start,amount,flags,seed);
        if (flags!==0) this.messageOffset=point;
        if (flags!==256) offset=point;
      }
    }
    if (!this.frameReady) {
      // A slow transfer may still be holding the previous shot. Never
      // bring back the cast of a different save while waiting for it.
      if (recover && this.held?.runner===r) {
        ctx.drawImage(this.held.canvas,0,0);
        paintExposure(ctx,this.held.light);
      }
      this.still=undefined;
      return urls;
    }
    // A transfer may be retried for several seconds. Poll the cache without
    // repeatedly uploading an unchanged 1280×720 frame to the canvas.
    const light=r.light(animated);
    this.held={runner:r,canvas:this.front.canvas,light};
    if (!animated) this.duration = 0;
    const alpha=transitionProgress(now-this.started,this.duration);
    if (!this.field && !this.moving && !this.shaking && alpha===1 &&
        !stack.some(item=>item.image)) {
      const tone=light.join(",");
      if ((this.waiting.size || this.missing) && this.still?.ctx===ctx && this.still.plate===this.presented &&
          this.still.light===tone) return urls;
      this.still={ctx,plate:this.presented,light:tone};
    } else this.still=undefined;
    ctx.clearRect(0,0,WIDTH,HEIGHT);
    ctx.save();
    if (offset[0] || offset[1]) {
      ctx.fillStyle="#000";
      ctx.fillRect(0,0,WIDTH,HEIGHT);
      ctx.translate(...offset);
    }
    if (alpha<1) {
      this.outgoing?.(dt);
      this.sharedRear?.(0,true);
    } else {
      this.backPaint=undefined;
      this.sharedRear=undefined;
      this.outgoing=undefined;
      this.outgoingRain=undefined;
    }
    this.composite(ctx,alpha);
    // A character can be a separate scene layer instead of a sprite
    // (1010_030). Only advance the field once, even with both passes.
    const field=this.field, ticks=animated ? dt : 0;
    const inStack=this.hasLayers && field && (field.state.kind===3 || field.state.kind===1);
    // 0x42527c / 0x4254dd: the last operand keeps a drawable on the
    // screen instead of attaching it to both scene targets. In the shipped
    // scripts this exactly matches z>=12 (checked in verify_overlays.py).
    const foreground=stack.findIndex(item=>item.layer.z>=12);
    const local=foreground<0 ? stack : stack.slice(0,foreground);
    this.redrawLayers=drawOverlays(ctx,m,local,r.layerMs,animated,inStack ? {
      back:field.behindActors && !this.split ? ()=>field.behind(ctx,ticks) : undefined,
      front:()=>field.above(ctx,ticks,field.behindActors),
    } : undefined);
    if (this.pendingArtwork && !document.hidden && (!this.fading || now > this.started)) {
      rememberArtwork(scope, this.pendingArtwork);
      this.pendingArtwork = undefined;
    }
    this.outgoingRain?.above(ctx,dt,false);
    if (!inStack) field?.above(ctx,ticks,this.split);
    // 0x40d3a2..0x40d3c5 light the two scene plates. 0x424df2 skips
    // foreground tinting on this path. Applying FB after steam would
    // darken its own timed fade a second time (1010_030 and 3907).
    paintExposure(ctx,light);
    if (foreground>=0) {
      const moving=drawOverlays(ctx,m,stack.slice(foreground),r.layerMs,animated);
      this.redrawLayers=this.redrawLayers || moving;
    }
    ctx.restore();
    return urls;
  }
}
