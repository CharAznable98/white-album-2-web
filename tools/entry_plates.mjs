// Derived from the exact program files used for SRI. Only a single,
// unconditional opening plate per entry, never a predicted player choice.
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {castAfterDialogue,entryPlate,entryKey} from "../src/engine/lookahead.ts";
import {Runner} from "../src/engine/runner.ts";
import {newRoute} from "../src/engine/flow.ts";

export async function indexPlates(source,manifest,afterDialogue) {
  const index={};
  for(const key of Object.keys(manifest.integrity??{}).sort()) {
    const scene=/^scenario\/([1235]\d{3}(?:_\d+)*)\.json$/.exec(key)?.[1];
    if(!scene) continue;
    const bytes=await readFile(join(source,"data",key));
    if("sha256-"+createHash("sha256").update(bytes).digest("base64")!==manifest.integrity[key])
      throw new Error("Unverified scenario: "+scene);
    const program=JSON.parse(bytes);
    // Keep the cast following an opening blackout separate from the
    // actual chapter entry. A destination must never point past a line.
    if (afterDialogue) {
      const runner=new Runner();
      runner.load(scene,"",program,newRoute());
      for (const [i,op] of program.ops.entries()) {
        if (op.t!=="line") continue;
        runner.idx=i;
        const sceneCast=castAfterDialogue(manifest,runner);
        if (sceneCast) afterDialogue.add(sceneCast.urls.at(-1));
      }
    }
    for(const label of Object.keys(program.entry).map(Number)) {
      const dest={scene,label};
      const normal=entryPlate(manifest,dest,program)??null;
      const reduced=entryPlate(manifest,dest,program,true)??null;
      if(normal || reduced) index[entryKey(dest)]=normal===reduced ? normal : [normal,reduced];
    }
  }
  return index;
}
