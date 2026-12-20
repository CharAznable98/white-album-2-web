// Optional production title variants. Keep the original PNGs and all URLs
// used by the game intact if the encoder or a pixel-exact conversion is absent.
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const stems = [
  ...["root","ic"].map(bank=>[bank,"assets/bgs/"+bank+"/T0000"]),
  ["logo","assets/bgs/root/T0010"],
];

async function optionalFile(path) {
  try {
    if (!(await lstat(path)).isFile()) throw new Error("Expected a regular file: " + path);
    return await readFile(path);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
}

export function ffmpeg(input, output, inputOptions=[]) {
  const bin = process.env.FFMPEG || "ffmpeg";
  return new Promise((resolve, reject) => {
    const child = execFile(bin, ["-nostdin", "-v", "error", "-xerror", ...inputOptions, "-i", "pipe:0", ...output, "pipe:1"],
      { encoding: "buffer", maxBuffer: 16 * 1024 * 1024, timeout: 30000, windowsHide: true },
      (error, bytes) => error ? reject(error) : resolve(bytes));
    child.stdin.on("error", error => {
      // If the decoder exits early, execFile reports its actual failure.
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin.end(input);
  });
}

// Decoded sample equality alone cannot guarantee identical browser colours
// when a source carries iCCP, gAMA, sRGB or other colour metadata. Only the
// original plain, single-frame, 8-bit grey/RGB/RGBA layouts are eligible.
function dimensions(png) {
  if (png.length < 45 || png.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
      png.readUInt32BE(8) !== 13 || png.toString("latin1", 12, 16) !== "IHDR" ||
      png[24] !== 8 || ![0, 2, 6].includes(png[25])) return;
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  for (let pos = 33; pos + 12 <= png.length;) {
    const type = png.toString("latin1", pos + 4, pos + 8);
    const size = png.readUInt32BE(pos);
    if (type === "IEND" && size === 0 && pos > 33 && pos + 12 === png.length) return { width, height };
    if (type !== "IDAT") return;
    pos += size + 12;
  }
}

export async function exact(png, webp, transparent=false) {
  const shape = dimensions(png);
  // Accept a single VP8L payload only. This also excludes animation, EXIF
  // rotation and ICC profiles that might change the rendered result.
  if (!shape || webp.length >= png.length || webp.length < 25 ||
      webp.toString("latin1", 0, 4) !== "RIFF" || webp.readUInt32LE(4) + 8 !== webp.length ||
      webp.toString("latin1", 8, 16) !== "WEBPVP8L" || webp[20] !== 0x2f) return false;
  const size = webp.readUInt32LE(16), bits = webp.readUInt32LE(21);
  if (20 + size + (size & 1) !== webp.length || (bits >>> 29) !== 0 ||
      (bits & 0x3fff) + 1 !== shape.width || ((bits >>> 14) & 0x3fff) + 1 !== shape.height) return false;
  const raw = ["-pix_fmt", "rgba", "-f", "rawvideo"];
  const [original, candidate] = await Promise.all([ffmpeg(png, raw), ffmpeg(webp, raw)]);
  if(original.length!==shape.width*shape.height*4 || candidate.length!==original.length) return false;
  if (original.equals(candidate)) return true;
  if (!transparent) return false;
  // A lossless encoder may discard hidden RGB only when both alphas
  // are zero. Require identical RGBA even for the faintest visible edge.
  for(let i=0;i<original.length;i+=4) {
    if (!original[i+3] && !candidate[i+3]) continue;
    if (original.readUInt32LE(i)!==candidate.readUInt32LE(i)) return false;
  }
  return true;
}

export async function encodeLossless(png,transparent=false) {
  if (!dimensions(png)) return;
  const webp=await ffmpeg(png, ["-c:v", "libwebp", "-lossless", "1", "-compression_level", "5",
    "-pix_fmt", "bgra", "-f", "webp"]);
  if (await exact(png, webp,transparent)) return webp;
}

const cutout=key=>key==="logo";
const previewArgs=["-vf","scale=320:-1:flags=lanczos","-c:v","libwebp","-quality","72","-f","webp"];

export async function buildTitleAssets(source, dest) {
  const variants = {};
  for (const [scope, stem] of stems) {
    const png = await optionalFile(join(source, stem + ".png"));
    if (!png) continue;
    let webp;
    try {
      webp = await encodeLossless(png,cutout(scope));
      if (!webp) continue;
    } catch (error) {
      if (error.code === "ENOENT") break;
      console.warn("Keeping original title PNG for " + scope, error.message);
      continue;
    }
    const path = stem + ".webp";
    const target = join(dest, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, webp, { flag: "wx" });
    variants[scope] = path;
    if (!cutout(scope)) {
      const preview=await ffmpeg(png,previewArgs);
      if (preview.length>0 && preview.length<=16*1024) {
        const key=stem+"-preview.webp";
        await writeFile(join(dest,key),preview,{flag:"wx"});
        variants[scope+"Preview"]=key;
      }
    }
  }
  return variants;
}

// Independently read the actual published bytes. A missing encoder may skip
// generation, but never makes an existing output pass verification.
export async function verifyTitleAssets(source, dest) {
  const variants = {};
  for (const [scope, stem] of stems) {
    const path = stem + ".webp";
    const webp = await optionalFile(join(dest, path));
    if (!webp) continue;
    const png = await readFile(join(source, stem + ".png"));
    if (!await exact(png, webp,cutout(scope))) throw new Error("Invalid lossless title variant: " + path);
    variants[scope] = path;
    if (!cutout(scope)) {
      const key=stem+"-preview.webp";
      const preview=await optionalFile(join(dest,key));
      if (preview) {
        if (preview.length>16*1024 || !preview.equals(await ffmpeg(png,previewArgs)))
          throw new Error("Invalid title preview: "+key);
        variants[scope+"Preview"]=key;
      }
    }
  }
  return variants;
}
