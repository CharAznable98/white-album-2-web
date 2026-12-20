// A disposable release covers physical URLs, shared voice exclusions,
// incremental revisions and index mutations, without touching dist.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdir,mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {fileURLToPath} from "node:url";
import {buildPagesAssets} from "./pages_assets.mjs";

const dir=await mkdtemp(join(tmpdir(),"wa2-index-"));
const source=join(dir,"public");
const verify=fileURLToPath(new URL("./verify_pages.mjs",import.meta.url));
const hash=(b,format="base64")=>createHash("sha256").update(b).digest(format);
const pathOf=digest=>"data/media-"+digest+".json";
const sprite="assets/sprites/ic/chi001101.png";
const unicode="assets/bgs/root/雨640x360.png";
const put=async(path,bytes)=>{
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,bytes);
};
const check=(output,error)=>{
  const result=spawnSync(process.execPath,[verify,output,source],{encoding:"utf8"});
  if (!error) assert.equal(result.status,0,result.stderr);
  else {
    assert.notEqual(result.status,0);
    assert.match(result.stderr,error);
  }
};
async function release(id) {
  const output=join(dir,id);
  await put(join(output,"index.html"),'<meta name="wa2-build" content="'+id+'">');
  await put(join(output,"assets/main-12345678.js"),"// code");
  const stats=await buildPagesAssets(source,output,id);
  assert.equal(stats.mediaIndexes.count,10);
  const bytes=await readFile(join(output,"data/manifest.json"));
  assert(bytes.equals(await readFile(join(output,"data/manifest-"+id+".json"))));
  const manifest=JSON.parse(bytes);
  check(output);
  return {output,manifest};
}
try {
  await mkdir(join(source,"data/scenario"),{recursive:true});
  await put(join(source,"data/manifest.json"),'{"scripts":{"ic":[],"root":[]}}');
  for (const path of ["assets/bgs/root/T0020.png","assets/bgs/ic/weather.png",unicode,sprite,
    "assets/audio/bgm/root/bgm00024.ogg","assets/audio/se/root/se00569.ogg"])
    await put(join(source,path),await readFile(join("public",path)));
  const small=await readFile("public/assets/audio/voice/root/v00726.ogg");
  for (const path of ["ic/v00000.ogg","ic/v00001.ogg","root/v00000.ogg"])
    await put(join(source,"assets/audio/voice",path),small);
  // Synthetic opaque bodies are adequate for the ordinary copy paths.
  for (const path of ["movies/mv000.mp4","fonts/fnt.png","entry-previews/ic_bak/b102010.avif",
    "save-previews/ic_bak/b102010.webp","bgs/patch/T0100-preview.webp"])
    await put(join(source,"assets",path),path);
  const first=await release("first");
  const before=first.manifest.mediaIndexes;
  const expected={
    title:["assets/bgs/ic/weather.png","assets/bgs/root/T0020.png"],
    bgs:["assets/bgs/patch/T0100-preview.webp",unicode],sprites:[sprite],
    bgm:["assets/audio/bgm/root/bgm00024.ogg"],voice:["assets/audio/voice/root/v00000.ogg"],
    se:["assets/audio/se/root/se00569.bin",first.manifest.pcmStreams["se/root/se00569.ogg"].path],
    "entry-previews":["assets/entry-previews/ic_bak/b102010.avif"],
    "save-previews":["assets/save-previews/ic_bak/b102010.webp"],
    movies:["assets/movies/mv000.mp4"],fonts:["assets/fonts/fnt.png"],
  };
  assert.deepEqual(Object.keys(before),Object.keys(expected).sort());
  for (const [section,names] of Object.entries(expected)) {
    const raw=await readFile(join(first.output,pathOf(before[section])));
    assert.equal(hash(raw,"hex"),before[section]);
    const rows=JSON.parse(raw);
    const url=path=>new URL(path,"https://example.invalid/").pathname.slice(1);
    assert.deepEqual(Object.keys(rows),names.map(url).sort());
    for (const path of names)
      assert.equal(rows[url(path)],hash(await readFile(join(first.output,path))));
  }

  const revised=await readFile(join(source,sprite));
  revised[revised.length-1]^=1; // same filename and byte length
  await put(join(source,sprite),revised);
  const {output,manifest}=await release("next");
  const indexes=manifest.mediaIndexes;
  assert.deepEqual(Object.keys(indexes).filter(k=>indexes[k]!==before[k]),["sprites"]);
  const table=join(output,pathOf(indexes.sprites));
  await writeFile(table,"{}");
  check(output,/Wrong media index SHA-256/);
  await rm(table);
  check(output,/Missing or repeated media index/);
  for (const [contents,reason] of [
    [{},/Wrong media index paths/],
    [{[sprite]:hash(Buffer.from("stale"))},/Wrong media digest/],
  ]) {
    const raw=JSON.stringify(contents);
    indexes.sprites=hash(raw,"hex");
    const file=join(output,pathOf(indexes.sprites));
    await writeFile(file,raw);
    for (const path of ["data/manifest.json","data/manifest-next.json"])
      await writeFile(join(output,path),JSON.stringify(manifest));
    check(output,reason);
    await rm(file);
  }
  console.log("Ten media indexes, scoped UTF-8, incremental identity and re-signed mutations verified.");
} finally {
  await rm(dir,{recursive:true,force:true});
}
