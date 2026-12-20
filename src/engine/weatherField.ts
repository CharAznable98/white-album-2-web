import type { Manifest } from "./manifest.ts";
import { drawRain } from "./overlays.ts";
import { rainTicks, type Weather } from "./weather.ts";
import { WeatherParticles } from "./weatherParticles.ts";

/** One field lives from SetWeather to replacement or reset. When a plate
 * fades out it keeps its field until the last blended frame. */
export class WeatherField {
  readonly state:Weather;
  animated:boolean;
  private readonly m:Manifest;
  private readonly scope:string;
  private particles=new WeatherParticles();
  private rainTick?:number;

  constructor(state:Weather, animated:boolean, manifest:Manifest, scope:string) {
    this.state=state;
    this.animated=animated;
    this.m=manifest;
    this.scope=scope;
  }

  snapshot():Weather {
    // Never persist the synthetic prefill used by reduced motion or skip.
    if (!this.animated) return {...this.state};
    if (this.state.kind===0) return {...this.state,rainTick:Math.floor(this.rainTick??this.state.rainTick??0)};
    if (!this.particles.initialized) return {...this.state};
    const flight=this.particles.flight();
    if (flight) return {...this.state,live:this.particles.live,flight};
    return {...this.state,live:this.particles.live};
  }

  matches(state:Weather, animated:boolean, scope:string) {
    return state===this.state && (animated || !this.animated) && scope===this.scope;
  }

  get behindActors() {
    const {kind,persistent,layer}=this.state;
    return persistent ? layer===0 && (kind===4 || kind===6) : kind===1 || kind===3;
  }

  private settings() {
    // A stationary empty field would never fill. Legacy saves also
    // describe ongoing weather without the original initial-fill bit.
    if (!this.animated) return {...this.state,filled:true,live:undefined,flight:undefined};
    return this.state.filled===undefined ? {...this.state,filled:true} : this.state;
  }

  behind(ctx:CanvasRenderingContext2D, frames:number, copy=false) {
    this.particles.draw(ctx,this.settings(),frames,this.m,this.scope,copy?"copyBack":"back");
  }

  above(ctx:CanvasRenderingContext2D, frames:number, split:boolean) {
    if (this.state.kind===0) {
      // The shipped rain loop has 120 ticks at 60 Hz. Sample just
      // inside the saved tick to avoid rounding down at frame boundaries.
      // Elapsed time before a load belongs to the previous scene.
      const next=this.rainTick===undefined ? this.state.rainTick??frames : this.rainTick+frames;
      this.rainTick=(Math.abs(next-Math.round(next))<1e-9 ? Math.round(next) : next)%rainTicks;
      drawRain(ctx,this.m,this.scope,Math.ceil(Math.floor(this.rainTick)*1000/60));
    } else this.particles.draw(ctx,this.settings(),frames,this.m,this.scope,split?"front":"all");
  }
}
