// Optional, full-size intermediate frames. The stage still resolves the
// original PNG key and finishes with its pixel-identical lossless WebP.
import {execFile} from "node:child_process";
import {mkdir,mkdtemp,readFile,rm,stat,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {promisify} from "node:util";
import {ffmpeg} from "./title_assets.mjs";

const run=promisify(execFile);
const physical=path=>path.replace("assets/bgs/","assets/entry-previews/").replace(/\.png$/,".avif");
const limit=40*1024;

function candidates(manifest) {
  if (manifest.savePreviews!==true) return [];
  const entries=new Set(Object.values(manifest.entryPlates??{}).flat());
  return (manifest.losslessPlates??[]).filter(path=>
    /^assets\/bgs\/(?:ic_)?bak\/b\d+\.png$/.test(path) && entries.has(path));
}

async function encode(source,dest,path,temp) {
  const webp=join(dest,path.slice(0,-4)+".webp");
  const {size}=await stat(webp);
  // Even 384 KiB takes over two seconds at 180 kB/s before contention.
  if (size<384*1024) return;
  const input=join(source,path),png=await readFile(input);
  if (png.length<45 || png.readUInt32BE(16)!==1280 || png.readUInt32BE(20)!==720 ||
      png[24]!==8 || ![2,6].includes(png[25])) return;
  // losslessPlates already excludes ancillary PNG chunks (including
  // tRNS). Only explicit RGBA sources need an additional opacity check.
  if (png[25]===6) {
    const pixels=await ffmpeg(png,["-pix_fmt","rgba","-f","rawvideo"]);
    if (pixels.length!==1280*720*4) return;
    for(let i=3;i<pixels.length;i+=4) if(pixels[i]!==255) return;
  }
  const thumb=path.replace("assets/bgs/","assets/save-previews/").replace(/\.png$/,".webp");
  if (!(await stat(join(dest,thumb))).isFile()) throw new Error("Missing save preview "+thumb);
  // Encode once. Give the busiest plates a tighter budget up front and
  // skip oversized results instead of running a quality search per image.
  const crf=size>=1152*1024 ? "49" : size>=768*1024 ? "44" : size>=512*1024 ? "34" : "20";
  const bin=process.env.FFMPEG || "ffmpeg";
  await run(bin,["-nostdin","-v","error","-xerror","-y","-i",input,
    "-c:v","libaom-av1","-still-picture","1","-threads","1","-cpu-used","5",
    "-crf",crf,"-pix_fmt","yuv420p","-f","avif",temp],{windowsHide:true,timeout:30000});
  const bytes=await readFile(temp);
  if (bytes.length>limit) return;
  if (bytes.length<32 || bytes.toString("latin1",4,12)!=="ftypavif")
    throw new Error("Invalid AVIF output "+path);
  return bytes;
}

async function visit(source,dest,paths,consume) {
  const originals=[];
  let bytes=0;
  if (!paths.length) return {originals,bytes};
  // The AVIF muxer requires a seekable file. A private scratch file per
  // worker also keeps the deployment tree free of rejected encodes.
  const scratch=await mkdtemp(join(tmpdir(),"wa2-entry-"));
  const iterator=paths.values();
  async function worker(id) {
    const temp=join(scratch,id+".avif");
    for (const path of iterator) {
      const frame=await encode(source,dest,path,temp);
      if (!frame) continue;
      await consume(physical(path),frame);
      bytes+=frame.length;
      originals.push(path);
    }
  }
  try {
    const results=await Promise.allSettled([worker(0),worker(1),worker(2)]);
    for (const result of results) if (result.status==="rejected") throw result.reason;
  } finally {
    await rm(scratch,{recursive:true,force:true});
  }
  return {originals:originals.sort(),bytes};
}

export async function buildEntryPreviews(source,dest,manifest) {
  try {
    return await visit(source,dest,candidates(manifest),async(path,frame)=>{
      const target=join(dest,path);
      await mkdir(dirname(target),{recursive:true});
      await writeFile(target,frame,{flag:"wx"});
    });
  } catch(error) {
    if ((error.code==="ENOENT" && error.syscall?.startsWith("spawn")) ||
        /Unknown encoder ['"]?libaom-av1|Requested output format ['"]?avif|avif.*not a suitable output format/i.test(error.message))
      return {originals:[],bytes:0};
    throw error;
  }
}

export async function verifyEntryPreviews(source,dest,manifest,deployed) {
  const paths=manifest.entryPreviews;
  if (paths===undefined) return {count:0,bytes:0};
  const allowed=new Set(candidates(manifest));
  if (!Array.isArray(paths) || !paths.length ||
      paths.some((path,i)=>!allowed.has(path) || (i>0 && path<=paths[i-1])))
    throw new Error("Invalid entry preview index");
  // Re-derive the bytes from the original plate. A correct AVIF header or
  // dimensions alone cannot detect an accidental swap between two scenes.
  const result=await visit(source,dest,paths,async(path,expected)=>{
    if (!deployed.delete(path) || !expected.equals(await readFile(join(dest,path))))
      throw new Error("Wrong entry preview "+path);
  });
  if (result.originals.length!==paths.length) throw new Error("Ineligible entry preview");
  return {count:paths.length,bytes:result.bytes};
}
