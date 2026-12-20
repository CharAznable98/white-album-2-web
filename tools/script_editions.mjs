import {createHash} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";

// An open tab pins every scene to its original SHA-256. Keep the preceding
// edition at its published URL, even when that reader hasn't reached it yet.
// Store only the delta in source control. Never patch a different release.
export const previousScripts=new Map([
  ["scripts/root/3103.txt",{
    token:473, corrected:"之间的罅隙", prior:"之间的隙隙",
    sha256:"5f7cca1368a43f3d7feadb3e6046710b4778916bbcc5f7f5203c425b6372f291",
  }],
]);
const digest=bytes=>createHash("sha256").update(bytes).digest();

export async function writeEdition(path,source,dest,manifest) {
  const entry=previousScripts.get(path);
  const current=await readFile(join(source,"data",path));
  const hash=digest(current);
  if (manifest.integrity[path]!=="sha256-"+hash.toString("base64")) throw Error("Unverified script "+path);
  const lines=current.toString("utf8").split(",");
  lines[entry.token]=lines[entry.token].replace(entry.corrected,entry.prior);
  const previous=Buffer.from(lines.join(","));
  if (digest(previous).toString("hex")!==entry.sha256) throw Error("Previous script changed: "+path);
  const revision=hash.toString("hex").slice(0,16);
  const versioned=path.replace(/\.txt$/,"."+revision+".txt");
  await writeFile(join(dest,"data",path),previous,{flag:"wx"});
  await writeFile(join(dest,"data",versioned),current,{flag:"wx"});
  (manifest.scriptRevisions??={})[path]=revision;
  return previous.length+current.length;
}
