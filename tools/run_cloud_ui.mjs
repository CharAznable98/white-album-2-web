// node tools/run_cloud_ui.mjs [--dist] [tools/test_*.mjs] [--all]
// Use a fresh local origin and the Pages handler with an ephemeral D1 database.
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {preview} from "vite";
import {onRequest} from "../cloud/functions/api/save.js";
import {createTestD1} from "./cloud_test_db.mjs";
import {previewFast} from "./preview_fast.mjs";

const args=process.argv.slice(2);
const dist=args.includes("--dist");
const test=args.find(arg=>/^(?:\.\/)?(?:tools\/)?test_[\w-]+\.mjs$/.test(arg.replaceAll("\\","/")));
const file=test?.split(/[\\/]/).pop()??"test_cloud_ui.mjs";
const flags=args.filter(arg=>arg!==test && arg!=="--dist");
const {db,env}=createTestD1();

function mount(server) {
  server.middlewares.use(async (req,res,next)=>{
    if (req.url?.split("?")[0]!=="/api/save") return next();
    try {
      const {method,headers}=req;
      const request=new Request("http://"+headers.host+req.url,{
        method,headers,body:method==="HEAD" || method==="GET"?undefined:req,duplex:"half",
      });
      const response=await onRequest({request,env});
      const bytes=Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(bytes);
    } catch(error) { next(error); }
  });
}

let server;
try {
  if (dist) {
    // Install before Vite's SPA fallback so GET /api/save reaches the handler.
    server=await preview({
      configFile:false,build:{outDir:"dist"},
      preview:{port:0,host:"127.0.0.1",open:false},
      plugins:[{name:"local-cloud",configurePreviewServer:mount}],
    });
  } else {
    server=await previewFast(0);
    mount(server); // previewFast serves custom routes without a SPA fallback.
  }
  const BASE=server.resolvedUrls.local[0];
  const child=spawn(process.execPath,[fileURLToPath(new URL(file,import.meta.url)),...flags],
    {env:{...process.env,BASE},stdio:"inherit",windowsHide:true});
  const [code]=await once(child,"exit");
  process.exitCode=code??1;
} finally {
  try { await server?.close(); }
  finally { db.close(); }
}
