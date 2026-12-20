// Save slots are at most 90 CSS pixels wide. These derivatives are for the
// library only. Keep every original plate at its existing stage URL.
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {ffmpeg} from "./title_assets.mjs";

const batchSize=24;
const encode=["-vf","scale=288:162:flags=lanczos","-c:v","libwebp","-q:v","86","-f","image2pipe"];

async function* batches(source,manifest) {
  const paths=[];
  for(const bank of ["bak","ic_bak"]) {
    for(const stem of manifest.bgs?.[bank]??[]) {
      if(/^b\d+$/i.test(stem)) paths.push(bank+"/"+stem);
    }
  }
  // Use isolated, bounded pipes, with no temporary source tree or glob order.
  for(let offset=0;offset<paths.length;offset+=batchSize) {
    const names=paths.slice(offset,offset+batchSize);
    const inputs=await Promise.all(names.map(name=>readFile(join(source,"assets/bgs",name+".png"))));
    const bytes=await ffmpeg(Buffer.concat(inputs),encode);
    let pos=0;
    for(const name of names) {
      if(bytes.toString("ascii",pos,pos+4)!=="RIFF" || bytes.toString("ascii",pos+8,pos+12)!=="WEBP")
        throw new Error("Missing preview frame "+name);
      const end=pos+8+bytes.readUInt32LE(pos+4);
      if(end>bytes.length || end-pos>128*1024) throw new Error("Invalid preview size "+name);
      yield {path:"assets/save-previews/"+name+".webp",bytes:bytes.subarray(pos,end)};
      pos=end;
    }
    if(pos!==bytes.length) throw new Error("Unexpected preview frame count");
  }
}

export async function buildSavePreviews(source,dest,manifest) {
  let count=0,bytes=0;
  try {
    for await(const item of batches(source,manifest)) {
      const target=join(dest,item.path);
      await mkdir(dirname(target),{recursive:true});
      await writeFile(target,item.bytes,{flag:"wx"});
      count++;
      bytes+=item.bytes.length;
    }
  } catch(error) {
    // A build without FFmpeg or its WebP encoder can use PNGs. Never
    // advertise a partial index or hide a missing original.
    if(!count && (error.syscall?.startsWith("spawn") && error.code==="ENOENT" ||
        /Unknown encoder ['"]?libwebp/i.test(error.message))) return {};
    throw error;
  }
  return {count,bytes};
}

export async function verifySavePreviews(source,dest,manifest,deployed) {
  let count=0,bytes=0;
  for await(const item of batches(source,manifest)) {
    if(!deployed.delete(item.path) || !item.bytes.equals(await readFile(join(dest,item.path))))
      throw new Error("Wrong save preview "+item.path);
    count++;
    bytes+=item.bytes.length;
  }
  if(!count) throw new Error("Advertised an empty save preview set");
  return {count,bytes};
}
