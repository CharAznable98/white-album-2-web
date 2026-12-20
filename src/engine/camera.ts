export interface Camera {
  x:number;
  y:number;
  zoom:number;
  paused?:boolean;
  // Remaining StopSZR ticks. Legacy saves with just paused keep their
  // old behaviour until an explicit release or a new plate.
  holdFrames?:number;
  pan?: { x:number; y:number; frames:number };
  scale?: { zoom:number; frames:number };
}

export const neutralCamera = ():Camera => ({ x:0, y:0, zoom:1 });

export function sampleCamera(camera:Camera, elapsedMs:number) {
  if (camera.paused) return {x:camera.x,y:camera.y,zoom:camera.zoom,moving:false};
  const frame = Math.max(0,elapsedMs)*.06;
  const fraction = (frames:number) => frames>0 ? Math.min(1,frame/frames) : 1;
  const pan = camera.pan ? fraction(camera.pan.frames) : 1;
  const scale = camera.scale ? fraction(camera.scale.frames) : 1;
  return {
    x:camera.pan ? camera.x + (camera.pan.x-camera.x)*pan : camera.x,
    y:camera.pan ? camera.y + (camera.pan.y-camera.y)*pan : camera.y,
    zoom:camera.scale ? camera.zoom + (camera.scale.zoom-camera.zoom)*scale : camera.zoom,
    moving:pan<1 || scale<1,
  };
}

// Render in the artwork's native pixels. A 1979px panorama can pan by 699px,
// so centering all assets into a 1280x720 box before moving would crop them.
export function cameraRect(input:{x:number;y:number;zoom:number}, width:number,height:number) {
  const w=width*input.zoom,h=height*input.zoom;
  function position(center:number,offset:number,total:number,view:number) {
    // S changes the source UV rectangle (0x40c483 -> 0x43a850).
    // Z scales the destination quad around (640,360) at 0x43bc37.
    // One source pixel of pan thus moves the displayed image by zoom.
    const raw=center-offset*input.zoom;
    return total >= view ? Math.max(view-total,Math.min(0,raw)) : raw;
  }
  return {
    x:position(width>1280 ? 0 : (1280-w)/2,input.x,w,1280),
    y:position(height>720 ? 0 : (720-h)/2,input.y,h,720),
    w,h,
  };
}

/** Rebase an in-flight pan/zoom onto the visible frame before saving it. */
export function cameraSnapshot(camera:Camera, ms:number):Camera {
  if (camera.paused) return structuredClone(camera);
  const {x,y,zoom}=sampleCamera(camera,ms);
  const current:Camera={x,y,zoom};
  const frames=Math.max(0,ms)*.06;
  for(const key of ["pan","scale"] as const) {
    const motion=camera[key];
    if (motion && motion.frames > frames)
      Object.assign(current,{[key]:{ ...motion,frames:motion.frames-frames }});
  }
  return current;
}
