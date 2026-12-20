/** Independent, read-only comparison of a Pages build against its unbundled sources.
 * Usage: node tools/verify_pages.mjs [dist-directory] [public-directory]
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { inflateSync } from "node:zlib";
import { previousScripts } from "./script_editions.mjs";
import { verifyTitleAssets } from "./title_assets.mjs";
import { legacyPcm } from "./pcm_streams.mjs";
import { indexPlates } from "./entry_plates.mjs";
import { verifyPlates } from "./lossless_plates.mjs";
import { verifySkyPatch } from "./sky_patch.mjs";
import { verifySavePreviews } from "./save_previews.mjs";
import { verifyEntryPreviews } from "./entry_previews.mjs";
import { indexMusicStarts } from "./music_starts.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(process.argv[2] ?? join(root, "dist"));
const source = resolve(process.argv[3] ?? join(root, "public"));
const manifestPath = "data/manifest.json";
const voiceDir = "assets/audio/voice/";
const audioDir = "assets/audio/";
const track = /^(bgm|se)\/(ic|root)\/\1[0-9]{5}\.ogg$/;
const physicalAudio = new Map();
const maxPack = 384 * 1024;
const maxFile = 20 * 1024 * 1024;
const pad = id => String(id).padStart(5, "0");

// A case-sensitive listing matters even on a Windows build host. A typo
// in case would work locally but not on the deployment host.
async function inventory(base, dir = "", files = new Set()) {
  for (const entry of await readdir(join(base, dir), { withFileTypes: true })) {
    const path = dir + entry.name;
    if (entry.isDirectory()) await inventory(base, path + "/", files);
    else {
      assert(entry.isFile(), "Not a regular file: " + path);
      files.add(path);
    }
  }
  return files;
}

async function sizeOf(file) {
  const { size } = await stat(file);
  assert(size <= maxFile, "File exceeds 20 MiB: " + file);
  return size;
}

async function readExactly(handle, buf, length, path) {
  for (let i = 0; i < length;) {
    const { bytesRead } = await handle.read(buf, i, length - i);
    assert(bytesRead, "Truncated file: " + path);
    i += bytesRead;
  }
  return buf.subarray(0, length);
}

async function recordAudio(path, kind, hash) {
  const key = kind + "/" + hash.digest("hex");
  const matches = physicalAudio.get(key) ?? [];
  for (const other of matches) {
    assert(!(await readFile(join(source, path))).equals(await readFile(join(source, other))),
      "Redundant physical audio: " + path + " and " + other);
  }
  matches.push(path);
  physicalAudio.set(key, matches);
}

// Independent WA2P/WA2L reader. Accept only complete zlib streams and prove the
// wrapper's sample geometry against the original, unfiltered RIFF chunks.
function restoreEffect(file, path, block=false) {
  const linear=block && file.toString("latin1",0,4)==="WA2L";
  assert(file.length > 20 && (linear || file.toString("latin1", 0, 4) === "WA2P"), "Invalid PCM header: " + path);
  const size = file.readUInt32LE(4), start = file.readUInt32LE(8);
  const frames = file.readUInt32LE(12), channels = file.readUInt32LE(16);
  const length = frames * channels * 2;
  assert(size > file.length && size <= maxFile && start >= 44 && start + length <= size &&
    frames > 0 && (channels === 1 || channels === 2), "Invalid WA2P geometry: " + path);
  if (linear) assert(start===44 && frames>16 && frames<36000 && size===start+length,"Invalid LPC span: "+path);
  const span=size+(linear ? 33*channels : 0);
  const { buffer: raw, engine } = inflateSync(file.subarray(20), { info: true, maxOutputLength: span });
  assert(engine.bytesWritten === file.length - 20 && raw.length === span, "Invalid PCM length: " + path);
  assert(raw.toString("latin1", 0, 4) === "RIFF" && raw.toString("latin1", 8, 12) === "WAVE", path);
  let fmt = false, pos = 12;
  for (; pos + 8 < start;) {
    const id = raw.toString("latin1", pos, pos + 4);
    const n = raw.readUInt32LE(pos + 4);
    assert(id !== "data" && pos + 8 + n <= start - 8, "Bad WAV chunk: " + path);
    if (id === "fmt ") {
      assert(!fmt && n >= 16 && raw.readUInt16LE(pos + 8) === 1 &&
        raw.readUInt16LE(pos + 10) === channels && raw.readUInt16LE(pos + 20) === channels * 2 &&
        raw.readUInt16LE(pos + 22) === 16, "Invalid PCM16 header: " + path);
      fmt = true;
    }
    pos += 8 + n + (n & 1);
  }
  assert(fmt && pos + 8 === start && raw.toString("latin1", pos, pos + 4) === "data" &&
    raw.readUInt32LE(pos + 4) === length, "Mismatched WAV data span: " + path);
  // Preserve the header, trailing chunks and any nonstandard RIFF size.
  const planes = Buffer.from(raw.subarray(start, start + length));
  for (let c = 0; c < channels; c++) {
    if (linear) {
      const meta=size+c*33;
      assert(raw[meta]<=15,"Invalid LPC shift: "+path);
      const divisor=2**raw[meta];
      const taps=Array.from({length:16},(_,k)=>raw.readInt16LE(meta+1+2*k));
      for(let i=0;i<frames;i++) {
        const p=c*frames*2+i, z=planes[p]+256*planes[p+frames];
        const offset=start+2*(i*channels+c);
        let value=0;
        for(let j=1;j<=Math.min(i,16);j++)
          value+=taps[j-1]*raw.readInt16LE(offset-2*j*channels);
        const error=(z%2 ? -(z+1)/2 : z/2);
        raw.writeUInt16LE((Math.floor(value/divisor+.5)+error)&65535,offset);
      }
      continue;
    }
    let previous = 0, delta = 0;
    for (let i = 0; i < frames; i++) {
      const p = 2 * frames * c + i;
      const z = planes[p] + 256 * planes[p + frames];
      delta = (delta + ((z >>> 1) ^ -(z & 1))) & 65535;
      previous = (previous + delta) & 65535;
      const offset = start + 2 * (channels * i + c);
      const left = c ? raw.readUInt16LE(offset - 2) : 0;
      raw.writeUInt16LE((left + previous) & 65535, offset);
    }
  }
  return raw.subarray(0,size);
}

// The complete WAV has already been proven byte-identical to every logical
// source. Derive the stream's chunk boundaries independently from its PCM.
async function compareStream(path,wav,spec) {
  const legacy=legacyPcm(path.slice("assets/audio/".length),wav);
  assert.deepEqual(spec.legacy,legacy,"Invalid legacy PCM hashes: "+path);
  assert.deepEqual(Object.keys(spec).sort(),["blocks","channels","frames",...(legacy ? ["legacy"] : []),"path","rate"]);
  assert(typeof spec.path==="string" && /^assets\/audio\/se\/root\/se\d{5}-[0-9a-f]{16}\.bin$/.test(spec.path) &&
    spec.path.startsWith(path.slice(0,-4)+"-"),"Unexpected PCM stream path: "+path);
  const size=await sizeOf(join(output,spec.path));
  const packed=await readFile(join(output,spec.path));
  const revision=createHash("sha256").update(packed).digest("hex").slice(0,16);
  assert.equal(spec.path,path.slice(0,-4)+"-"+revision+".bin","Wrong stream revision: "+path);
  const rate=wav.readUInt32LE(24),channels=wav.readUInt16LE(22),stride=channels*2,frames=wav.readUInt32LE(40)/stride;
  assert([1,2].includes(channels) && wav.readUInt32LE(16)===16 && [44100,48000].includes(rate) &&
    wav.readUInt32LE(28)===rate*stride && wav.toString("latin1",36,40)==="data" &&
    Number.isSafeInteger(frames) && frames>0 && 44+frames*stride<=wav.length,"Bad PCM source: "+path);
  assert.deepEqual([spec.channels,spec.rate,spec.frames],[channels,rate,frames],"Wrong stream geometry: "+path);
  const count=Math.max(1,Math.round(2*frames/rate));
  assert(Array.isArray(spec.blocks) && spec.blocks.length===count,"Wrong stream block count: "+path);
  let cursor=0,samples=0;
  for (const [i,entry] of spec.blocks.entries()) {
    const label=path+" block "+i;
    assert(Array.isArray(entry) && entry.length===3,"Invalid stream entry: "+label);
    const [length,n,hash]=entry;
    assert.equal(n,i===count-1 ? frames-samples : rate/2,"Wrong frame count: "+label);
    assert(Number.isSafeInteger(length) && length>20 && cursor+length<=size,"Invalid block length: "+label);
    const part=packed.subarray(cursor,cursor+length);
    assert.equal(hash,createHash("sha256").update(part).digest("base64"),"Wrong SHA-256: "+label);
    assert(part.readUInt32LE(4)===44+stride*n && part.readUInt32LE(8)===44 &&
      part.readUInt32LE(12)===n && part.readUInt32LE(16)===channels,"Wrong block geometry: "+label);
    const raw=restoreEffect(part,label,true);
    assert(raw.readUInt32LE(4)===raw.length-8 && raw.subarray(8,40).equals(wav.subarray(8,40)) &&
      raw.readUInt32LE(40)===n*stride,"Noncanonical block WAV: "+label);
    assert(raw.subarray(44).equals(wav.subarray(44+samples*stride,44+(samples+n)*stride)),
      "PCM bytes or block order changed: "+label);
    cursor+=length;
    samples+=n;
  }
  assert.equal(samples,frames,"Missing PCM frames: "+path);
  assert.equal(cursor,size,"Unclaimed stream bytes: "+path);
  totals.streamFiles++;
  totals.streamBlocks+=count;
  totals.streamBytes+=size;
  totals.outputBytes+=size;
}

async function compareEffect(path, { physical, aliases }, scratch) {
  const encoded = await sizeOf(join(output, physical));
  const wav = restoreEffect(await readFile(join(output, physical)), physical);
  for (const original of [path, ...aliases]) {
    const handle = await open(join(source, original));
    try {
      assert.equal((await handle.stat()).size, wav.length, "WAV length mismatch: " + original);
      for (let p = 0; p < wav.length; p += scratch.length) {
        const src = await readExactly(handle, scratch, Math.min(scratch.length, wav.length - p), original);
        assert(src.equals(wav.subarray(p, p + src.length)), "WAV byte mismatch: " + original);
      }
    } finally { await handle.close(); }
  }
  const key=path.slice(audioDir.length);
  if (Object.hasOwn(pcmStreams,key)) await compareStream(path,wav,pcmStreams[key]);
  await recordAudio(path, "se", createHash("sha256").update(wav));
  totals.aliases += aliases.length;
  totals.savedBytes += aliases.length * wav.length;
  totals.pcmEffects++;
  totals.pcmSavedBytes += wav.length - encoded;
  totals.staticFiles++;
  totals.staticBytes += wav.length;
  totals.sourceBytes += (1 + aliases.length) * wav.length;
  totals.outputBytes += encoded;
}

// Reuse two fixed-size buffers per worker, including for multi-MiB films.
async function compareFile(path, a, b, target, digests) {
  const deployed = join(output, target ?? path);
  const kind = !target && path.startsWith(audioDir) && track.exec(path.slice(audioDir.length))?.[1];
  const hash = (kind || digests) && createHash("sha256");
  const size = await sizeOf(deployed);
  const original = await open(join(source, path));
  try {
    assert.equal((await original.stat()).size, size, "File length mismatch: " + path);
    const copy = await open(deployed);
    try {
      for (let pos = 0; pos < size; pos += a.length) {
        const n = Math.min(size - pos, a.length);
        const src = await readExactly(original, a, n, path);
        const dst = await readExactly(copy, b, n, path);
        assert(src.equals(dst), "Byte mismatch at block " + pos + " of " + path);
        if (hash) hash.update(src);
      }
    } finally { await copy.close(); }
  } finally { await original.close(); }
  if (digests) digests.push(hash.digest());
  else if (hash) await recordAudio(path, kind, hash);
  return size;
}

async function comparePack({ path, clips, first, digests }, a, b) {
  const file = join(output, path);
  const size = await sizeOf(file);
  const header = 12 + 4 * clips.length;
  assert(size > header && size <= maxPack, "Invalid package size: " + path);
  const pack = await open(file);
  try { await readExactly(pack, a, size, path); }
  finally { await pack.close(); }
  assert(a.subarray(0, 4).equals(Buffer.from("WA2V")), "Invalid signature: " + path);
  assert.equal(a.readUInt32LE(4), first, "Wrong base ID: " + path);
  assert.equal(a.readUInt32LE(8), header, "Wrong offset table length: " + path);
  let start = header;
  for (const [i, clip] of clips.entries()) {
    const end = a.readUInt32LE(12 + 4 * i);
    assert(start < end && end <= size, "Invalid voice range: " + clip);
    const original = await open(join(source, clip));
    try {
      assert.equal((await original.stat()).size, end - start, "Voice length mismatch: " + clip);
      const bytes = await readExactly(original, b, end - start, clip);
      assert(bytes.equals(a.subarray(start, end)), "Voice changed: " + clip + " in " + path);
      digests.push(createHash("sha256").update(bytes).digest());
    } finally { await original.close(); }
    start = end;
  }
  assert.equal(start, size, "Unreferenced bytes at end of " + path);
  return size;
}

// Independently locate the first complete pages at 36 and 64 seconds.
// Read the deployed Ogg, never trusting a catalog byte offset or checksum.
// The main index comparison also checks page continuity and CRCs.
async function verifyMusicResumes(path,start,total) {
  const expected=[];
  if (total>1_000_000) {
    const raw=await readFile(join(output,path));
    const rate=raw.readUInt32LE(40);
    let end=0;
    for (const lead of (start.lead===20 ? [8,32,60] : [32,60])) {
      const threshold=BigInt((lead+4)*rate);
      while (end+27<=raw.length) {
        const page=end;
        assert.equal(raw.toString("latin1",page,page+4),"OggS",path);
        const header=page+27;
        const lacing=raw.subarray(header,header+raw[page+26]);
        end=header+lacing.length+lacing.reduce((sum,n)=>sum+n,0);
        if (end>1536*1024 || end*5>total*4) break;
        if (raw.readBigInt64LE(page+6)>=threshold) {
          const sha256=createHash("sha256").update(raw.subarray(0,end)).digest("base64");
          if (lead===8) assert.deepEqual(start.quick,{bytes:end,sha256},"Incorrect quick cut: "+path);
          else expected.push({lead,bytes:end,sha256});
          break;
        }
        if (raw[page+5]&4) break;
      }
      if (lead!==8 && expected.at(-1)?.lead!==lead) break;
    }
  }
  assert.deepEqual(start.resumes,expected.length ? expected : undefined,"Incorrect music resumes: "+path);
  return expected.length;
}

// Reconstruct membership from the case-sensitive inventory, not from paths
// supplied by the index. A correctly re-signed but incomplete file must fail.
async function checkMediaIndexes(paths,indexes) {
  const expected=new Map();
  for (const path of paths) {
    if (/^assets\/[^/]+\.(?:js|css)$/.test(path) || path.startsWith(voiceDir) && path.endsWith(".bin")) continue;
    const parts=path.split("/");
    const title=parts.length===4 && parts[1]==="bgs" && ["ic","root","patch"].includes(parts[2]) &&
      /^(?:T\d+|weather)\.(?:png|webp)$/.test(parts[3]);
    const section=title ? "title" : path.startsWith(audioDir) ? parts[2] : parts[1];
    if (!expected.has(section)) expected.set(section,new Map());
    expected.get(section).set(parts.map(encodeURIComponent).join("/"),path);
  }
  assert.deepEqual(Object.keys(indexes).sort(),[...expected.keys()].sort(),"Wrong media index categories");
  let count=0;
  for (const [section,files] of expected) {
    const id=indexes[section];
    const bytes=await readFile(join(output,"data/media-"+id+".json"));
    assert.equal(createHash("sha256").update(bytes).digest("hex"),id,"Wrong media index SHA-256: "+section);
    const table=JSON.parse(bytes);
    assert(table && typeof table==="object" && !Array.isArray(table) &&
      Buffer.from(JSON.stringify(table)).equals(bytes),"Invalid media table: "+section);
    const keys=[...files.keys()].sort();
    assert(isDeepStrictEqual(Object.keys(table),keys),"Wrong media index paths: "+section);
    const pending=keys.values();
    async function compare() {
      for (const key of pending) {
        const body=await readFile(join(output,files.get(key)));
        assert.equal(createHash("sha256").update(body).digest("base64"),table[key],"Wrong media digest: "+key);
      }
    }
    await Promise.all(Array.from({length:4},compare));
    count+=files.size;
  }
  return count;
}

const originals = await inventory(source);
const deployed = await inventory(output);
const mediaFiles=[...deployed].filter(path=>path.startsWith("assets/"));
assert(deployed.size <= 20000, "Pages deployment exceeds 20,000 files");
assert(![...originals].some(path=>/^data\/(?:manifest-.*|media-[a-f0-9]{64})\.json$/i.test(path)),
  "Release catalogs must not be copied from public");
const totals = {
  sourceFiles: originals.size, outputFiles: deployed.size, sourceBytes: 0, outputBytes: 0,
  staticFiles: 0, staticBytes: 0, images: 0, movieFiles: 0, hdFilmChunks: 0,
  aliases: 0, savedBytes: 0, titleFiles: 0, titleBytes: 0,
  pcmEffects: 0, pcmSavedBytes: 0,
  streamFiles: 0, streamBlocks: 0, streamBytes: 0,
  voices: 0, voiceBytes: 0, singles: 0, packs: 0, headerBytes: 0, maxPackBytes: 0,
};
assert(originals.delete(manifestPath) && deployed.delete(manifestPath), "Missing manifest");
totals.sourceBytes = await sizeOf(join(source, manifestPath));
totals.manifestBytes = await sizeOf(join(output, manifestPath));
const pristine = JSON.parse(await readFile(join(source, manifestPath), "utf8"));
const catalog = await readFile(join(output, manifestPath));
const { voicePacks, build, audioAliases, pcmEffects, pcmStreams, musicBytes, musicStarts = {}, titleAssets = {}, entryPlates, losslessPlates=[], skyPatch, savePreviews, entryPreviews, mediaIndexes, scriptRevisions={}, ...rest } =
  JSON.parse(catalog.toString("utf8"));
assert(typeof build === "string" && /^[\w.-]+$/.test(build), "Missing deployment build");
const html = await readFile(join(output,"index.html"),"utf8");
const marker = /<meta\s+name=["']wa2-build["']\s+content=["']([\w.-]+)["']/i.exec(html)?.[1];
assert.equal(marker, build, "HTML and manifest belong to different deployments");
// Isolated asset tests supply just a release marker. Any real HTML shell
// must sign the precise application files it starts.
if (/<html\b/i.test(html) || [...deployed].some(path=>/^assets\/index-.*\.(js|css)$/.test(path))) {
  const preload=html.indexOf('data-wa2-catalog="data/manifest.json?v='+build+'"');
  const charset=html.search(/<meta\s+charset="UTF-8"/i);
  assert(charset>=0 && charset<preload,"Catalog must follow the charset declaration");
  const entries=new Set();
  for (const match of html.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="\/?(assets\/index-[\w-]+\.(css|js))"[^>]*>/gi)) {
    const [tag,path,ext]=match;
    assert(deployed.has(path) && !entries.has(ext),"Missing or duplicate entry "+path);
    if (ext==="css") assert(preload<match.index,"Stylesheet blocks the initial catalog");
    const digest=createHash("sha256").update(await readFile(join(output,path))).digest("base64");
    assert.equal(tag.match(/\bintegrity="([^"]+)"/)?.[1],"sha256-"+digest,"Incorrect release integrity "+path);
    entries.add(ext);
  }
  assert.equal(entries.size,2,"Expected a signed stylesheet and script");
}
const versioned = "data/manifest-" + build + ".json";
assert(deployed.delete(versioned), "Missing versioned manifest: " + versioned);
totals.manifestBytes += await sizeOf(join(output, versioned));
assert(catalog.equals(await readFile(join(output, versioned))), "Versioned manifest bytes differ: " + versioned);
totals.manifestFiles = 2;
totals.outputBytes += totals.manifestBytes;
assert(isDeepStrictEqual(pristine, rest), "Unexpected changes to the source asset manifest");
assert(mediaIndexes && typeof mediaIndexes==="object" && !Array.isArray(mediaIndexes),"Missing media indexes");
totals.mediaIndexFiles=Object.keys(mediaIndexes).length;
totals.mediaIndexBytes=0;
for (const id of Object.values(mediaIndexes)) {
  assert(typeof id==="string" && /^[a-f0-9]{64}$/.test(id),"Invalid media index ID");
  const path="data/media-"+id+".json";
  assert(deployed.delete(path),"Missing or repeated media index: "+path);
  totals.mediaIndexBytes+=await sizeOf(join(output,path));
}
totals.outputBytes+=totals.mediaIndexBytes;
const songs=[...deployed].filter(path=>/^assets\/audio\/bgm\/(?:ic|root)\/bgm\d{5}\.ogg$/.test(path));
assert.deepEqual(Object.keys(musicBytes).sort(),songs.sort(),"Music size index differs from deployment");
for(const path of songs) assert.equal(musicBytes[path],await sizeOf(join(output,path)),path);
const afterDialogue=new Set();
assert.deepEqual(entryPlates,await indexPlates(source,pristine,afterDialogue),"Invalid scene entry plate index");
const artIndex={...entryPlates,afterDialogue:[...afterDialogue]};
for (const url of Object.values(entryPlates).flat()) if(url) assert(deployed.has(url),"Missing entry plate "+url);
const plates=await verifyPlates(source,output,artIndex,deployed);
assert.deepEqual(losslessPlates,plates.originals,"Entry artwork map does not match deployed files");
totals.plateFiles=plates.originals.length;
totals.plateBytes=plates.bytes;
totals.plateSavedBytes=plates.sourceBytes-plates.bytes;
totals.outputBytes+=plates.bytes;
if (skyPatch!==undefined) {
  assert(deployed.delete(skyPatch),"Missing sky patch: "+skyPatch);
  totals.skyPatchBytes=await verifySkyPatch(source,output,skyPatch,losslessPlates);
  totals.outputBytes+=totals.skyPatchBytes;
  totals.plateFiles++;
}
assert.equal(voicePacks?.version, 2, "Unsupported voicePacks");
assert.deepEqual(Object.keys(voicePacks).sort(), ["ic", "revisions", "root", "version"]);
assert.deepEqual(Object.keys(voicePacks.revisions ?? {}).sort(), ["ic", "root"]);
assert.deepEqual(titleAssets, await verifyTitleAssets(source, output), "Invalid title artwork index");
for (const path of Object.values(titleAssets)) {
  assert(deployed.delete(path), "Missing or repeated title asset: " + path);
  totals.titleFiles++;
  totals.titleBytes += await sizeOf(join(output, path));
}
totals.outputBytes += totals.titleBytes;
assert(savePreviews===undefined || savePreviews===true);
const previews=savePreviews ? await verifySavePreviews(source,output,pristine,deployed) : {count:0,bytes:0};
totals.previewFiles=previews.count;
totals.previewBytes=previews.bytes;
totals.outputBytes+=previews.bytes;
const entries=await verifyEntryPreviews(source,output,{entryPreviews,entryPlates:artIndex,losslessPlates,savePreviews},deployed);
totals.entryPreviewFiles=entries.count;
totals.entryPreviewBytes=entries.bytes;
totals.outputBytes+=entries.bytes;

// Report both physical editions, but count a logical scene only once.
const requiredEditions={};
totals.previousScripts=0;
for (const [key,entry] of previousScripts) {
  const path="data/"+key;
  if (!originals.has(path)) continue;
  const bytes=await readFile(join(source,path));
  const sha=createHash("sha256").update(bytes).digest();
  const revision=sha.toString("hex").slice(0,16);
  const current=path.slice(0,-4)+"."+revision+".txt";
  assert.equal(pristine.integrity[key],"sha256-"+sha.toString("base64"));
  assert(originals.delete(path) && deployed.delete(path) && deployed.delete(current),"Missing script edition "+path);
  assert((await readFile(join(output,current))).equals(bytes),"Wrong current script "+key);
  const previous=await readFile(join(output,path));
  assert.equal(createHash("sha256").update(previous).digest("hex"),entry.sha256,"Incompatible previous script "+key);
  requiredEditions[key]=revision;
  totals.previousScripts++;
  totals.staticFiles++;
  totals.staticBytes+=bytes.length;
  totals.sourceBytes+=bytes.length;
  totals.outputBytes+=bytes.length+previous.length;
}
assert.deepEqual(scriptRevisions,requiredEditions);
const jobs = [];
const sections = { ic: [], root: [] };
assert(audioAliases && typeof audioAliases === "object" && !Array.isArray(audioAliases), "Invalid audio alias table");
const effects = new Map();
assert(Array.isArray(pcmEffects), "Invalid PCM effect list");
for (const [index, key] of pcmEffects.entries()) {
  assert(typeof key === "string" && /^se\/(?:ic|root)\/se\d{5}\.ogg$/.test(key) &&
    !Object.hasOwn(audioAliases, key) && (!index || pcmEffects[index - 1] < key), "Invalid PCM key: " + key);
  const path = audioDir + key, physical = path.slice(0, -4) + ".bin";
  assert(originals.has(path) && !deployed.has(path) && deployed.delete(physical), "Invalid PCM mapping: " + path);
  effects.set(path, { physical, aliases: [] });
}
for (const [from, to] of Object.entries(audioAliases)) {
  const a = track.exec(from), b = typeof to === "string" && track.exec(to);
  assert(a && b && a[1] === b[1], "Invalid audio alias path or category: " + from);
  assert(!Object.hasOwn(audioAliases, to), "Chained or circular audio alias: " + from);
  assert(a[2] === b[2] ? to < from : b[2] === "root", "Noncanonical audio target: " + from);
  const path = audioDir + from, target = audioDir + to;
  assert(originals.delete(path) && originals.has(target), "Unknown audio alias: " + from);
  assert(!deployed.has(path) && (deployed.has(target) || effects.has(target)), "Invalid physical audio mapping: " + from);
  if (effects.has(target)) effects.get(target).aliases.push(path);
  else jobs.push({ path, target });
}
// Re-derive the complete set from the original score and the physical
// deployment. Neither a catalog key nor its advertised byte count guides I/O.
const starts=await indexMusicStarts(output,{sound:pristine.sound,audioAliases,musicBytes});
assert.deepEqual(musicStarts,starts,"Music prefixes differ from deployed Ogg pages");
totals.musicStarts=Object.keys(starts).length;
totals.musicLongStarts=Object.values(starts).filter(start=>start.lead===20).length;
totals.musicResumeTracks=0;
totals.musicResumePrefixes=0;
for (const [path,start] of Object.entries(musicStarts)) {
  const count=await verifyMusicResumes(path,start,musicBytes[path]);
  if (count) totals.musicResumeTracks++;
  totals.musicResumePrefixes+=count;
}
const requiredStreams=["00307","00568","00569","01130","01131"].map(id=>"se/root/se"+id+".ogg")
  .filter(key=>originals.has(audioDir+key));
assert(pcmStreams && typeof pcmStreams==="object" && !Array.isArray(pcmStreams),"Missing PCM stream table");
assert.deepEqual(Object.keys(pcmStreams).sort(),requiredStreams,"Wrong PCM stream targets");
for (const key of requiredStreams) {
  assert(effects.has(audioDir+key),"Missing complete WA2P fallback: "+key);
  assert(deployed.delete(pcmStreams[key]?.path),"Missing or repeated PCM stream: "+key);
}
for (const scope of ["ic", "root"]) {
  const dir = voiceDir + scope + "/";
  const groups = voicePacks[scope];
  assert(Array.isArray(groups) && groups.length > 0, "Missing voice plan for " + scope);
  const revisions = voicePacks.revisions[scope];
  assert(Array.isArray(revisions) && revisions.every(s => typeof s === "string" && /^[0-9a-f]{16}$/.test(s)),
    "Invalid voice revisions for " + scope);
  let first = 0;
  for (const count of groups) {
    assert(Number.isInteger(count) && count >= 1 && count <= 16, "Invalid group at " + dir + first);
    const clips = Array.from({ length: count }, (_, i) => dir + "v" + pad(first + i) + ".ogg");
    for (const clip of clips) assert(originals.delete(clip), "Missing or repeated source: " + clip);
    const revision = revisions[Math.floor(first / 256)];
    const path = count === 1 ? clips[0] : dir + "p" + pad(first) + "-" + count + "-" + revision + ".bin";
    assert(deployed.delete(path), "Missing or repeated deployment file: " + path);
    jobs.push({ path, clips, first, scope, digests: [] });
    first += count;
  }
  assert.equal(revisions.length, Math.ceil(first / 256), "Wrong revision count for " + scope);
  sections[scope] = revisions.map(() => createHash("sha256"));
  totals.voices += first;
}
for (const path of originals) {
  assert(!path.startsWith(voiceDir), "Unmapped original: " + path);
  assert(effects.has(path) || deployed.delete(path), "Missing static resource: " + path);
  jobs.push({ path, effect: effects.get(path) });
}
// Only application entry points and hashed Vite code may remain. In
// particular, a loose clip alongside a package is an error.
for (const path of deployed) {
  assert(path === "index.html" || /^assets\/[\w.-]+-[\w-]{8,}\.(js|css)$/.test(path),
    "Unexpected deployment resource: " + path);
  totals.outputBytes += await sizeOf(join(output, path));
}
totals.applicationFiles = deployed.size;

let cursor = 0;
async function verifyWorker() {
  const a = Buffer.alloc(maxPack), b = Buffer.alloc(maxPack);
  while (cursor < jobs.length) {
    const job = jobs[cursor++];
    const { path, clips, target } = job;
    if (job.effect) {
      await compareEffect(path, job.effect, a);
      continue;
    }
    let size, header = 0;
    if (clips && clips.length > 1) {
      size = await comparePack(job, a, b);
      header = 12 + 4 * clips.length;
      totals.packs++;
      totals.headerBytes += header;
      totals.maxPackBytes = Math.max(totals.maxPackBytes, size);
    } else {
      size = await compareFile(path, a, b, target, job.digests);
      if (target) {
        totals.aliases++;
        totals.savedBytes += size;
      } else if (clips) {
        assert(size > 0, "Empty voice: " + path);
        totals.singles++;
      } else {
        totals.staticFiles++;
        totals.staticBytes += size;
        if (/\.(png|webp|jpe?g)$/i.test(path)) totals.images++;
        if (path.startsWith("assets/movies/")) totals.movieFiles++;
        if (path.startsWith("film/") && path.endsWith(".bin")) totals.hdFilmChunks++;
      }
    }
    if (clips) totals.voiceBytes += size - header;
    totals.sourceBytes += size - header;
    if (!target) totals.outputBytes += size;
  }
}
await Promise.all(Array.from({ length: 8 }, verifyWorker));
// Fold the independent original-file hashes in ID order after all parallel
// comparisons complete. A boundary-spanning group is never split.
for (const { scope, first, clips, digests } of jobs) {
  if (!clips) continue;
  assert.equal(digests.length, clips.length);
  const hash = sections[scope][Math.floor(first / 256)];
  for (const digest of digests) hash.update(digest);
}
for (const [scope, hashes] of Object.entries(sections)) {
  const expected = hashes.map(h => h.digest("hex").slice(0, 16));
  assert.deepEqual(voicePacks.revisions[scope], expected, "Voice revision mismatch for " + scope);
}
totals.indexedMedia=await checkMediaIndexes(mediaFiles,mediaIndexes);
assert.equal(totals.sourceFiles, totals.voices + totals.staticFiles + totals.aliases + 1);
assert.equal(totals.outputFiles, totals.packs + totals.singles + totals.staticFiles + totals.titleFiles +
  totals.plateFiles + totals.previewFiles + totals.entryPreviewFiles + totals.streamFiles + totals.manifestFiles +
  totals.mediaIndexFiles + totals.applicationFiles + totals.previousScripts);
console.log("Pages verified byte-for-byte including PCM restoration, audio aliases and title artwork.", build, totals);
