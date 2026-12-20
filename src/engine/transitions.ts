/** LSCR pattern transitions. Codes 128..255 select f0000..f0127.
 * Bit 8 inverts the mask's alpha, not the image coordinates.
 */
export function maskName(code:number) {
  if (code<128 || !(code&128)) return null;
  const index=(code&255)-128;
  // Scene 2001 multiplies the RGB plate. Pattern wipes sample its alpha.
  return index===40 ? "f0040_mask" : "f"+String(index).padStart(4,"0");
}

// The 104 story mask calls and CATCH all set operand 5 to zero.
// The exported grayscale level holds the original alpha channel.
// 0x4407BD handles indexed palettes, 0x440E80 inverts BGRA bytes.
// The first shader (grp.pak pf00.psh) adds the constant from 0x40BFD7
// to the normalized mask. The final frame replaces the plate outright.
function offset(amount:number) {
  const step=Math.floor(amount*255+1e-9);
  return Math.round(255*(step/128-1));
}

export function maskAlpha(level:number, amount:number, reverse:boolean) {
  const alpha=(reverse ? 255-level : level)+offset(amount);
  return amount>=1 ? 255 : Math.max(0,Math.min(255,alpha));
}

function buffer() {
  const canvas = document.createElement("canvas");
  canvas.width=1280;
  canvas.height=720;
  return canvas.getContext("2d")!;
}

/** Keep the shader's 1280 x 720 alpha grid even on narrow screens.
 * Averaging 2 x 2 before the shader erases sharp features of f0078/f0100.
 * Read the source once, with no per-frame pixel readback or uploads. */
export class Wipe {
  private pattern=buffer();
  private clipped=buffer();
  private inverted=true;

  constructor(source:HTMLImageElement, code:number) {
    this.build(source,code);
    this.pattern.canvas.addEventListener?.("contextrestored",()=>this.build(source,code));
  }

  private build(source:HTMLImageElement, code:number) {
    this.inverted=true;
    this.pattern.globalCompositeOperation="source-over";
    this.pattern.drawImage(source,0,0);
    const pixels=this.pattern.getImageData(0,0,1280,720);
    const data=pixels.data;
    // The first half needs the complement of the shader input.
    for(let i=0;i<data.length;i+=4) data[i+3]=code&256 ? data[i] : 255-data[i];
    this.pattern.putImageData(pixels,0,0);
  }

  paint(ctx:CanvasRenderingContext2D, front:HTMLCanvasElement|HTMLImageElement, amount:number) {
    if (amount<=0) return;
    if (amount>=1) {
      ctx.drawImage(front,0,0);
      return;
    }
    const delta=offset(amount);
    if (this.inverted!==(delta<0)) {
      // Opaque source-out replaces mask alpha by its complement. Normally
      // only one flip, but seeking backwards across the midpoint works too.
      this.pattern.globalCompositeOperation="source-out";
      this.pattern.fillRect(0,0,1280,720);
      this.inverted=!this.inverted;
    }
    const layer=this.clipped;
    layer.globalCompositeOperation="copy";
    layer.drawImage(this.pattern.canvas,0,0);
    // Canvas lighter saturates alpha at 1. For negative K, use the
    // identity max(0,A+K) = 1 - min(1, (1-A)+abs(K)).
    layer.globalCompositeOperation="lighter";
    layer.globalAlpha=Math.abs(delta)/255;
    layer.fillRect(0,0,1280,720);
    layer.globalAlpha=1;
    layer.globalCompositeOperation=this.inverted?"source-out":"source-in";
    layer.drawImage(front,0,0);
    ctx.drawImage(layer.canvas,0,0);
  }
}
