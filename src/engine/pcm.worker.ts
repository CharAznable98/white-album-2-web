import { restoreWave } from "./pcm.ts";

self.onmessage=({data:{id,raw}})=>{
  try {
    const wav=restoreWave(raw);
    self.postMessage({id,wav},{transfer:[wav]});
  } catch { self.postMessage({id}); }
};
