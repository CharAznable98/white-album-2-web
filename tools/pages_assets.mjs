/** Populate a fresh Vite output tree. The source remains usable for dev and extraction. */
import { previousScripts,writeEdition } from "./script_editions.mjs";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { voiceGroups } from "./voice_groups.mjs";
import { buildTitleAssets } from "./title_assets.mjs";
import { indexPlates } from "./entry_plates.mjs";
import { buildPlates } from "./lossless_plates.mjs";
import { buildSkyPatch } from "./sky_patch.mjs";
import { buildSavePreviews } from "./save_previews.mjs";
import { buildEntryPreviews } from "./entry_previews.mjs";
import { buildMediaIndexes } from "./media_indexes.mjs";
import { encodePcmEffect } from "./pcm_effects.mjs";
import { buildPcmStreams } from "./pcm_streams.mjs";
import { indexMusicStarts } from "./music_starts.mjs";

const VOICES = "assets/audio/voice";
const AUDIO = "assets/audio/";
const MANIFEST = "data/manifest.json";
const SECTION = 256;
const headerSize = count => 12 + count * 4;
const PACK_LIMIT = 384 * 1024;
const FILE_LIMIT = 20 * 1024 * 1024;
const MAGIC = Buffer.from("WA2V");
const idText = id => String(id).padStart(5, "0");

function checkSize(length, name) {
  if (length > FILE_LIMIT) throw new Error(name + " exceeds the 20 MiB build limit");
}

function encode(base, clips) {
  const header = Buffer.alloc(headerSize(clips.length));
  MAGIC.copy(header);
  header.writeUInt32LE(base, 4);
  let offset = header.length;
  header.writeUInt32LE(offset, 8);
  for (let i = 0; i < clips.length; i++) {
    offset += clips[i].length;
    header.writeUInt32LE(offset, 12 + i * 4);
  }
  return Buffer.concat([header, ...clips], offset);
}

// Decode from disk rather than comparing with a second copy of the encoder output.
function verifyPack(data, name, base, clips) {
  const header = headerSize(clips.length);
  if (data.length < header || data.length > PACK_LIMIT || !data.subarray(0, 4).equals(MAGIC)
      || data.readUInt32LE(4) !== base || data.readUInt32LE(8) !== header
      || data.readUInt32LE(header - 4) !== data.length) {
    throw new Error("Invalid voice header in " + name);
  }
  for (let i = 0; i < clips.length; i++) {
    const start = data.readUInt32LE(8 + i * 4);
    const end = data.readUInt32LE(12 + i * 4);
    if (end <= start || end > data.length || !data.subarray(start, end).equals(clips[i])) {
      throw new Error(name + " failed readback for voice " + (base + i));
    }
  }
}

// Keep just one section in memory until its revision is known. Entire
// groups belong to the section of their first clip, even across a cut.
async function writeSection(source, dest, bank, groups, stats) {
  const digests = new Array(groups.length);
  const pending = new Array(groups.length);
  await processFiles(groups, async ({ base, names, bytes }, index) => {
    const clips = [];
    for (const [i, name] of names.entries()) {
      const data = await readFile(join(source, name));
      if (data.length !== bytes[i]) throw new Error("Changed voice " + name);
      clips.push(data);
    }
    digests[index] = Buffer.concat(clips.map(clip => createHash("sha256").update(clip).digest()));
    if (clips.length === 1) {
      const out = join(dest, names[0]);
      await writeFile(out, clips[0], { flag: "wx" });
      if (!(await readFile(out)).equals(clips[0])) throw new Error("Invalid voice copy " + names[0]);
      stats.singles++;
    } else pending[index] = { base, clips };
  });
  const revision = createHash("sha256").update(Buffer.concat(digests)).digest("hex").slice(0, 16);
  await processFiles(pending.filter(Boolean), async ({ base, clips }) => {
    const name = join(VOICES, bank, "p" + idText(base) + "-" + clips.length + "-" + revision + ".bin");
    const out = join(dest, name);
    const data = encode(base, clips);
    await writeFile(out, data, { flag: "wx" });
    verifyPack(await readFile(out), name, base, clips);
    stats.packs++;
    stats.packedBytes += data.length;
    stats.maxPackBytes = Math.max(stats.maxPackBytes, data.length);
  });
  return revision;
}

