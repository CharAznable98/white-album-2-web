/** Refuse to ship a program/text mix the browser would reject mid-route. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const root=new URL("../public/data/",import.meta.url);
const m=JSON.parse(readFileSync(new URL("manifest.json",root)));
const paths=Object.entries(m.scripts).flatMap(([scope,ids])=>ids.map(id=>"scripts/"+scope+"/"+id+".txt"));
paths.push(...m.scripts.root.map(id=>"scenario/"+id+".json"));
const failed=[];
for (const path of paths) {
  const data=readFileSync(new URL(path,root));
  if (m.integrity?.[path]!=="sha256-"+createHash("sha256").update(data).digest("base64")) failed.push(path);
}
assert.deepEqual(failed,[],"数据和清单版本不符，请检查后重新执行 npm run recompile。涉及 "+failed.slice(0,5).join(", "));
assert.equal(new Set(paths).size,Object.keys(m.integrity).length);
console.log("Verified SHA-256 for",paths.length,"text and program files");
