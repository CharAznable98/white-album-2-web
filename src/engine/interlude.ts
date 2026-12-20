import {bgUrl,getImage,soundUrl,type Manifest} from "./manifest.ts";
import {preloadImage,preparedImages} from "./imageCache.ts";
import {CardLoad} from "./cardLoad.ts";
import {audio} from "./audio.ts";
import {exposureRGB,paintExposure} from "./exposure.ts";
import {interludeAssets,interludePlan,logoPose} from "./interludeScript.ts";
import {WeatherField} from "./weatherField.ts";
import {Wipe} from "./transitions.ts";
import {alphaAt} from "./builtinWipe.ts";

const frameMs=1000/60;
const opacity=(v:number)=>alphaAt(Math.min(1,Math.max(0,v)))/255;
const secondSky="assets/bgs/bak/B980100.png";

// Only this exact CATCH pair shares pixels. Do not substitute the patch
// for an ordinary background, a gallery item or another archive edition.
function cardFiles(label:number,m:Manifest,scope:string) {
  const urls=interludeAssets(label).map(name=>bgUrl(m,scope,name));
  const patched=urls[0]==="assets/bgs/bak/b106002.png" && urls[1]===secondSky &&
      typeof m.skyPatch==="string" && /^assets\/bgs\/bak\/B980100-[a-f0-9]{16}\.webp$/.test(m.skyPatch) &&
      !!globalThis.crypto?.subtle;
  if (patched) urls[1]=m.skyPatch!;
  return {urls,patched};
}

// Reassemble once. The CATCH clock and sound run independently of decoding.
// A valid but unrelated image can also decode successfully. Check all RGBA
// bytes against B980100 from the two original archives.
async function reconstructSky(base:HTMLImageElement,patch:HTMLImageElement) {
  if (base.naturalWidth!==1280 || base.naturalHeight!==720 ||
      patch.naturalWidth!==510 || patch.naturalHeight!==303) return;
  const frame=document.createElement("canvas");
  frame.width=1280;
  frame.height=720;
  const ctx=frame.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(base,0,0);
  ctx.drawImage(patch,719,417);
  const digest=await crypto.subtle.digest("SHA-256",ctx.getImageData(0,0,1280,720).data);
  if (btoa(String.fromCharCode(...new Uint8Array(digest)))==="HS0ycIHKMxrn5aMYrCrPtG/3LeDuq5fkSXkfUQqDspo=") {
    frame.addEventListener?.("contextrestored",()=>{
      ctx.drawImage(base,0,0);
      ctx.drawImage(patch,719,417);
    });
    return frame;
  }
}

/** CATCH is a blocking subroutine. Its clock, sound, wipe buffers and
 * particle field exist only for this call and never enter a save slot. */
export class InterludeLayer {
  // The preceding Wait can be tapped away without ever entering CATCH.
  // Register a cancellable hint, not an untracked reader. The constructor
  // adopts these transfers before the caller releases the hint.
  static async prepareCard(label:number,manifest:Manifest,scope:string,signal:AbortSignal) {
    if (signal.aborted || ![0,1,100,101,102].includes(label)) return;
    const files:string[]=[];
    for (const url of cardFiles(label,manifest,scope).urls) {
      if (!url) return;
      files.push(url);
      preloadImage(url,signal,"chapter");
    }
    // The first visual is the blocking operation. Only after it is
    // available give spare time to the compressed, still silent cue.
    const sound=soundUrl(manifest,scope,interludePlan(label).sound);
    if (sound && await preparedImages(files,signal) && !signal.aborted)
      await audio.preloadEffect(sound,signal);
  }
  private readonly plan:ReturnType<typeof interludePlan>;
  private readonly urls:(string|null)[];
  private patch?:{started:number; checking?:boolean; failed?:boolean; frame?:HTMLCanvasElement};
  private readonly snow?:WeatherField;
  private wipe?:Wipe;
  private elapsed=0;
  private snowTime=0;
  private sounded=false;
  loading=true;
  private readonly load=new CardLoad();
  dispose() {this.load.dispose();}

  constructor(label:number,manifest:Manifest,scope:string){
    this.plan=interludePlan(label);
    const files=cardFiles(label,manifest,scope);
    this.urls=files.urls;
    if (files.patched) this.patch={started:performance.now()};
    if (this.plan.weather) this.snow=new WeatherField(this.plan.weather,true,manifest,scope);
    for(const url of this.urls) if(url) getImage(url);
  }

