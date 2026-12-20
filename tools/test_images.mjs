/** Read-only audit. Run node tools/test_images.mjs [--details] from the project root. */
import { readdirSync, openSync, closeSync, readSync, readFileSync, fstatSync } from "node:fs";
import { assetScope, bgUrl, scriptScope, spriteUrl } from "../src/engine/manifest.ts";
import { maskName } from "../src/engine/transitions.ts";
import { interludeAssets } from "../src/engine/interludeScript.ts";
import { weatherSheets, rainSheet } from "../src/engine/weather.ts";

const data = key => JSON.parse(readFileSync("public/data/" + key + ".json","utf8"));
const m = data("manifest");
const ids = m.scripts.root.filter(scene => /^[1235]/.test(scene));
const counts = {}, curves = {}, archives = {}, interludes = {};
const fallback = [], crossScope = [], errors = [], requested = new Set(), indexed = new Set();
const detail = process.argv.includes("--details");
function count(map, key) { map[key] = (map[key] ?? 0) + 1; }

// Validate the full catalog once, including exact spelling on case-insensitive
// hosts. Read the PNG signature, dimensions and end marker, not entire textures.
const directories = new Map();
function checkPng(path) {
  const folder = path.slice(0,path.lastIndexOf("/"));
  const name = path.slice(folder.length+1);
  let fd;
  try {
    if (!directories.has(folder)) directories.set(folder,new Set(readdirSync(folder)));
    if (!directories.get(folder).has(name)) return "missing or case mismatch";
    fd = openSync(path,"r");
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(36);
    if (size < 45 || readSync(fd,buf,0,24,0)!==24 || readSync(fd,buf,24,12,size-12)!==12 ||
        buf.toString("hex",0,8)!=="89504e470d0a1a0a" || buf.toString("ascii",12,16)!=="IHDR" ||
        !buf.readUInt32BE(16) || !buf.readUInt32BE(20) ||
        buf.toString("hex",24)!=="0000000049454e44ae426082") return "invalid PNG header or end marker";
  } catch (error) { return error.code ?? "read failed"; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function reference(scene, at, kind, names) {
  count(counts,kind);
  const scope = assetScope(m,scene);
  const resolve = kind==="sprite" ? spriteUrl : bgUrl;
  const index = names.findIndex(name=>resolve(m,scope,name));
  if (index<0) {
    errors.push({scene,at,kind,names,reason:"unresolved image"});
    return;
  }
  const url = resolve(m,scope,names[index]);
  const path = decodeURIComponent(url);
  requested.add(path);
  const archive = path.split("/")[2];
  count(archives,scope+" → "+archive+" ("+kind+")");
  if (index>0) {
    const entry = {scene,at,kind,requested:names[0],used:names[index]};
    fallback.push(entry);
    errors.push({...entry,reason:"unexpected alternate image"});
  }
  const own = /^b\d+$/i.test(names[index]) ? (scope==="ic"?"ic_bak":"bak") : scope;
  if (archive!==own && archive!=="patch") crossScope.push({scene,at,kind,from:scope,path});
  if (/\/tv\d+\.png$/i.test(path)) errors.push({scene,at,path,reason:"gallery thumbnail on stage"});
}

for (const scene of ids) {
  const program = data("scenario/"+scene);
  // Walk both arms independently. A prior version propagated the lighting
  // from an arm which the player never visited into scenes 2009 and 3013.
  const pending=Object.values(program.entry).map(pc=>[pc,null]);
  const visited=new Set();
  while (pending.length) {
    let [pc,light]=pending.pop();
    for (;pc<program.ops.length;pc++) {
      const key=pc+"/"+light;
      if (visited.has(key)) break;
      visited.add(key);
      const op=program.ops[pc];
      for(const cue of [...(program.visuals?.[pc]??[]),op.rec]){
        if(cue?.ev==="tod") light=cue.v;
        if(light!=null && cue?.layer==="bak" && cue.stems && !cue.stems[0].endsWith(String(light)))
          errors.push({scene,pc,light,image:cue.stems[0],reason:"path lighting mismatch"});
      }
      if(op.t==="branch"){
        pending.push([op.to,light]);
        if(op.test===undefined) break;
      }
      if(["goto","return","end"].includes(op.t)) break;
    }
  }
  const scripts = ["cn","jp"].map(lang=>readFileSync(
    "public/data/scripts/"+scriptScope(m,scene,lang)+"/"+scene+".txt","utf8").split(","));
  const effect = (r,at) => {
    if (r?.ev==="weather" && r.set) {
      for (const name of weatherSheets(r.kind)) reference(scene,at,"weather",[name]);
      if(r.kind===0 && m.animations?.[rainSheet]?.frames?.length!==30)
        errors.push({scene,at,reason:"missing rain frames"});
    } else if (r?.ev==="overlay" && r.action==="show") {
      reference(scene,at,"overlay",[r.name]);
      if (r.atlas && !m.animations?.[r.name]?.frames?.length)
        errors.push({scene,at,reason:"missing animation frames",name:r.name});
    } else if (r?.ev==="img") {
      const mask = maskName(r.transition);
      if (mask) reference(scene,at,"mask",[mask]);
      if (r.stems) reference(scene,at,r.layer==="grp"?"cg":"backdrop",r.stems);
      if (r.alternateStems) reference(scene,at,"cgVariant",r.alternateStems);
      else count(counts,r.clear?"clear":"imageState");
    } else if (r?.ev==="spr") {
      if (r.show && r.file) reference(scene,at,"sprite",[r.file.replace(/\.tga$/i,"")]);
      else if (r.show) errors.push({scene,at,reason:"empty sprite"});
      else count(counts,"hide");
    }
  };
  for (const [i,op] of program.ops.entries()) {
    if (op.t==="effect") effect(op.rec,i);
    if (op.t!=="filter") continue;
    const keys = scripts.map(tokens=>tokens[op.token]?.replace(/\.amp$/i,"").toLowerCase());
    const [key] = keys;
    if (key===undefined || keys[1]!==key) errors.push({scene,at:i,keys,reason:"missing or inconsistent filter token"});
    if (!key) { count(counts,"filterOff"); continue; }
    count(curves,key);
    const lut = m.curves?.[key];
    if (!Array.isArray(lut) || ![256,768,1280].includes(lut.length) ||
        !lut.every(n=>Number.isInteger(n)&&n>=0&&n<=255)) errors.push({scene,at:i,key,reason:"invalid AMP lookup table"});
  }
  for (const [at,records] of Object.entries(program.visuals ?? {})) {
    for (const [i,rec] of records.entries()) effect(rec,at+".visuals."+i);
  }
  for (const [at,call] of Object.entries(program.interludes ?? {})) {
    count(interludes,call.script+"@"+call.label);
    if (call.script!=="catch") { count(counts,"timingOnlyInterlude"); continue; }
    // Same asset groups as InterludeLayer. catch2 and catch3 only yield time.
    for (const name of interludeAssets(call.label))
      reference(scene,at,"interlude",[name]);
  }
}

const physical = [];
for (const kind of ["bgs","sprites"]) {
  for (const [archive,names] of Object.entries(m[kind])) {
    for (const name of names) {
      const path = "assets/"+kind+"/"+archive+"/"+name+".png";
      if (indexed.has(path)) errors.push({path,reason:"duplicate catalog entry"});
      indexed.add(path);
      const reason = checkPng("public/"+path);
      if (reason) physical.push({path,reason,referenced:requested.has(path)});
    }
  }
}
for (const path of requested) if (!indexed.has(path)) errors.push({path,reason:"unindexed reference"});
if (ids.length!==182 || !(counts.sprite>=14000 && counts.backdrop>=3100 && counts.cg>=340 && counts.filterOff>0))
  errors.push({reason:"incomplete script coverage"});
console.log(JSON.stringify({
  scenes:ids.length,counts,curves,interludes,archives,alternateStems:fallback,
  crossArchiveReferences:crossScope.length,crossArchiveFiles:new Set(crossScope.map(r=>r.path)).size,
  indexedFiles:indexed.size,referencedFiles:requested.size,
  physicalErrors:physical.length,referencedPhysicalErrors:physical.filter(x=>x.referenced).length,
  resolutionErrors:errors.length,
},null,2));
if (detail) console.log(JSON.stringify({crossScope},null,2));
if (physical.length||errors.length) {
  const failures=[...errors,...physical];
  console.error(JSON.stringify(detail?failures:failures.slice(0,20),null,2));
  process.exitCode=1;
}
