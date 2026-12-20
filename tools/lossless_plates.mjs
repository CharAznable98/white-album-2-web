// Preserve the original chapter scenery and transition mask URLs for older
// players, saves, gallery unlocks and failed decodes.
import {readdir,readFile,writeFile,mkdir} from "node:fs/promises";
import {dirname,join} from "node:path";
import {encodeLossless,exact} from "./title_assets.mjs";

// The progressive fallback uses a 16:9 preview mapped onto this exact
// original rectangle. Never infer its camera geometry for a panorama.
const root="assets/bgs/root/";
const eligible=(path,png)=>png.length>=45 && png.readUInt32BE(16)===1280 && png.readUInt32BE(20)===720 &&
  png[24]===8 && (path.startsWith(root) ? png[25]===0 : [2,6].includes(png[25]));
const worthwhile=(path,png,webp)=>path.startsWith(root)
  ? webp.length<=png.length*0.90 && png.length-webp.length>=16*1024
  : webp.length<=png.length*0.85 && png.length-webp.length>=64*1024;
async function candidates(source,entries) {
  const paths=new Set(Object.values(entries).flat().filter(path=>
    /^assets\/bgs\/(?:ic_)?bak\/b\d+\.png$/.test(path)));
  // CATCH's second sky is never an entry plate. Preserve the archive's
  // uppercase B even on a case-insensitive build host.
  const sky="assets/bgs/bak/";
  try {
    const files=await readdir(join(source,sky),{withFileTypes:true});
    if (files.some(f=>f.isFile() && f.name==="B980100.png")) paths.add(sky+"B980100.png");
  } catch (error) {
    if (error.code!=="ENOENT") throw error;
  }
  // f0040 is a colour overlay. Its separate f0040_mask holds the wipe.
  try {
    for (const f of await readdir(join(source,root),{withFileTypes:true})) {
      if (f.isFile() && f.name!=="f0040.png" && /^f\d{4}(?:_mask)?\.png$/.test(f.name))
        paths.add(root+f.name);
    }
  } catch (error) {
    if (error.code!=="ENOENT") throw error;
  }
  return [...paths].sort();
}

async function visit(source,entries,processOne) {
  const paths=await candidates(source,entries);
  const iterator=paths.values();
  const originals=[];
  let sourceBytes=0,bytes=0;
  async function worker() {
    for(const path of iterator) {
      const result=await processOne(path,path.slice(0,-4)+".webp");
      if(!result) continue;
      originals.push(path);
      sourceBytes+=result.png.length;
      bytes+=result.webp.length;
    }
  }
  // Bound decoded frames and encoder processes even on large build hosts.
  await Promise.all([worker(),worker(),worker()]);
  return {originals:originals.sort(),sourceBytes,bytes};
}

export function buildPlates(source,dest,entries) {
  let unavailable=false;
  return visit(source,entries,async (path,physical)=>{
    if(unavailable) return;
    const png=await readFile(join(source,path));
    if(!eligible(path,png)) return;
    let webp;
    try { webp=await encodeLossless(png); }
    catch(error) {
      if(error.code!=="ENOENT" && !/Unknown encoder ['"]?libwebp/i.test(error.message)) throw error;
      unavailable=true;
      return;
    }
    if(!webp || !worthwhile(path,png,webp)) return;
    const target=join(dest,physical);
    await mkdir(dirname(target),{recursive:true});
    await writeFile(target,webp,{flag:"wx"});
    return {png,webp};
  });
}

// Derive the possible paths independently of the variant list, and decode
// the published bytes again. An omitted, swapped or extra file must fail.
export function verifyPlates(source,dest,entries,deployed) {
  return visit(source,entries,async (path,physical)=>{
    if(!deployed.delete(physical)) return;
    const [png,webp]=await Promise.all([readFile(join(source,path)),readFile(join(dest,physical))]);
    if(!eligible(path,png) || !worthwhile(path,png,webp) || !await exact(png,webp))
      throw new Error("Invalid lossless artwork "+physical);
    return {png,webp};
  });
}
