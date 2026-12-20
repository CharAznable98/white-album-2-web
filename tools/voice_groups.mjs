/** File order follows the voice bank, but chapter jumps, reused clips
 * and branch targets can interrupt a run. Never join across those cuts. */
import {readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";

export function dialogueRuns(publicDir) {
  const dir=join(publicDir,"data/scenario");
  const runs={ic:[],root:[]};
  for (const file of readdirSync(dir).filter(f=>f.endsWith(".json")).sort()) {
    const scene=file.slice(0,-5);
    const {ops,entry,interludes}=JSON.parse(readFileSync(join(dir,file),"utf8"));
    const breaks=new Set([...Object.values(entry),...Object.keys(interludes??{}).map(Number)]);
    for (const op of ops) if (op.t==="branch") breaks.add(op.to);
    let run;
    for (const [pc,op] of ops.entries()) {
      if (breaks.has(pc) || ["branch","choice","call","goto","end","return","movie"].includes(op.t)) run=undefined;
      const clip=op.rec?.clip;
      if (!clip) continue;
      const match=/^(ic|root)\/v(\d{5})$/.exec(clip);
      if (!match) throw Error("Unknown clip in "+file+" at "+pc);
      const [,scope,key]=match, id=Number(key);
      if (!run || run.scope!==scope || run.end!==id) {
        run={scope,scene,start:id,end:id};
        runs[scope].push(run);
      }
      run.end++;
    }
  }
  return runs;
}

export function planGroups(runs,sizes,limit,maximum=16,entryLimit=limit) {
  const cuts=new Set();
  for (const {start,end} of runs) {
    if (end>sizes.length) throw Error("Missing voice "+(end-1));
    cuts.add(start);
    cuts.add(end);
  }
  const lengths=[];
  for(let i=0;i<sizes.length;) {
    const budget=cuts.has(i) ? entryLimit : limit;
    let n=1, bytes=16+sizes[i];
    while(n<maximum && i+n<sizes.length && !cuts.has(i+n)) {
      const next=bytes+4+sizes[i+n];
      if(next>budget) break;
      bytes=next;
      n++;
    }
    lengths.push(n);
    i+=n;
  }
  return lengths;
}

export function voiceGroups(publicDir,scope,sizes) {
  // Keep scene entry and branch resumption lighter than steady reading.
  return planGroups(dialogueRuns(publicDir)[scope],sizes,192*1024,16,128*1024);
}