// Bound simultaneous file handles and wait for in-flight writes even on failure.
async function processFiles(items, task) {
  let cursor = 0;
  let failure;
  async function worker() {
    while (!failure && cursor < items.length) {
      const i = cursor++;
      try { await task(items[i], i); }
      catch (error) { failure ??= error; }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  if (failure) throw failure;
}

function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

// Only these two banks have stable, interchangeable file paths. A digest
// narrows the candidates but never authorizes an alias on its own.
async function findAudioAliases(source, files, stats) {
  const candidates = files.filter(path => /^assets\/audio\/(?:bgm|se)\/.*\.ogg$/.test(path));
  const byLength = new Map();
  await processFiles(candidates, async path => {
    const match = /^assets\/audio\/(bgm|se)\/(?:root|ic)\/\1\d{5}\.ogg$/.exec(path);
    if (!match) throw new Error("Unexpected audio path " + path);
    const { size } = await stat(join(source, path));
    checkSize(size, path);
    if (!size) throw new Error("Empty audio " + path);
    const key = match[1] + "/" + size;
    if (!byLength.has(key)) byLength.set(key, []);
    byLength.get(key).push(path);
  });
  const aliases = new Map();
  // Keep only paths between comparisons so a bank of long tracks never
  // needs to fit in memory. Sort before choosing each direct target.
  for (const paths of byLength.values()) {
    if (paths.length < 2) continue;
    paths.sort((a,b) => Number(a.includes("/ic/")) - Number(b.includes("/ic/")) ||
      (a < b ? -1 : a > b ? 1 : 0));
    const seen = new Map();
    for (const path of paths) {
      const bytes = await readFile(join(source, path));
      const hash = createHash("sha256").update(bytes).digest("hex");
      const matches = seen.get(hash) ?? [];
      for (const target of matches) {
        if (!bytes.equals(await readFile(join(source, target)))) continue;
        aliases.set(path, target);
        stats.aliases++;
        stats.savedBytes += bytes.length;
        break;
      }
      if (!aliases.has(path)) {
        matches.push(path);
        seen.set(hash, matches);
      }
    }
  }
  return aliases;
}

export async function buildPagesAssets(publicDir, outDir, build) {
  if (typeof build !== "string" || !/^[\w.-]+$/.test(build)) throw new Error("Invalid deployment build");
  if (!isAbsolute(publicDir) || !isAbsolute(outDir)) throw new Error("Expected absolute build paths");
  const source = await realpath(publicDir);
  const dest = await realpath(outDir);
  if (inside(source, dest) || inside(dest, source)) throw new Error("Overlapping build paths");
  const files = [];
  const sections = [];
  const banks = { ic: [], root: [] };
  const voicePacks = { version: 2, revisions: { ic: [], root: [] } };
  const stats = { voices: 0, singles: 0, packs: 0, voiceBytes: 0, packedBytes: 0,
    maxPackBytes: 0, copied: 0, copiedBytes: 0, aliases: 0, savedBytes: 0,
    pcmEffects: 0, pcmSavedBytes: 0 };

  async function scan(folder) {
    if (folder) {
      const target = join(dest, folder);
      await mkdir(target, { recursive: true });
      if (!(await lstat(target)).isDirectory()) throw new Error("Unsafe output directory " + folder);
    }
    const bank = folder.startsWith(VOICES + "/") ? folder.slice(VOICES.length + 1) : null;
    for (const entry of await readdir(join(source, folder), { withFileTypes: true })) {
      const path = folder ? folder + "/" + entry.name : entry.name;
      if (/^data\/(?:manifest-.*|media-[a-f0-9]{64})\.json$/i.test(path))
        throw new Error("Release catalogs must not be copied from public: " + path);
      if (folder === VOICES && (!entry.isDirectory() || !Object.hasOwn(banks, entry.name))) {
        throw new Error("Unexpected voice bank " + path);
      }
      if (bank) {
        if (!entry.isFile() || !/^v[0-9]{5}\.ogg$/.test(entry.name)) {
          throw new Error("Unexpected voice clip " + path);
        }
        const id = Number(entry.name.slice(1, 6));
        banks[bank][id] = path;
        stats.voices++;
      } else if (entry.isDirectory()) await scan(path);
      else if (!entry.isFile()) throw new Error("Unexpected non-file " + path);
      else if (path !== MANIFEST) files.push(path);
    }
  }

  await scan("");
  const manifest = JSON.parse(await readFile(join(source, MANIFEST), "utf8"));
  for (const [bank, paths] of Object.entries(banks)) {
    if (!paths.length || paths.includes(undefined)) throw new Error("Missing voice ID in " + bank);
    const sizes = new Array(paths.length);
    await processFiles(paths, async (path, id) => {
      const { size } = await stat(join(source, path));
      checkSize(size, path);
      if (!size) throw new Error("Empty voice " + path);
      sizes[id] = size;
      stats.voiceBytes += size;
    });
    const plan = voiceGroups(source, bank, sizes.slice());
    if (!Array.isArray(plan)) throw new Error("Invalid voice plan for " + bank);
    const parts = Array.from({ length: Math.ceil(paths.length / SECTION) }, () => ({ bank, groups: [] }));
    let base = 0;
    for (const count of plan) {
      if (!Number.isInteger(count) || count < 1 || count > 16 || base + count > paths.length) {
        throw new Error("Invalid voice count at " + bank + "/" + base);
      }
      const bytes = sizes.slice(base, base + count);
      const total = bytes.reduce((sum, n) => sum + n, headerSize(count));
      if (count > 1 && total > PACK_LIMIT) throw new Error("Voice pack exceeds 384 KiB at " + bank + "/" + base);
      parts[Math.floor(base / SECTION)].groups.push({ base, names: paths.slice(base, base + count), bytes });
      base += count;
    }
    if (base !== paths.length) throw new Error("Incomplete voice plan for " + bank);
    voicePacks[bank] = plan;
    sections.push(...parts);
  }

  const aliases = await findAudioAliases(source, files, stats);
  const pcmEffects = [];
  const musicBytes = new Map();
  await processFiles(files, async path => {
    if (aliases.has(path)) return;
    const original = join(source, path);
    const { size } = await stat(original);
    checkSize(size, path);
    if (/^assets\/audio\/bgm\/(?:ic|root)\/bgm\d{5}\.ogg$/.test(path)) musicBytes.set(path,size);
    if (/^assets\/audio\/se\/(?:root|ic)\/se[0-9]{5}\.ogg$/.test(path)) {
      const packed = await encodePcmEffect(await readFile(original));
      if (packed) {
        await writeFile(join(dest, path.slice(0, -4) + ".bin"), packed, { flag: "wx" });
        pcmEffects.push(path.slice(AUDIO.length));
        stats.pcmEffects++;
        stats.pcmSavedBytes += size - packed.length;
        return;
      }
    }
    if (path.startsWith("data/") && previousScripts.has(path.slice(5))) {
      stats.copiedBytes+=await writeEdition(path.slice(5),source,dest,manifest);
      stats.copied+=2;
      return;
    }
    await copyFile(original, join(dest, path), constants.COPYFILE_EXCL);
    stats.copied++;
    stats.copiedBytes += size;
  });

  for (const { bank, groups } of sections) {
    voicePacks.revisions[bank].push(await writeSection(source, dest, bank, groups, stats));
  }

  manifest.build = build;
  const afterDialogue=new Set();
  manifest.entryPlates=await indexPlates(source,manifest,afterDialogue);
  const artIndex={...manifest.entryPlates,afterDialogue:[...afterDialogue]};
  const plates=await buildPlates(source,dest,artIndex);
  if(plates.originals.length) {
    manifest.losslessPlates=plates.originals;
    stats.losslessPlates={count:plates.originals.length,bytes:plates.bytes,saved:plates.sourceBytes-plates.bytes};
    const patch=await buildSkyPatch(source,dest,plates.originals);
    if (patch) {
      manifest.skyPatch=patch;
      stats.skyPatchBytes=(await stat(join(dest,patch))).size;
    }
  }
  manifest.voicePacks = voicePacks;
  manifest.audioAliases = Object.fromEntries([...aliases.keys()].sort().map(path =>
    [path.slice(AUDIO.length), aliases.get(path).slice(AUDIO.length)]));
  manifest.pcmEffects = pcmEffects.sort();
  manifest.pcmStreams = await buildPcmStreams(source,dest,manifest.pcmEffects);
  const streams=Object.values(manifest.pcmStreams);
  stats.pcmStreams={count:streams.length,blocks:0,bytes:0};
  for (const stream of streams) {
    const size=stream.blocks.reduce((sum,[n])=>sum+n,0);
    checkSize(size,stream.path);
    stats.pcmStreams.blocks+=stream.blocks.length;
    stats.pcmStreams.bytes+=size;
  }
  manifest.musicBytes = Object.fromEntries([...musicBytes].sort(([a],[b])=>a.localeCompare(b)));
  const musicStarts=await indexMusicStarts(source,manifest);
  stats.musicStarts=Object.keys(musicStarts).length;
  if (stats.musicStarts) manifest.musicStarts=musicStarts;
  const titleAssets = await buildTitleAssets(source, dest);
  if (Object.keys(titleAssets).length) manifest.titleAssets = titleAssets;
  const previews=await buildSavePreviews(source,dest,manifest);
  if (previews.count) {
    manifest.savePreviews=true;
    stats.savePreviews=previews;
    const entries=await buildEntryPreviews(source,dest,{...manifest,entryPlates:artIndex});
    if (entries.originals.length) {
      manifest.entryPreviews=entries.originals;
      stats.entryPreviews={count:entries.originals.length,bytes:entries.bytes};
    }
  }
  const indexes=await buildMediaIndexes(dest);
  manifest.mediaIndexes=indexes.mediaIndexes;
  stats.mediaIndexes={count:Object.keys(indexes.mediaIndexes).length,files:indexes.files,bytes:indexes.bytes};
  // Keep one immutable URL for a client that received a different release
  // at the canonical URL. Serialize once so both files have identical bytes.
  const json = Buffer.from(JSON.stringify(manifest));
  const catalogs = [MANIFEST, "data/manifest-" + build + ".json"];
  checkSize(json.length, MANIFEST);
  for (const path of catalogs) {
    await writeFile(join(dest, path), json, { flag: "wx" });
    if (!(await readFile(join(dest, path))).equals(json)) throw new Error("Invalid catalog copy " + path);
  }
  stats.manifestFiles = catalogs.length;
  stats.manifestBytes = catalogs.length * json.length;
  console.log("Pages assets verified", stats);
  return stats;
}
