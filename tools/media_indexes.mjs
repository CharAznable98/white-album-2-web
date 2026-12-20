// Hash the delivered bodies after aliasing, packing and artwork conversion.
// Keep URLs scoped and encoded exactly as the player's relative requests.
import {createHash} from "node:crypto";
import {mkdir,readdir,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";

const title=/^assets\/bgs\/(ic|root|patch)\/(T\d+|weather)\.(png|webp)$/;
const digest=(bytes,format)=>createHash("sha256").update(bytes).digest(format);

async function collect(dest,dir,files) {
  for (const item of await readdir(join(dest,dir),{withFileTypes:true})) {
    const path=dir+"/"+item.name;
    if (item.isDirectory()) {
      await collect(dest,path,files);
      continue;
    }
    if (!item.isFile()) throw new Error("Non-file deployment asset "+path);
    // Vite's hashed code and the shared, versioned voice packages have
    // their own cache keys. Loose voice clips still need a content check.
    if (/^assets\/[^/]+\.(js|css)$/.test(path) ||
        /^assets\/audio\/voice\/.+\.bin$/.test(path)) continue;
    const [,category,kind]=path.split("/");
    const section=title.test(path) ? "title" : category==="audio" ? kind : category;
    const key=path.split("/").map(encodeURIComponent).join("/");
    files.push({path,key,section});
  }
}

export async function buildMediaIndexes(dest) {
  const files=[];
  await collect(dest,"assets",files);
  files.sort((a,b)=>a.key<b.key ? -1 : a.key>b.key ? 1 : 0);
  const iterator=files.values();
  async function hashFiles() {
    for (const file of iterator)
      file.hash=digest(await readFile(join(dest,file.path)),"base64");
  }
  await Promise.all(Array.from({length:4},hashFiles));
  const groups=new Map();
  for (const {section,key,hash} of files) {
    if (!groups.has(section)) groups.set(section,{});
    groups.get(section)[key]=hash;
  }
  const mediaIndexes={};
  let bytes=0;
  await mkdir(join(dest,"data"),{recursive:true});
  for (const section of [...groups.keys()].sort()) {
    const raw=Buffer.from(JSON.stringify(groups.get(section)));
    const name=digest(raw,"hex");
    await writeFile(join(dest,"data/media-"+name+".json"),raw,{flag:"wx"});
    mediaIndexes[section]=name;
    bytes+=raw.length;
  }
  return {mediaIndexes,bytes,files:files.length};
}
