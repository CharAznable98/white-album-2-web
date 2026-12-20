// Stream one native archive to the Python pixel verifier. A JS decoder keeps
// the full check practical without requiring a separate native extension.
import {readFileSync} from "node:fs";
import {once} from "node:events";
import assert from "node:assert/strict";
const buf=readFileSync(process.argv[2]);
assert.equal(buf.toString("ascii",0,4),"KCAP");
function expand(src) {
  const n=src.readUInt32LE(4);
  assert(n>0 && n<128*1024*1024);
  const out=Buffer.alloc(n),ring=Buffer.alloc(4096,32);
  let r=8,p=0,head=4078;
  while(p<n) {
    const flags=src[r++];
    for(let bit=1;bit<256 && p<n;bit*=2) {
      if (flags&bit) out[p++]=ring[head++&4095]=src[r++];
      else {
        const a=src[r++],b=src[r++];
        let offset=a|((b&240)<<4);
        for(let k=(b&15)+3;k && p<n;k--) out[p++]=ring[head++&4095]=ring[offset++&4095];
      }
    }
  }
  assert(r<=src.length);
  return out;
}
for(let i=0;i<buf.readUInt32LE(12);i++) {
  const at=16+44*i;
  const name=buf.subarray(at+4,at+24);
  if (!/\.tga$/i.test(name.toString("latin1").split("\0")[0])) continue;
  const q=buf.readUInt32LE(at+36),len=buf.readUInt32LE(at+40);
  const src=buf.subarray(q,q+len),raw=buf.readUInt32LE(at)===1?expand(src):src;
  const header=Buffer.alloc(24);
  name.copy(header);
  header.writeUInt32LE(raw.length,20);
  process.stdout.write(header);
  if(!process.stdout.write(raw)) await once(process.stdout,"drain");
}
