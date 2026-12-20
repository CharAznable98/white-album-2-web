/** Wrangler Direct Upload permits 20,000 files at 25 MiB each.
 * Keep the project's stricter 20 MiB size budget. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const LIMIT = 20 * 1024 * 1024;
const MAX_FILES = 20000;

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const root = process.argv[2] ?? "dist";
const files = walk(root);
let bad = 0;
let total = 0;
for (const f of files) {
  const sz = statSync(f).size;
  total += sz;
  if (sz > LIMIT) {
    bad += 1;
    console.log(`OVER  ${(sz / 1048576).toFixed(1)}MB  ${f}`);
  }
}
// Older extraction runs produced syntactically valid but incorrect PNGs.
// Guard against their return even on a build host without the game archive.
// A new encoding is allowed. Full pixel verification uses test:native-art.
const repairs=readFileSync(new URL("./obsolete-images.txt",import.meta.url),"utf8");
const obsolete=new Map(repairs.trim().split(/\r?\n/).map(row=>{
  const [path,hash]=row.split(" ");
  return [join(root,path.slice("public/".length)),hash];
}));
for(const path of files) {
  const hash=obsolete.get(path);
  if(hash && createHash("sha256").update(readFileSync(path)).digest("hex")===hash)
    throw Error("Obsolete image from broken import: "+path);
}
const biggest = files
  .map((f) => [statSync(f).size, f])
  .sort((a, b) => b[0] - a[0])
  .slice(0, 8);
for (const [sz, f] of biggest) {
  console.log(`  ${(sz / 1048576).toFixed(2)}MB  ${f}`);
}
console.log(
  `${files.length} files, total ${(total / 1048576).toFixed(1)}MB, over-limit ${bad}`,
);
console.log("Pages Direct Upload:",files.length,"/",MAX_FILES,"files");
if (!files.length || files.length > MAX_FILES) throw Error("Invalid Pages file count");
process.exit(bad === 0 ? 0 : 1);
