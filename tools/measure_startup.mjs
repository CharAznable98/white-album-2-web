/** Measure actual HTTP response bodies, not page requests served out of CacheStorage.
 * Start the production preview on localhost:4174, then run:
 *   node tools/measure_startup.mjs [--scene=2019] [--mobile] [--reduce] [--json]
 * A temporary pass-through proxy sees both renderer traffic and SW installation.
 * Only localhost:4174 is forwarded. No route interception or cache overrides.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, request } from "node:http";
import { chromium } from "playwright-core";

const origin = "http://localhost:4174";
const scene = process.argv.find(s => s.startsWith("--scene="))?.slice(8) ?? "2019";
assert(/^[1235]\d{3}(?:_\d+)*$/.test(scene), "Invalid scene");
const mobile = process.argv.includes("--mobile");
const reduce = process.argv.includes("--reduce");
const executablePath = process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
].find(existsSync);

let rows = [], started;
const elapsed = () => Math.round(performance.now() - started);
const proxy = createServer((req, res) => {
  const url = URL.parse(req.url, origin);
  if (!url || url.origin !== origin || url.username || url.password || req.method !== "GET") {
    res.writeHead(403).end();
    return;
  }
  const row = {
    start: elapsed(), end: null,
    via: req.headers.referer?.startsWith(origin + "/sw.js") ? "worker" :
      req.headers["sec-fetch-dest"] === "serviceworker" ? "register" : "page",
    path: url.pathname + url.search, status: 0, bytes: 0,
  };
  rows.push(row);
  const upstream = request(url, { headers: req.headers }, response => {
    row.status = response.statusCode;
    const hash = createHash("sha256");
    res.writeHead(response.statusCode, response.headers);
    response.on("data", chunk => {
      hash.update(chunk);
      row.bytes += chunk.length;
    });
    response.on("end", () => {
      row.end = elapsed();
      row.digest = hash.digest("hex");
    });
    response.on("error", () => res.destroy());
    response.pipe(res);
  });
  upstream.on("error", () => res.destroy());
  upstream.end();
});
proxy.on("connect", (_, socket) => socket.destroy());
await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));

function summarize(label, readyMs, controlMs, used) {
  const seen = new Set();
  let bodyBytes = 0, repeatedBytes = 0, unusedTitleBytes = 0, revalidated = 0;
  for (const r of rows) {
    bodyBytes += r.bytes;
    if (r.status === 304) revalidated++;
    const path = r.path === "/" ? "/index.html" : r.path;
    const key = path + ":" + r.digest;
    if (r.bytes && seen.has(key)) {
      r.reason = "identical repeat";
      repeatedBytes += r.bytes;
    } else if (/\/(?:ic|root)\/T00[01]0\.(?:png|webp)$/.test(path) && !used.includes(path)) {
      r.reason = "unused title art";
      unusedTitleBytes += r.bytes;
    }
    seen.add(key);
    delete r.digest;
  }
  return { label, readyMs, controlMs, requests: rows.length, revalidated,
    bodyBytes, repeatedBytes, unusedTitleBytes, waterfall: rows };
}

async function run(browser, id) {
  const context = await browser.newContext({
    ...(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {}),
    reducedMotion: reduce ? "reduce" : "no-preference",
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const results = [];
    for (const warm of [false, true]) {
      rows = [];
      started = performance.now();
      const label = (id || "title") + (warm ? " reload" : " cold");
      if (warm) await page.reload({ waitUntil: "domcontentloaded" });
      else await page.goto(origin + "/" + (id ? "#scene=" + id : ""), { waitUntil: "domcontentloaded" });
      const [ready, controlled] = await Promise.all([
        (id ? page.waitForSelector(".dialogue-body,.story-choices")
          : page.waitForFunction(() => {
            const images = document.querySelectorAll(".title-wrap img");
            return images.length > 0 && [...images].every(i => i.complete && i.naturalWidth);
          })).then(elapsed),
        page.waitForFunction(() => !!navigator.serviceWorker.controller).then(elapsed),
      ]);
      // Include post-activation scene caching and speculative media requests.
      await page.waitForTimeout(650);
      for (let i = 0; i < 100 && rows.some(r => r.end === null); i++) await page.waitForTimeout(50);
      assert.deepEqual(errors, []);
      assert(!rows.some(r => r.end === null), "Incomplete response in " + label);
      if (!warm) assert(rows.some(r => r.path === "/"), "No loopback traffic observed");
      const used = await page.evaluate(() => [...document.images].map(i => new URL(i.src, location.href).pathname));
      results.push(summarize(label, ready, controlled, used));
    }
    return results;
  } finally { await context.close(); }
}

let browser;
try {
  browser = await chromium.launch({
    executablePath, proxy: { server: "http://127.0.0.1:" + proxy.address().port },
  });
  const results = [...await run(browser, ""), ...await run(browser, scene)];
  if (process.argv.includes("--json")) console.log(JSON.stringify({ mobile, reduce, results }, null, 2));
  else {
    for (const { label, waterfall } of results) {
      console.log(label);
      console.table(waterfall);
    }
    console.log("Encoded HTTP body bytes, excluding headers. Ready = loaded title images or first dialogue/choice.");
    console.table(results.map(({ waterfall, ...rest }) => rest));
  }
} finally {
  await browser?.close();
  proxy.close();
}
