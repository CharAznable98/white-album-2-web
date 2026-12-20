/** Compare whole-script transfers and random entry costs using actual
 * encoded lengths. Repeated uses in different scenes are counted per run. */
import {readdirSync,statSync} from "node:fs";
import {join} from "node:path";
import {dialogueRuns,planGroups,voiceGroups} from "./voice_groups.mjs";
const directory=process.argv[2]??"public";
const runs=dialogueRuns(directory);
const banks=Object.keys(runs).map(scope=>{
  const folder=join(directory,"assets/audio/voice",scope);
  const sizes=readdirSync(folder).sort().map(name=>statSync(join(folder,name)).size);
  return {sizes,scope,paths:runs[scope]};
});
const results=[];
for(const mode of ["loose","four",128,192,224,256,320,384,"full run","production"]) {
  let files=0, requests=0, bytes=0, largest=0, cold=[];
  for(const {sizes,scope,paths} of banks) {
    const lengths=mode==="loose"?sizes.map(()=>1)
      :mode==="four"?planGroups([],sizes,Infinity,4)
      :mode==="full run"?planGroups(paths, sizes, Infinity,Infinity)
      :mode==="production"?voiceGroups(directory,scope,sizes)
      :planGroups(paths,sizes,mode*1024);
    let id=0;
    const entries=[];
    files+=lengths.length;
    for(const count of lengths) {
      const size=sizes.slice(id,id+count).reduce((n,s)=>n+s,count===1?0:12+count*4);
      const group={size};
      largest=Math.max(largest,size);
      for(let i=0;i<count;i++) entries[id++]=group;
    }
    for(const {start,end} of paths) {
      let last;
      for(let i=start;i<end;i++) {
        const group=entries[i];
        cold.push(group.size-sizes[i]);
        if(group!==last) {requests++; bytes+=group.size;}
        last=group;
      }
    }
  }
  cold.sort((a,b)=>a-b);
  results.push({mode,files,requests,MiB:(bytes/1048576).toFixed(2),
    medianExtraKiB:Math.round(cold[Math.floor(cold.length*.5)]/1024),
    p95ExtraKiB:Math.round(cold[Math.floor(cold.length*.95)]/1024),
    largestKiB:Math.ceil(largest/1024)});
}
console.table(results);
