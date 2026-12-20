import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {join} from "node:path";

// A local save can be opened while its caller is offline. Include only
// verified return sites in the app bundle, never a second copy of the story.
export function returnSites(data) {
  const manifest=JSON.parse(readFileSync(join(data,"manifest.json")));
  const sites={};
  for (const scene of manifest.scripts.root) {
    if(!/^[1235]\d{3}(?:_\d+)*$/.test(scene))continue;
    const key="scenario/"+scene+".json";
    const bytes=readFileSync(join(data,key));
    const digest="sha256-"+createHash("sha256").update(bytes).digest("base64");
    if(digest!==manifest.integrity[key])throw Error("Scenario digest mismatch: "+scene);
    const {ops}=JSON.parse(bytes);
    for(const [pc,op] of ops.entries()) {
      if (op.t!=="call")continue;
      (sites[op.scene]??=[]).push({scene,idx:pc+1,label:op.label});
    }
  }
  return sites;
}
