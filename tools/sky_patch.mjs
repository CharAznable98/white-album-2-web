// Only the two opaque CATCH plates verified against both bak.pak archives
// by verify_interludes.py are eligible. Leave other editions untouched.
import {createHash} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {ffmpeg} from "./title_assets.mjs";

const base="assets/bgs/bak/b106002.png",sky="assets/bgs/bak/B980100.png";
const left=719,top=417,width=510,height=303;
const rgba=["-pix_fmt","rgba","-f","rawvideo"];
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const pathOf=bytes=>sky.slice(0,-4)+"-"+hash(bytes).slice(0,16)+".webp";
const valid=([a,b])=>hash(a)==="daf165d143730c50a18f830580e90fd13ce1b852c879571efafc5b98586465c4" &&
  hash(b)==="1d2d327081ca331ae7e5a318ac2acfb46ff72de0eeab97e449791f510a83b29a";
const originals=source=>Promise.all([base,sky].map(async path=>ffmpeg(await readFile(join(source,path)),rgba)));

// Check the deployed WebP as a browser would composite it. No fractional
// alpha, colour profile, extra frame or resizing is allowed.
async function exact([a,b],bytes) {
  if (bytes.length<25 || bytes.length>128*1024 || bytes.toString("ascii",0,4)!=="RIFF" ||
      bytes.readUInt32LE(4)+8!==bytes.length || bytes.toString("ascii",8,16)!=="WEBPVP8L" ||
      bytes[20]!==47) return false;
  const bits=bytes.readUInt32LE(21),size=bytes.readUInt32LE(16);
  if (20+size+(size&1)!==bytes.length || (bits>>>29)!==0 || (bits&16383)+1!==width ||
      ((bits>>>14)&16383)+1!==height) return false;
  const patch=await ffmpeg(bytes,rgba);
  if (patch.length!==width*height*4) return false;
  const result=Buffer.from(a);
  for (let i=0;i<width*height;i++) {
    if (patch[i*4+3]===0) continue;
    if (patch[i*4+3]!==255) return false;
    const pos=1280*(top+Math.floor(i/width))+left+i%width;
    result.writeUInt32LE(patch.readUInt32LE(i*4),4*pos);
  }
  return result.equals(b);
}

export async function buildSkyPatch(source,dest,plates) {
  if (!plates.includes(base) || !plates.includes(sky)) return;
  const pair=await originals(source);
  if (!valid(pair)) return;
  const [a,b]=pair;
  const pixels=Buffer.alloc(width*height*4);
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const pos=((y+top)*1280+left+x)*4;
    const color=b.readUInt32LE(pos);
    if (a.readUInt32LE(pos)!==color) pixels.writeUInt32LE(color,(y*width+x)*4);
  }
  const bytes=await ffmpeg(pixels,["-c:v","libwebp","-lossless","1",
    "-compression_level","6","-pix_fmt","bgra","-f","webp"],
    ["-f","rawvideo","-pix_fmt","rgba","-s",width+"x"+height]);
  if (!await exact(pair,bytes)) throw new Error("CATCH patch changed the sky");
  const path=pathOf(bytes);
  await writeFile(join(dest,path),bytes,{flag:"wx"});
  return path;
}

export async function verifySkyPatch(source,dest,path,plates) {
  if (!plates.includes(base) || !plates.includes(sky) ||
      !/^assets\/bgs\/bak\/B980100-[a-f0-9]{16}\.webp$/.test(path))
    throw new Error("Invalid CATCH patch index");
  const bytes=await readFile(join(dest,path));
  const pair=await originals(source);
  if (pathOf(bytes)!==path || !valid(pair) || !await exact(pair,bytes))
    throw new Error("Invalid CATCH patch bytes");
  return bytes.length;
}
