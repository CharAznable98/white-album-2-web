// Exercise only a disposable subset of the assets and both manifest URLs.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {copyFile,mkdir,mkdtemp,readFile,rm,stat,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {fileURLToPath} from "node:url";
import {buildPagesAssets} from "./pages_assets.mjs";
import {buildEntryPreviews,verifyEntryPreviews} from "./entry_previews.mjs";
import {exact,ffmpeg} from "./title_assets.mjs";

const dir=await mkdtemp(join(tmpdir(),"wa2-test-previews-"));
const source=join(dir,"public"),dest=join(dir,"dist");
const verifier=fileURLToPath(new URL("./verify_pages.mjs",import.meta.url));
const put=async (path,bytes)=>{
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,bytes);
};
const check=(error)=>{
  const r=spawnSync(process.execPath,[verifier,dest,source],{encoding:"utf8"});
  if (error) {
    assert.notEqual(r.status,0);
    assert.match(r.stderr,error);
  } else {
    assert.equal(r.status,0,r.stderr);
    assert.match(r.stdout,/entryPreviewFiles: 4/);
  }
};
const expected=["assets/bgs/bak/b100401.png","assets/bgs/bak/b101000.png",
  "assets/bgs/bak/b106010.png","assets/bgs/ic_bak/b102010.png"];
const small="assets/bgs/bak/b106022.png";
const files=expected.map(path=>path.replace("/bgs/","/entry-previews/").replace(".png",".avif"));
try {
  const m={scripts:{ic:[],root:[]},bgs:{bak:[],ic_bak:[]},integrity:{}};
  for(const [i,path] of [...expected,small].entries()) {
    const bank=path.split("/")[2],stem=path.split("/").at(-1).slice(0,-4);
    const scene=["1004","1005","1001","1008","3024"][i];
    m.bgs[bank].push(stem);
    m.scripts[scene==="3024"?"root":"ic"].push(scene);
    const program=JSON.parse(await readFile("public/data/scenario/"+scene+".json","utf8"));
    const image=program.ops.find(op=>op.rec?.ev==="img" && op.rec.stems?.includes(stem));
    assert(image);
    const bytes=Buffer.from(JSON.stringify({entry:{0:0},ops:[image,{t:"line",token:1}]}));
    const key="scenario/"+scene+".json";
    m.integrity[key]="sha256-"+createHash("sha256").update(bytes).digest("base64");
    await put(join(source,"data",key),bytes);
    await put(join(source,path),await readFile("public/"+path));
  }
  await put(join(source,"data/manifest.json"),JSON.stringify(m));
  await put(join(dest,"index.html"),'<meta name="wa2-build" content="preview">');
  for (const bank of ["ic","root"]) {
    const path=join(source,"assets/audio/voice",bank,"v00000.ogg");
    await mkdir(dirname(path),{recursive:true});
    await copyFile("public/assets/audio/voice/root/v00726.ogg",path);
  }
  const stats=await buildPagesAssets(source,dest,"preview");
  const data=await readFile(join(dest,"data/manifest.json"));
  assert(data.equals(await readFile(join(dest,"data/manifest-preview.json"))));
  const manifest=JSON.parse(data);
  assert.deepEqual(manifest.entryPreviews,expected);
  assert(manifest.losslessPlates.includes(small));
  assert((await stat(join(dest,small.replace(".png",".webp")))).size<384*1024);
  assert.equal(stats.entryPreviews.count,4);
  const samples=[];
  for (const [i,path] of expected.entries()) {
    const png=await readFile(join(dest,path));
    assert(png.equals(await readFile(join(source,path))));
    assert(await exact(png,await readFile(join(dest,path.replace(".png",".webp")))));
    const avif=await readFile(join(dest,files[i]));
    assert(avif.length<=40*1024);
    assert.equal(avif.toString("latin1",4,12),"ftypavif");
    const raw=await ffmpeg(avif,["-pix_fmt","rgba","-f","rawvideo"]);
    assert.equal(raw.length,1280*720*4);
    for(let p=3;p<raw.length;p+=4) if(raw[p]!==255) assert.fail("Unexpected AVIF alpha");
    samples.push(avif);
  }
  assert(samples[0].length<20*1024 && samples[2].length<6*1024);
  assert(Math.abs(samples[3].length-38587)<=500);
  assert.equal(stats.entryPreviews.bytes,samples.reduce((n,b)=>n+b.length,0));
  check();
  for(const change of [{savePreviews:false},{entryPreviews:[expected[1],expected[1]]},
    {entryPlates:{}},{losslessPlates:[]},{entryPreviews:["../file.png"]}])
    await assert.rejects(verifyEntryPreviews(source,dest,{...manifest,...change},new Set(files)),/Invalid entry preview index/);
  await writeFile(join(dest,files[1]),samples[0]);
  check(/Wrong entry preview/);
  await writeFile(join(dest,files[1]),samples[1]);
  await assert.rejects(verifyEntryPreviews(source,dest,manifest,new Set([files[0]])),/Wrong entry preview/);
  assert.deepEqual((await buildEntryPreviews(source,dest,{...manifest,savePreviews:false})).originals,[]);
  const previous=process.env.FFMPEG;
  try {
    process.env.FFMPEG=join(dir,"absent-encoder");
    assert.deepEqual(await buildEntryPreviews(source,dest,manifest),{originals:[],bytes:0});
  } finally {
    if (previous===undefined) delete process.env.FFMPEG;
    else process.env.FFMPEG=previous;
  }
  // Simulate an otherwise eligible plate with one transparent pixel.
  const pixels=Buffer.alloc(1280*720*4,255);
  pixels[3]=254;
  const transparent=await ffmpeg(pixels,["-c:v","png","-f","image2pipe"],
    ["-f","rawvideo","-pixel_format","rgba","-s","1280x720"]);
  await writeFile(join(source,expected[1]),transparent);
  const alpha={...manifest,entryPlates:{"1008":[null,expected[1]]}};
  assert.deepEqual((await buildEntryPreviews(source,dest,alpha)).originals,[]);
  console.log("Entry previews, lossless final frames, missing encoder and invalid variants verified.",samples.map(b=>b.length));
} finally {
  await rm(dir,{recursive:true,force:true});
}
