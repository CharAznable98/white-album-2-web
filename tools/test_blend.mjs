import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import ts from "typescript";
import { drawBlended } from "../src/engine/blend.ts";
import { bgUrl } from "../src/engine/manifest.ts";

// Separate factor pairs in the supplied renderers' 0x43df80 jump table.
// D3DBLEND_ZERO=1, ONE=2, SRCCOLOR=3, INVSRCCOLOR=4,
// SRCALPHA=5, INVSRCALPHA=6. Blend op is ADD.
const pairs={1:[5,6],3:[5,2],4:[5,4],6:[1,3]};
function expected(mode,d,s,a) {
  const factor=[null,0,1,s/255,1-s/255,a/255,1-a/255];
  const [src,dest]=pairs[mode];
  return Math.min(255,Math.round(s*factor[src]+d*factor[dest]));
}

// Exercise the actual Canvas operations and command count without a browser.
let built=0;
globalThis.document={createElement() {
  built++;
  const canvas={getContext:()=>({
    fillRect(){canvas.value=255;},
    drawImage(im) {
      assert.equal(this.globalCompositeOperation,"difference");
      canvas.value=Math.abs(canvas.value-im.value);
    }
  })};
  return canvas;
}};
for (const s of [0,16,127,255]) {
  const image={naturalWidth:1,naturalHeight:1,value:s};
  for (const mode of [1,3,4,6]) for (const d of [0,1,53,128,205,255]) {
    for (const opacity of [0,1/255,48/255,.5,128/255,254/255,1]) {
      let pixel=d,passes=0;
      const ctx={
        globalAlpha:1,
        drawImage(texture,...rect) {
          assert.deepEqual(rect,[0,0,1,1]);
          passes++;
          const x=texture.value*this.globalAlpha;
          switch(this.globalCompositeOperation) {
            case "multiply": pixel=pixel*x/255; break;
            case "lighter": pixel=Math.min(255,pixel+x); break;
            case "screen": pixel=pixel+x-pixel*x/255; break;
            case "source-over": pixel=x+pixel*(1-this.globalAlpha); break;
            default: assert.fail(this.globalCompositeOperation);
          }
        }
      };
      drawBlended(ctx,mode,opacity,image,0,0,1,1);
      assert.equal(Math.round(pixel),expected(mode,d,s,Math.floor(255*opacity)));
      assert(passes<=(mode===4 && opacity>0 && opacity<1?2:1));
    }
  }
}
assert.equal(built,4,"each inverse should be created once at source resolution");
console.log("Blend factor pairs and inverse cache OK");

if (process.argv.includes("--browser")) {
  // Decode only the isolated smoke, light and mask textures. Do not load a
  // scene or any character art. Compare byte values, with no screenshots.
  const m=JSON.parse(readFileSync("public/data/manifest.json"));
  const textures=[];
  for (const [name,mode] of [["煙",4],["湯煙",4],["ライブシーン",3],["スポットライト",3],["f0040",6]]) {
    const path="public/"+decodeURIComponent(bgUrl(m,"root",name));
    const uri="data:image/png;base64,"+readFileSync(path).toString("base64");
    textures.push({name,mode,uri,frames:m.animations[name]?.frames??[[0,0,1280,720]]});
  }
  const source=ts.transpileModule(readFileSync("src/engine/blend.ts","utf8"),{
    compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}
  }).outputText;
  const browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium"
  ].find(existsSync)});
  try {
    const page=await browser.newPage({deviceScaleFactor:2});
    const result=await page.evaluate(async ({source,textures})=>{
      const {drawBlended}=await import(URL.createObjectURL(new Blob([source],{type:"text/javascript"})));
      const make=(w,h,alpha=false)=>{
        const el=document.createElement("canvas");
        el.width=w; el.height=h;
        return el.getContext("2d",{alpha,willReadFrequently:true});
      };
      const dest=[48,105,177];
      let frames=0,pixels=0,maxError=0;
      const darkened={};
      for(const {name,uri,mode,frames:cells} of textures) {
        const image=new Image();
        image.src=uri;
        await image.decode();
        const raw=make(image.naturalWidth,image.naturalHeight,true);
        raw.drawImage(image,0,0);
        const ctx=make(cells[0][2],cells[0][3]);
        let sum=0,n=0;
        for (const [x,y,w,h] of cells) {
          frames++;
          const src=raw.getImageData(x,y,w,h).data;
          // The source-colour fast paths require opaque cropped cells.
          // Padding between cells is intentionally excluded.
          for(let j=3;j<src.length;j+=4) {
            if (src[j]!==255) throw Error(name+" has a transparent in-frame texel");
          }
          for (const alpha of [0,127,255]) {
            ctx.save();
            ctx.fillStyle="rgb("+dest+")";
            ctx.fillRect(0,0,w,h);
            drawBlended(ctx,mode,alpha/255,image,x,y,w,h,0,0,w,h);
            ctx.restore();
            const out=ctx.getImageData(0,0,w,h).data;
            pixels+=w*h;
            for (let j=0;j<src.length;j+=4) {
              for (let k=0;k<3;k++) {
                const d=dest[k],s=src[j+k];
                const dstTerm=mode===4?1-s/255:mode===6?s/255:1;
                const light=mode===6?0:s*alpha/255;
                const expected=Math.min(255,Math.round(d*dstTerm+light));
                const error=Math.abs(out[j+k]-expected);
                if (error>maxError) maxError=error;
                if (error>2) throw Error([name,mode,x,y,j,k,alpha,d,s,out[j+k],expected].join(" "));
              }
              if (alpha===0) {sum+=out[j];n++;}
            }
          }
        }
        darkened[name]=Number((sum/n).toFixed(2));
        if (mode===4) {
          // 160x90 cropped frame, native 8x zoom, 2x display density.
          const [x,y,w,h]=cells[0];
          const scaled=make(w*16,h*16);
          scaled.fillStyle="rgb("+dest+")";
          scaled.fillRect(0,0,w*16,h*16);
          scaled.scale(devicePixelRatio,devicePixelRatio);
          scaled.scale(8,8);
          drawBlended(scaled,4,.5,image,x,y,w,h,0,0,w,h);
          const out=scaled.getImageData(0,0,w*16,h*16).data;
          const src=raw.getImageData(x,y,w,h).data;
          for(let row=1;row<h-1;row+=4) for(let col=1;col<w-1;col+=4) {
            // Mean of the four central samples of this magnified texel.
            const i=4*((row*16+7)*w*16+col*16+7);
            const got=(out[i]+out[i+4]+out[i+w*64]+out[i+w*64+4])/4;
            const expected=dest[0]+(127-dest[0])*src[(row*w+col)*4]/255;
            if (Math.abs(got-expected)>3) throw Error([name,row,col,got,expected].join(" "));
          }
        }
      }
      return {pixels,frames,maxError,darkened};
    },{source,textures});
    assert.equal(result.frames,241);
    assert(result.darkened["煙"]<result.darkened["湯煙"] && result.darkened["湯煙"]<48);
    console.log("Real texture checks, including 8x at DPR 2",result);
  } finally {
    await browser.close();
  }
}
