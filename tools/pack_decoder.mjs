/** Create an independent, reproducible source and relinking archive with Node 24. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateRawSync, crc32 } from "node:zlib";

const root=new URL("../",import.meta.url);
const read=path=>readFileSync(new URL(path,root));
const json=data=>JSON.stringify(data,null,2)+"\n";
const lock=JSON.parse(read("package-lock.json"));
const files=new Map();
const add=(path,contents)=>{
  assert(/^[\w@./-]+$/.test(path) && !path.includes("..") && !path.startsWith("/"));
  const data=Buffer.from(contents);
  assert(!files.has(path) && data.length<2**21);
  assert(!/(?:[a-z]:[\\/](?:users|myworkspace)|\/(?:home|Users)\/[^/]+\/|_authToken=)/i.test(data.toString()),path);
  files.set(path,data);
};
function spec(name) {
  const p=lock.packages["node_modules/"+name];
  assert(p?.integrity?.startsWith("sha512-") && p.resolved.startsWith("https://registry.npmjs.org/"),name);
  return p;
}
const notice=read("public/third-party-audio.txt");
const dependencies={};
function vendor(name) {
  if (dependencies[name]) return;
  const {version,resolved,integrity,dependencies:requires}=spec(name);
  const folder="node_modules/"+name+"/";
  const meta=JSON.parse(read(folder+"package.json"));
  assert.equal(meta.version,version);
  assert.equal(meta.name,name);
  assert(notice.toString().includes(name+" "+version),"Update notices for "+name);
  dependencies[name]={version,resolved,integrity,license:meta.license};
  function copy(subdir) {
    const from=new URL(folder+subdir,root);
    for(const entry of readdirSync(from,{withFileTypes:true})) {
      const path=subdir+entry.name;
      if (entry.isDirectory() && (path==="src" || path.startsWith("src/"))) copy(path+"/");
      if (!entry.isFile()) continue;
      if (/^(?:LICENSE|NOTICE|package\.json|index\.(?:js|d\.ts)|types\.d\.ts|src\/.*)$/.test(path)
          || (name==="@eshaz/web-worker" && path==="browser.js"))
        add("vendor/"+name+"/"+path,read(folder+path));
    }
  }
  copy("");
  for(const dep of Object.keys(requires??{})) vendor(dep);
}
vendor("@wasm-audio-decoders/ogg-vorbis");
add("sources.json",json(dependencies));
add("third-party-audio.txt",notice);
add("vorbis.worker.ts",read("src/engine/vorbis.worker.ts"));
const esbuild=spec("esbuild");
const pkg={name:"vorbis-worker-relink",version:"1.0.0",private:true,type:"module",
  scripts:{build:"node build.mjs"},devDependencies:{esbuild:esbuild.version}};
const packages={"":{name:pkg.name,version:pkg.version,devDependencies:pkg.devDependencies}};
for(const name of ["esbuild",...Object.keys(esbuild.optionalDependencies)]) {
  const specifier=spec(name);
  if(name!=="esbuild") assert.equal(specifier.version,esbuild.optionalDependencies[name]);
  packages["node_modules/"+name]=specifier;
}
add("package.json",json(pkg));
add("package-lock.json",json({name:pkg.name,version:pkg.version,lockfileVersion:3,requires:true,packages}));
add("build.mjs",`import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const names=Object.keys(JSON.parse(readFileSync("sources.json","utf8")));
const entry={"simple-yenc":"src/simple-yenc.js","@eshaz/web-worker":"browser.js"};
await build({
  entryPoints:["vorbis.worker.ts"], bundle:true, platform:"browser",
  target:"es2020",format:"iife",outfile:"vorbis.worker.js",
  alias:Object.fromEntries(names.map(name=>[name,resolve("vendor",name,entry[name]??"index.js")])),
  banner:{js:"/*! Includes codec-parser (LGPL-3.0-or-later). See third-party-audio.txt and vorbis-worker-source.zip. */"},
});
`);
add("README.txt",`Rebuild or replace the Ogg Vorbis worker
=========================================

This archive contains the application-side worker source and its dependencies
for use in rebuilding, modifying and relinking the worker. It includes the
unmodified codec-parser source under LGPL-3.0-or-later, including the notices
in its source headers. Read third-party-audio.txt for licenses and origins.
The compiled WebAssembly is embedded in the decoder's upstream JavaScript.

1. Extract this ZIP in a fresh directory. Use Node.js 24 and npm there.
2. Run npm ci --include=dev to install the pinned esbuild toolchain.
   The first installation needs registry access or an existing npm cache.
3. Edit vendor/codec-parser if desired. The build aliases each dependency
   directly to vendor/ and never downloads replacements for those sources.
4. Run npm run build. The output is a standalone vorbis.worker.js.
5. To use it on a copy of the deployed site you control, locate the current
   assets/vorbis.worker-*.js file referenced by the app bundle. Serve your
   rebuilt worker at that URL, keeping the filename and JavaScript MIME type.
   If another filename is used, update the URL in the app bundle too.
   Close other tabs and clear the site's service-worker asset cache or use
   a fresh browser profile to avoid a cached response. Preserve your saves.
   On browsers with native Vorbis support the fallback may never run.
6. To test the worker directly in a browser console on your site, replace
   the example URL below with the actual worker URL. Supply an Ogg Vorbis
   clip you have permission to use. The worker accepts an ArrayBuffer.

   const w = new Worker("./assets/vorbis.worker.js");
   w.onmessage = e => { console.log(e.data); w.terminate(); };
   const data = await (await fetch("./sample.ogg")).arrayBuffer();
   w.postMessage(data, [data]);

The response contains channelData, sampleRate and samplesDecoded or a
failed flag. The build is compatible with the deployed worker interface.
The bundled bytes can differ from a Vite production build. sources.json
records upstream npm tarball integrity values, not hashes of edited files.
`);

// ZIP32, fixed DOS date 1980-01-01, no comments, machine paths or timestamps.
function zip(entries) {
  const body=[], directory=[];
  const u16=n=>{const b=Buffer.alloc(2);b.writeUInt16LE(n);return b};
  const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b};
  let offset=0;
  for(const name of [...entries.keys()].sort()) {
    const file=Buffer.from(name);
    const data=entries.get(name);
    const compressed=deflateRawSync(data,{level:9});
    const header=Buffer.concat([u16(20),u16(0),u16(8),u16(0),u16(33),u32(crc32(data)),
      u32(compressed.length),u32(data.length),u16(file.length),u16(0)]);
    const local=Buffer.concat([u32(0x04034b50),header,file,compressed]);
    body.push(local);
    directory.push(Buffer.concat([u32(0x02014b50),u16(20),header,Buffer.alloc(10),u32(offset),file]));
    offset+=local.length;
  }
  const central=Buffer.concat(directory);
  return Buffer.concat([...body,central,u32(0x06054b50),u32(0),u16(entries.size),u16(entries.size),
    u32(central.length),u32(offset),u16(0)]);
}
const archive=zip(files);
const path="public/vorbis-worker-source.zip";
writeFileSync(fileURLToPath(new URL(path,root)),archive);
console.log(path,files.size,"files",archive.length,"bytes");
