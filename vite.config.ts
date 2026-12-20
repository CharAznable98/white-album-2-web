import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { returnSites } from "./tools/return_sites.mjs";
import { buildPagesAssets } from "./tools/pages_assets.mjs";

// High-rate streams are optional. The worker owns the chunk metadata.
const catalog = new URL("./public/film/index.json", import.meta.url);
const films: Record<string,{name:string}> = existsSync(catalog)
  ? JSON.parse(readFileSync(catalog,"utf8")) : {};

const release=String(Date.now());
let diskBuild=false;
export default defineConfig(({ command, isPreview }) => ({
  // Runtime assets are addressed directly. Vite's public-file index and
  // chokidar would otherwise enumerate tens of thousands of voice clips.
  publicDir: isPreview ? "public" : false,
  plugins: [react(), {
    name: "wa2-pages-assets",
    apply: "build",
    configResolved(config) { diskBuild=config.build.write; },
    transformIndexHtml(html) {
      if (!diskBuild) return;
      // Keep charset first. An inline script after a blocking stylesheet
      // cannot start the catalog transfer until the stylesheet arrives.
      const charset=/<meta\s+charset="UTF-8"\s*\/?>/i;
      if (!charset.test(html)) throw Error("Missing HTML charset");
      return html.replace(charset,`$&
    <meta name="wa2-build" content="${release}">
    <script data-wa2-catalog="data/manifest.json?v=${release}">(node=>{
            const controller=new AbortController();
            const timer=setTimeout(()=>controller.abort(),15000);
            const response=fetch(node.dataset.wa2Catalog,{signal:controller.signal,cache:"no-cache"})
              .catch(()=>null);
            node.firstRead={response,timer};
          })(document.currentScript);</script>`);
    },
    async writeBundle(options) {
      // Only a disk build emits a packed catalog. The memory preview
      // serves the original files and does not run writeBundle.
      if (!options.dir) throw new Error("Missing build directory");
      // Hash the final emitted bytes, including Rollup's trailing newline.
      const page=resolve(options.dir,"index.html");
      const signed=new Set<string>();
      const html=readFileSync(page,"utf8").replace(
        /<(?:script|link)\b[^>]*\b(?:src|href)="\/?(assets\/index-[\w-]+\.(js|css))"[^>]*>/g,
        (tag,path,ext)=>{
          signed.add(ext);
          const digest=createHash("sha256").update(readFileSync(resolve(options.dir!,path))).digest("base64");
          return tag.replace(/>$/,` integrity="sha256-${digest}">`);
        });
      if (signed.size!==2) throw Error("Missing JS or CSS release entry");
      writeFileSync(page,html);
      await buildPagesAssets(resolve("public"),resolve(options.dir),release);
    },
  }, {
    name: "wa2-dev-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] === "/sw.js") {
          // An old production worker on this origin must not cache HMR traffic.
          res.setHeader("Content-Type", "text/javascript");
          res.setHeader("Cache-Control", "no-store");
          res.end('self.addEventListener("install", () => self.skipWaiting());');
          return;
        }
        if (req.url && /^\/(?:assets\/|data\/|manual\/|favicon\.png\b|app\.webmanifest\b)/.test(req.url))
          req.url = "/public" + req.url;
        next();
      });
    },
  }],
  optimizeDeps: { entries: ["index.html"] },
  define: {
    // build stamp: namespaces the service-worker cache so redeploys swap it
    __BUILD__: JSON.stringify(release),
    __PAGES__: command==="build",
    __RETURN_SITES__: JSON.stringify(returnSites(resolve("public/data"))),
    __FILMS__: JSON.stringify(Object.fromEntries(Object.entries(films).map(([id,f])=>[id,f.name]))),
  },
  build: {
    chunkSizeWarningLimit: 4096,
  },
  server: {
    watch: { ignored: ["**/public/**"] },
  },
}));
