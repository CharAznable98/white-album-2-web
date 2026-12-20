type Rect = [number,number,number,number]
  | [number,number,number,number,number,number,number,number];

// The two mode-4 animation sheets contain opaque cells padded with black.
// Invert at sheet resolution once, never at display resolution or per frame.
// The cache can release a sheet as soon as the manifest's image cache does.
const inverses = new WeakMap<HTMLImageElement,HTMLCanvasElement>();
function inverse(image:HTMLImageElement) {
  const cached=inverses.get(image);
  if (cached) return cached;
  const canvas=document.createElement("canvas");
  canvas.width=image.naturalWidth;
  canvas.height=image.naturalHeight;
  const ctx=canvas.getContext("2d",{alpha:false})!;
  ctx.fillStyle="white";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.globalCompositeOperation="difference";
  ctx.drawImage(image,0,0);
  inverses.set(image,canvas);
  canvas.addEventListener?.("contextrestored",()=>inverses.delete(image),{once:true});
  return canvas;
}

function paint(ctx:CanvasRenderingContext2D,image:CanvasImageSource,rect:Rect) {
  // Narrow the tuple for the two drawImage overloads.
  if (rect.length===4) {
    const [x,y,width,height]=rect;
    ctx.drawImage(image,x,y,width,height);
  } else {
    ctx.drawImage(image,...rect);
  }
}

/** Draw on the opaque stage. The caller owns the transform and save/restore.
 * Both PC renderers select the D3D9 source/destination factors through
 * 0x43df80. RGB and alpha are modulated independently at 0x43c513.
 * S is the texture colour, A the modulated alpha, D the current stage colour.
 */
export function drawBlended(ctx:CanvasRenderingContext2D,mode:number,opacity:number,
                            image:HTMLImageElement,...rect:Rect) {
  // The layer timer uses integer division (0x424ea8). Do not round a fade
  // up by a frame. Compensate only for floating-point error on exact bytes.
  const a=Math.max(0,Math.min(255,Math.floor(opacity*255+1e-9)))/255;
  const parentAlpha=ctx.globalAlpha;
  if (mode===6) {
    // ZERO, SRCCOLOR. The original f0040 mask is exported as opaque RGB.
    ctx.globalCompositeOperation="multiply";
  } else if (mode===4 && a<1) {
    // SRCALPHA, INVSRCCOLOR: D*(1-S) + S*A. Screen alone scales both
    // terms with A and would incorrectly erase the dark smoke at A=0.
    ctx.globalCompositeOperation="multiply";
    paint(ctx,inverse(image),rect);
    if (a===0) return;
    ctx.globalCompositeOperation="lighter";
    ctx.globalAlpha=parentAlpha*a;
  } else {
    if (!a) return;
    // At full vertex alpha the story's mode-4 textures reduce to screen.
    // Mode 3 uses SRCALPHA, ONE; mode 1 uses SRCALPHA, INVSRCALPHA.
    ctx.globalCompositeOperation=mode===4?"screen":mode===3?"lighter":"source-over";
    ctx.globalAlpha=parentAlpha*a;
  }
  paint(ctx,image,rect);
}
