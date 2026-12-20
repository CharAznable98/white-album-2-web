/**
 * The stage already contains the outgoing plate. Supply the untransformed
 * plate when painting into a shaken viewport. A transition interrupted by
 * another image instead draws back into the outgoing plate itself.
 */
export interface StageWipe {
  paint(ctx: CanvasRenderingContext2D, front: HTMLCanvasElement,
        amount: number, back?: HTMLCanvasElement): void;
}

const width=1280, height=720;

/**
 * Verified by static inspection of the supplied WA2.exe and WA2_chs.exe
 * (same code in both releases). Transition dispatch 0x40BA3D..0x40BA79
 * uses floor(255 * elapsedFrames / durationFrames) for the vertex alpha.
 * Interpolate in time so 60 Hz and high-refresh rendering have equal duration.
 */
export function alphaAt(amount:number) {
  // An exact frame boundary can arrive a few ulps early when subtracting
  // two DOM timestamps. Keep integer checkpoints aligned with 0x40ba51.
  return Math.floor(255*amount+1e-9);
}

// 0x40BB7F: zoom the old layer around (640,360), crossfade the new one.
const zoom:StageWipe={
  paint(ctx,front,amount,back=ctx.canvas) {
    if (amount<=0) return;
    if (amount>=1) return ctx.drawImage(front,0,0);
    const scale=2-(1-amount)**2;
    const w=width*scale, h=height*scale;
    ctx.save();
    ctx.drawImage(back,(width-w)/2,(height-h)/2,w,h);
    ctx.globalAlpha=alphaAt(amount)/255;
    ctx.drawImage(front,0,0);
    ctx.restore();
  },
};

// 1004 PC965. The windowed client uses D3DSWAPEFFECT_COPY (0x4449d8).
// The screen clear at 0x442225 is conditional. With no shake or explicit
// clear here, the two shifted plates blend onto the last presented pixels.
// Keep only the scene in this history, independent of the viewport and UI.
function up(frames:number):StageWipe {
  let history:CanvasRenderingContext2D|undefined, tick=0;
  return {
    paint(ctx,front,amount,back=ctx.canvas) {
      if (amount<=0) return;
      if (amount>=1) return ctx.drawImage(front,0,0);
      const target=Math.floor(amount*frames+1e-9);
      if (!history) {
        const canvas=document.createElement("canvas");
        canvas.width=width;
        canvas.height=height;
        history=canvas.getContext("2d",{alpha:false})!;
        // Replay the retained sliding frames up to the current script tick.
        canvas.addEventListener?.("contextrestored",()=>{tick=0;});
      }
      if (!tick || tick>target) {
        history.drawImage(back,0,0);
        tick=0;
      }
      // Apply each native tick once, even if rAF repeats or misses it.
      // 0x40BE4B and 0x40BF06 assign both plates the same vertex alpha.
      while (tick<target) {
        tick++;
        const alpha=Math.floor(255*tick/frames);
        const boundary=Math.floor(height*(256-alpha)**2/65536);
        history.globalAlpha=alpha/255;
        history.drawImage(back,0,boundary-height);
        history.drawImage(front,0,boundary);
      }
      history.globalAlpha=1;
      ctx.drawImage(history.canvas,0,0);
    },
  };
}

export function makeBuiltinWipe(code?:number,frames=30):StageWipe|undefined {
  return code===12 ? zoom : code===17 ? up(frames) : undefined;
}
