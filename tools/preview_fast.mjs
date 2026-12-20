/** Build only the application in memory and serve media read-only from public/. */
import { build, preview } from "vite";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { indexPlates } from "./entry_plates.mjs";
import { indexMusicStarts } from "./music_starts.mjs";

export async function previewFast(port = 4175, {productionMedia=false,refreshMusic=false}={}) {
  // In-memory shells have no release stamp or versioned catalog. Do not
  // present them to the worker as a signed 13-digit production release.
  const bundle = await build({ publicDir: false, define:{__PAGES__:false,__BUILD__:JSON.stringify("preview-"+Date.now())}, build: { write: false }, logLevel: "error" });
  const files = new Map(bundle.output.map(output => ["/" + output.fileName, output]));
  const outDir=productionMedia?"dist":"public";
  const manifest=JSON.parse(await readFile(outDir+"/data/manifest.json","utf8"));
  if (!productionMedia) manifest.entryPlates=await indexPlates("public",manifest);
  if (productionMedia && refreshMusic) manifest.musicStarts=await indexMusicStarts(outDir,manifest);
  files.set("/data/manifest.json",{fileName:"manifest.json",source:JSON.stringify(manifest)});
  const contentTypes = { html: "text/html", js: "text/javascript", css: "text/css",json:"application/json" };
  if (!files.has("/index.html")) throw new Error("Expected SPA entry index.html");
  return preview({
    configFile: false,
    preview: { host: "127.0.0.1", port, strictPort: true, open: false },
    // preview() only reads this path. Never pass this option to build().
    build: { outDir },
    appType: "custom",
    plugins: [{
      name: "wa2-preview-memory",
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          const path = req.url?.split("?")[0];
          const file = files.get(path === "/" ? "/index.html" : path);
          if (!file || (req.method !== "GET" && req.method !== "HEAD")) return next();
          const type = contentTypes[file.fileName.split(".").pop()] ?? "application/octet-stream";
          res.setHeader("Content-Type", type);
          res.setHeader("Cache-Control", "no-cache");
          res.end(req.method === "HEAD" ? undefined : file.code ?? file.source);
        });
      },
    }],
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = await previewFast(Number(process.argv[2] ?? 4175));
  server.printUrls();
}
