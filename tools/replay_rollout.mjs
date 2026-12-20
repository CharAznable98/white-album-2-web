// Replay two immutable Pages builds through one local browser origin.
// Usage: node tools/replay_rollout.mjs <previous-hash> <next-hash>
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {once} from "node:events";
const [previous,next]=process.argv.slice(2);
for(const hash of [previous,next])assert.match(hash,/^[a-f0-9]{8}$/);
let current=previous;
let failOnce=process.argv.includes("--interrupt");
const server=createServer(async(req,res)=>{
  const origin="https://"+current+".white-album-2-web.pages.dev";
  const url=new URL(req.url,origin);
  if(url.origin!==origin || req.method!=="GET" || url.pathname.startsWith("/api/")){
    res.writeHead(404).end();
    return;
  }
  if(current===next && url.pathname==="/sw.js" && failOnce){
    failOnce=false;
    console.log("Simulating HTTP 503 on the first worker update");
    res.writeHead(503,{"Cache-Control":"no-store"}).end();
    return;
  }
  try {
    const range=req.headers.range;
    const result=await fetch(url,{headers:range?{range}:{},signal:AbortSignal.timeout(15000)});
    const headers={};
    for(const name of ["Content-Type","Cache-Control","Content-Range","Accept-Ranges","ETag"]){
      const v=result.headers.get(name);
      if(v)headers[name]=v;
    }
    const bytes=Buffer.from(await result.arrayBuffer());
    if(!result.ok || url.pathname==="/sw.js" || url.pathname==="/")
      console.log(result.status,url.pathname,url.search,bytes.length);
    res.writeHead(result.status,{...headers,"Content-Length":bytes.length}).end(bytes);
  } catch(error){console.error(url.pathname,error.message);res.writeHead(502).end();}
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
try {
  const BASE="http://127.0.0.1:"+server.address().port+"/";
  const check=spawn(process.execPath,["tools/verify_rollout.mjs"],{env:{...process.env,BASE},stdio:["ignore","pipe","inherit"],windowsHide:true});
  check.stdout.on("data",chunk=>{
    process.stdout.write(chunk);
    if(chunk.toString().includes("READY"))current=next;
  });
  const [code]=await once(check,"exit");
  process.exitCode=code??1;
  if(code===0)assert(!failOnce);
} finally {server.close();server.closeAllConnections();}