  advance(ms:number) {
    this.elapsed+=ms;
    if (!this.sounded && this.elapsed>=this.plan.soundAt*frameMs) {
      this.sounded=true;
      return this.plan.sound;
    }
  }

  draw(ctx:CanvasRenderingContext2D){
    const images=this.urls.map(url=>url ? getImage(url) : undefined);
    const patch=this.patch;
    if (patch && !patch.frame) {
      const [base,delta]=images;
      const elapsed=performance.now()-patch.started;
      // Avoid the full image cache deadline for a missing release file.
      // On slow links the small patch can arrive long before the first sky.
      if (patch.failed || base===undefined || delta===undefined ||
          (elapsed>=2500 && (!delta || patch.checking))) {
        this.patch=undefined;
        this.urls[1]=secondSky;
        images[1]=getImage(secondSky);
      } else if (base && delta && !patch.checking) {
        patch.checking=true;
        patch.started=performance.now();
        void reconstructSky(base,delta).then(frame=>{
          if (frame) patch.frame=frame;
          else patch.failed=true;
        },()=>{patch.failed=true;});
      }
    }
    this.loading=this.load.track(this.urls,images) || !!(this.patch && !this.patch.frame);
    const p=this.plan;
    // Label 0 enters from a white plate. Hold that initial exposure
    // while the logo textures decode, even when the base stage is black.
    if (this.loading) {
      ctx.save();
      ctx.fillStyle=p.kind==="logo" && p.enter.from===255 ? "#fefefe" : "#000";
      ctx.fillRect(0,0,1280,720);
      ctx.restore();
      return;
    }
    const frame=this.elapsed/frameMs;
    const place=(i:number,x:number,y:number,alpha:number,w?:number,h?:number)=>{
      const img=images[i];
      if (!img?.naturalWidth || alpha<=0) return;
      ctx.globalAlpha=alpha;
      ctx.drawImage(img,x,y,w??img.naturalWidth,h??img.naturalHeight);
      ctx.globalAlpha=1;
    };
    const ticks=Math.max(0,frame-p.snowAt);
    const dt=ticks-this.snowTime;
    this.snowTime=ticks;
    ctx.save();
    ctx.globalAlpha=1;
    ctx.fillStyle="black";
    ctx.fillRect(0,0,1280,720);
    if (p.kind==="logo") {
      if (frame<p.clearAt) {
        if (frame>=p.snowAt) this.snow!.behind(ctx,dt);
        const {alpha,x,y,a,b}=logoPose(this.elapsed-p.timerAt*frameMs);
        // Equal priority: higher object IDs are drawn first.
        // Width and height are truncated independently into integer
        // locals L22 / L7 before the script positions the lower edge.
        const height=Math.trunc(256*a);
        place(3,129,243,alpha,Math.trunc(512*b),Math.trunc(256*b));
        place(2,186,224-height,alpha,Math.trunc(512*a),height);
        place(1,167,y,alpha);
        place(0,x,237,alpha);
        if (frame>=p.snowAt) this.snow!.above(ctx,dt,true);
        const leaving=frame>=p.fadeAt;
        const start=leaving?p.fadeAt:p.enterAt;
        const cue=leaving?p.exit:p.enter;
        paintExposure(ctx,frame<start ? [cue.from,cue.from,cue.from] :
          exposureRGB(cue,(frame-start)*frameMs));
      }
    } else if (frame>=p.start && frame<p.fadeAt+p.fadeFrames) {
      const phase=(frame-p.wipeAt)/p.wipeFrames;
      if (phase<1) place(0,0,0,p.enter ? 1 : opacity((frame-p.start)/120));
      const second=this.patch?.frame??images[1];
      if (phase>=1 && second) ctx.drawImage(second,0,0);
      else if (phase>0 && second) {
        const mask=images[2];
        if (mask) {
          this.wipe??=new Wipe(mask,p.code);
          this.wipe.paint(ctx,second,phase);
        } else {
          ctx.globalAlpha=opacity(phase);
          ctx.drawImage(second,0,0);
          ctx.globalAlpha=1;
        }
      }
      this.snow?.above(ctx,dt,false);
      if (p.enter) paintExposure(ctx,exposureRGB(p.enter,this.elapsed-p.start*frameMs));
      if (frame>=p.fadeAt) {
        ctx.globalAlpha=opacity((frame-p.fadeAt)/p.fadeFrames);
        ctx.fillRect(0,0,1280,720);
      }
    }
    ctx.restore();
  }
}
