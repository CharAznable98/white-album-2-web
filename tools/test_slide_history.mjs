/** Check the sole type-17 transition against a CPU reference, without loading
 * any game art. The native reference here is the normal windowed COPY path. */
import assert from "node:assert/strict";
import { existsSync,readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { chromium } from "playwright-core";

const script=JSON.parse(readFileSync("public/data/scenario/1004.json"));
const {transition,fade,clear}=script.ops[965].rec;
assert.deepEqual([transition,fade,clear],[17,30,true]);
const samples=[0,1,21,40,80,81,120,181,182,183,320,321,360,400,503,674,675,719];
const original=y=>[255,Math.floor(y/90)%2*255,0];
const reference=[samples.map(original)];
for (let tick=1;tick<=fade;tick++) {
  const alpha=Math.floor(255*tick/fade);
  const edge=Math.floor(720*((256-alpha)/256)**2);
  reference.push(samples.map((y,index)=>{
    const source=y<edge?original(y+720-edge):[0,0,0];
    return source.map((c,k)=>Math.round((alpha*c+(255-alpha)*reference[tick-1][index][k])/255));
  }));
}

const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
try {
  const page=await browser.newPage();
  const source=stripTypeScriptTypes(readFileSync("src/engine/builtinWipe.ts","utf8"));
  const runs=await page.evaluate(async ({source,transition,fade,samples})=>{
    const {makeBuiltinWipe}=await import("data:text/javascript,"+encodeURIComponent(source));
    function layer() {
      const canvas=document.createElement("canvas");
      canvas.width=1280;canvas.height=720;
      return canvas.getContext("2d",{alpha:false,willReadFrequently:true});
    }
    const old=layer(),incoming=layer(),screen=layer();
    // Stage explicitly paints opaque black for the B00000x clear plate.
    incoming.fillStyle="black";
    incoming.fillRect(0,0,1280,720);
    for (let y=0;y<720;y+=90) {
      old.fillStyle=y%180?"yellow":"red";
      old.fillRect(0,y,1280,90);
    }
    return [60,30,120,144].map(rate=>{
      const wipe=makeBuiltinWipe(transition,fade),frames=[];
      let retained;
      const draw=screen.drawImage.bind(screen);
      screen.drawImage=(image,...args)=>{
        if(image!==old.canvas && image!==incoming.canvas) retained=image;
        draw(image,...args);
      };
      for (let step=0;step<=rate/2;step++) {
        const t=step*60/rate;
        if(step===Math.floor(rate/4)) {
          retained.width=retained.width;
          retained.dispatchEvent(new Event("contextrestored"));
        }
        // Stage starts each presentation with the outgoing plate drawn.
        screen.drawImage(old.canvas,0,0);
        wipe.paint(screen,incoming.canvas,t/fade,old.canvas);
        if (screen.globalAlpha!==1) throw Error("leaked alpha");
        const column=screen.getImageData(600,0,1,720).data;
        frames.push([Math.floor(t+1e-8),samples.map(y=>[...column.slice(4*y,4*y+3)])]);
      }
      return {rate,frames};
    });
  },{source,transition,fade,samples});
  for (const {rate,frames} of runs) {
    for (const [tick,colors] of frames) {
      for (const [i,rgb] of colors.entries()) {
        const expected=reference[tick][i];
        assert(rgb.every((v,c)=>Math.abs(v-expected[c])<=2),
          rate+" Hz tick "+tick+" row "+samples[i]+" expected "+expected+" got "+rgb);
      }
      assert.deepEqual(colors,runs[0].frames[tick][1],"duplicate / skipped frames changed retained pixels");
    }
  }
  console.log("1004 PC965: windowed 17 blend, upward motion, 30 ticks at 30 / 60 / 120 / 144 Hz passed");
} finally {await browser.close();}
