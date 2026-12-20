// Run with node tools/python.mjs test_art_scope [GAME_DIR] [OUT_DIR].
// Emit only the assets selected by the production helpers for native comparison.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {assetScope,bgUrl,spriteUrl} from "../src/engine/manifest.ts";

const read=id=>JSON.parse(readFileSync(join(process.argv[2],"data",id+".json")));
const m=read("manifest"), rows=[];
for (const scene of m.scripts.root) {
  const scope=assetScope(m,scene),p=read("scenario/"+scene);
  for (const r of [...Object.values(p.visuals??{}).flat(),...p.ops.map(o=>o.rec)]) {
    if (r?.ev==="spr" && r.show) {
      const name=r.file.replace(/\.tga$/i,"");
      rows.push([scene,"char",name,spriteUrl(m,scope,name)]);
    }
    if (r?.ev==="img") for(const names of [r.stems,r.alternateStems]){
      if (names?.length) rows.push([scene,r.layer,names[0],bgUrl(m,scope,names[0])]);
    }
  }
}
// Optional impact report from a repair log (path, old hash, new hash).
// node tools/test_art_scope.mjs public --changes /path/to/log
if (process.argv[3]==="--changes") {
  const changed=new Set(readFileSync(process.argv[4],"utf8").trim().split(/\r?\n/)
    .map(line=>line.split(" ")[0].replace(/^public\//,"")));
  // Reconstruct the old IC-first lookup independently of the new helper.
  const previous=rows.map(([id,kind,name,path])=>{
    if (!m.scripts.ic.includes(id)) return path;
    const type=kind==="char"?"sprites":"bgs",bank=kind==="bak"?"ic_bak":"ic";
    const file=m[type][bank].find(n=>name.toLowerCase()===n.toLowerCase());
    return file ? "assets/"+type+"/"+bank+"/"+file+".png" : path;
  });
  const report=(label,select,paths=rows.map(r=>r[3]))=>{
    const ids=paths.map((_,i)=>i).filter(i=>select(paths[i],i));
    console.log(label,{calls:ids.length,scenes:new Set(ids.map(i=>rows[i][0])).size,
      files:new Set(ids.map(i=>paths[i])).size});
  };
  report("Before repair",p=>changed.has(p),previous);
  report("After repair",p=>changed.has(p));
  for(const kind of ["char","bak","grp"])
    report("Changed bank "+kind,(p,i)=>p!==previous[i] && rows[i][1]===kind);
  report("Changed bank or pixels",(p,i)=>p!==previous[i] || changed.has(p));
} else process.stdout.write(JSON.stringify(rows));
