import { exposureFrames, type Exposure } from "./exposure.ts";
import { weatherSheets, type Weather } from "./weather.ts";
import { maskName } from "./transitions.ts";

const hold = (from:number, to:number, attack:number):Exposure =>
  ({from,target:[to,to,to],attack,release:null});
// B and FB return to LSCR on the tick after their final busy poll.
const imageTicks=(duration:number)=>Math.max(1,duration)+1;
const lightTicks=(cue:Exposure)=>exposureFrames(cue)+1;
const resetTicks=lightTicks(hold(128,128,0));
const snow = (kind:3|4, speed:number):Weather => ({
  kind, sx:speed, sy:speed, count:128, layer:2,
  enabled:true, filled:true, persistent:kind===4,
});

// CATCH labels 0/1 call 99. Labels 100–102 first call 199, which
// loads the two sky plates and the mask under a black exposure.
// B and FB both wait for completion before the following Wait starts.
export function interludePlan(label:number) {
  if (label===0 || label===1) {
    const enter=hold(label===0 ? 255 : 0,128,60);
    const exit=hold(128,0,120);
    const soundAt=resetTicks+imageTicks(0);
    const snowAt=soundAt;
    const enterAt=snowAt+1; // runEX
    const timerAt=enterAt+lightTicks(enter);
    const fadeAt=timerAt+330;
    const clearAt=fadeAt+lightTicks(exit)+120;
    return {
      kind:"logo" as const,
      names:["catch_H","catch_V","catch_WA2","catch_IC"],
      sound:9800, soundAt, weather:snow(3,12), snowAt, enterAt, enter, exit, timerAt, fadeAt, clearAt,
      frames:clearAt+imageTicks(0)+1+120+resetTicks+2, // B, reset weather, wait, FB, two returns
    };
  }
  if (label<100 || label>102) throw new Error("Unknown CATCH label "+label);
  const code=128+78;
  const soundAt=2*resetTicks+3*imageTicks(0)+1; // label 199 plus return
  const snowAt=soundAt+resetTicks+imageTicks(0);
  const enter=label===102 ? hold(0,128,120) : undefined;
  const start=enter ? snowAt : soundAt;
  const wipeAt=start+(enter ? lightTicks(enter) : imageTicks(120))+30;
  const wipeFrames=120+15;
  const fadeAt=wipeAt+imageTicks(wipeFrames)+60;
  const fadeFrames=label===101 ? 180 : 90;
  return {
    kind:"sky" as const, names:["b106002","B980100",maskName(code)!],
    sound:9801,soundAt,weather:enter ? snow(4,10) : undefined,snowAt,
    enter,start,code,wipeAt,wipeFrames,fadeAt,fadeFrames,
    frames:fadeAt+imageTicks(fadeFrames)+(label===101 ? 240 : 180)+1,
  };
}

export function interludeAssets(label:number) {
  const {names,weather}=interludePlan(label);
  return weather ? [...names,...weatherSheets(weather.kind)] : names;
}

export function logoPose(elapsedMs:number) {
  const ms=Math.min(5500,Math.max(0,Math.floor(elapsedMs+1e-8)));
  const alpha=ms<1000 ? Math.trunc(255*ms/1000)
    : ms>4500 ? 255-Math.trunc(255*(ms-4500)/1000) : 255;
  const a=.9+.2*ms/5500, b=1.1-.2*ms/5500;
  return {alpha:alpha/255, x:Math.max(0,800-Math.trunc(800*ms/2500)),
    y:Math.max(0,720-Math.trunc(720*ms/2500)),a,b};
}
