/** Scene and message offsets, in the original 1280 × 720 coordinate space.
 * Timings and direction tables come from the supplied WA2 clients' shake
 * updater at 0x40C740. The updater runs before the scene is composed.
 */
type Point=[number,number];
const directions:Point[]=[
  [0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1],[1,0],[1,1],
];

// Signed fixed-point sine at 0x4A5B28. Generate, don't ship a client table.
const sine=Int16Array.from({length:256},(_,i)=>4096*Math.sin(i*Math.PI/128));

/** 0x40CD1D changes heading on alternate ticks and rejects the previous
 * heading. Reconstruct from the cue's seed so dropped or duplicate animation
 * frames never change the trajectory. The native RNG and its alternating
 * phase are global. The web version starts a fresh sequence per shake.
 */
function randomDirection(direction:number,frame:number,seed:number) {
  let state=seed;
  for(let i=1;i<=frame;i+=2){
    let next:number;
    do {
      state=(Math.imul(state,214013)+2531011)>>>0;
      next=(state>>>16)&7;
    } while(next===direction);
    direction=next;
  }
  return direction;
}

/** flags 0 = scene, 256 = message window, 512 = both. A caller drawing
 * both layers can sample once and route the resulting point itself.
 */
export function shakeOffset(type:number,direction:number,strength:number,frames:number,
    elapsed:number,amount=32,flags=0,seed=1,layer:"stage"|"message"|"any"="any"):Point {
  if ((layer==="stage" && flags===256) || (layer==="message" && flags===0)) return [0,0];
  // The counter increments before the first sample and resets when it
  // reaches the requested duration. All 85 story calls have finite length.
  const frame=1+Math.floor(elapsed*60/1000+1e-9);
  if (frame<1 || frame>=frames || !Number.isFinite(frame)) return [0,0];
  let distance=strength;
  if (type===0) {
    // 0x40C805: phase in eighths of a table step per tick. The client
    // truncates the signed displacement before applying the linear decay.
    const phase=Math.trunc(amount*frame/8)&255;
    const pixels=Math.trunc(sine[phase]*strength/4096);
    distance=Math.trunc(pixels*(frames-frame)/frames);
  } else if (type===1) {
    // 0x40CA80: square wave. Neither amplitude nor period uses amount.
    if ((frame&7)<4) distance=-distance;
  } else if (type===9) {
    // Diagonals use full displacement on each axis.
    direction=randomDirection(direction,frame,seed);
  } else return [0,0];
  const heading=directions[direction];
  if (!heading || !distance) return [0,0];
  return [heading[0]*distance || 0,heading[1]*distance || 0];
}
