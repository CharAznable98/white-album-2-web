// Run against a production preview. Compare the original bytes to the worker
// reply and the buffer passed into the browser's actual audio decoder.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium, firefox, webkit } from "playwright-core";

const base = (process.env.BASE ?? "http://localhost:4174/").replace(/\/?$/, "/");
const chrome = process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
].find(existsSync);
const manifest = await (await fetch(base + "data/manifest.json")).json();
assert(manifest.pcmEffects?.length, "BASE must serve a Pages build with WA2P effects");
const alias = "se/ic/se00000.ogg";
assert.equal(manifest.audioAliases?.[alias], "se/root/se00000.ogg");
// Alias first, then its canonical path. Include the three files with
// nonstandard RIFF lengths, a leading bext chunk, a large trailer and a
// 12 MB sample. These paths exercise mono, stereo and multiple rates.
const cases = [
  alias, "se/root/se00000.ogg", "se/root/se00025.ogg", "se/root/se00130.ogg",
  "se/root/se00141.ogg", "se/root/se00238.ogg", "se/ic/se00592.ogg",
  "se/root/se00696.ogg", "se/root/se01046.ogg",
].map(key => {
  const file = manifest.audioAliases[key] ?? key;
  assert(manifest.pcmEffects.includes(file), "Not a packed effect: " + file);
  const logical = "assets/audio/" + key;
  const wav = readFileSync(new URL("../public/" + logical, import.meta.url));
  const fmt = wav.indexOf("fmt ") + 8;
  const data = wav.indexOf("data", fmt);
  const channels = wav.readUInt16LE(fmt + 2);
  const duration = wav.readUInt32LE(data + 4) / wav.readUInt32LE(fmt + 8);
  const hash = createHash("sha256").update(wav).digest("hex");
  const packed = "assets/audio/" + file.replace(/\.ogg$/, ".bin");
  return { logical, packed, channels, duration, hash };
});

function instrument() {
  window.pcmHash = async raw => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", raw)),
    n => n.toString(16).padStart(2, "0")).join("");
  const AC = window.AudioContext ?? window.webkitAudioContext;
  if (!AC) return;
  const test = window.pcmTest = { replies: [], start: null };
  const buffers = new WeakMap();
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      // Subscribe before the application's onmessage handler can hand
      // the transferable buffer to decodeAudioData and detach it.
      this.addEventListener("message", ({ data }) => {
        if (data?.wav instanceof ArrayBuffer) test.replies.push(window.pcmHash(data.wav));
      });
    }
  };
  const decode = AC.prototype.decodeAudioData;
  AC.prototype.decodeAudioData = function (raw, ...args) {
    // decodeAudioData can detach the input immediately.
    const hash = raw.byteLength >= 4 && new DataView(raw).getUint32(0) === 0x52494646 && window.pcmHash(raw);
    const result = decode.call(this, raw, ...args);
    if (hash) result.then(buffer => buffers.set(buffer, hash), () => {});
    return result;
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    const result = start.apply(this, args);
    const hash = buffers.get(this.buffer);
    if (hash) {
      const meter = this.context.createAnalyser();
      this.connect(meter);
      test.start = { meter, hash, channels: this.buffer.numberOfChannels, duration: this.buffer.duration };
    }
    return result;
  };
}

async function checkPlayback(page) {
  await page.waitForFunction(() => window.__wa2?.line && window.__wa2Audio);
  await page.keyboard.press("Shift");
  await page.waitForFunction(() => window.__wa2Audio.state().ctx === "running");
  await page.evaluate(() => window.__wa2Audio.stopAll());
  const requests = [];
  page.on("request", req => {
    if (req.url().startsWith(base + "assets/audio/se/")) requests.push(req.url().slice(base.length));
  });
  const broken = cases.find(sample => sample.logical.endsWith("/se00141.ogg"));
  await page.route(base + broken.packed, async route => {
    const good = await route.fetch();
    const body = Buffer.from(await good.body());
    body[body.length - 1] ^= 1; // zlib checksum, leaving the geometry untouched
    await route.fulfill({ status: 200, contentType: "application/octet-stream", body });
  }, { times: 1 });
  for (const sample of cases) {
    if (sample === broken) {
      const active = await page.evaluate(async logical => {
        const a = window.__wa2Audio;
        a.stopAll();
        window.pcmTest.start = null;
        await a.playSe(logical, 6, true);
        return !!window.pcmTest.start || a.state().active.some(c => c.key === "se6");
      }, sample.logical);
      assert(!active, "Corrupt compressed audio reached playback");
    }
    const result = await page.evaluate(async ({ logical, measure }) => {
      const a = window.__wa2Audio, test = window.pcmTest;
      a.stopAll();
      test.start = null;
      await a.playSe(logical, 6, true);
      if (!test.start) throw new Error("No decoded WAV scheduled for " + logical);
      const { hash, channels, duration, meter } = test.start;
      const source = a.state().active.find(c => c.key === "se6");
      let peak = 0;
      if (measure) {
        // Verify rendered samples and advancing audio time, in addition
        // to observing a start() call. The test does not use a microphone.
        const data = new Float32Array(meter.fftSize);
        for (let n = 0; n < 100 && !peak; n++) {
          await new Promise(resolve => setTimeout(resolve, 20));
          meter.getFloatTimeDomainData(data);
          for (const value of data) peak = Math.max(peak, Math.abs(value));
        }
      }
      const seconds = a.position("se6", logical)?.seconds;
      a.stopAll();
      return { hash: await hash, channels, duration, peak, seconds,
        logical: source?.url, scheduled: source?.scheduled, replies: await Promise.all(test.replies) };
    }, { logical: sample.logical, measure: sample === cases[0] });
    assert.equal(result.hash, sample.hash, sample.logical);
    assert(result.replies.includes(sample.hash), "Missing matching worker output for " + sample.logical);
    assert.equal(result.logical, sample.logical, "Playback lost the logical effect path");
    assert.equal(result.scheduled, 1);
    assert.equal(result.channels, sample.channels);
    assert(Math.abs(result.duration - sample.duration) < .002, "Unexpected decoded duration for " + sample.logical);
    if (sample === cases[0]) assert(result.peak > .0001 && result.seconds > 0, "Audio did not advance");
  }
  for (const path of new Set(cases.map(sample => sample.packed))) {
    assert.equal(requests.filter(url => url === path).length, 1, path);
  }
  assert(requests.some(url => url.startsWith(broken.packed + "?wa2-retry=")), "Missing clean retry");
  assert(!requests.some(url => /\.ogg(?:\?|$)/.test(url)), "Requested a removed WAV path");
}

async function checkWithoutAudio(page) {
  // Some WebKit test builds ship without any Web Audio API. Test the
  // exported decoder on actual published bytes without pretending to play.
  const bundle = await build({ entryPoints: ["src/engine/pcm.ts"], bundle: true,
    platform: "browser", format: "iife", globalName: "PcmTestDecoder", write: false });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  for (const { packed, hash } of cases) {
    const actual = await page.evaluate(async path => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(path + " HTTP " + response.status);
      const raw = await response.arrayBuffer();
      const result = await window.pcmHash(window.PcmTestDecoder.restoreWave(raw));
      new Uint8Array(raw)[raw.byteLength - 1] ^= 1;
      try { window.PcmTestDecoder.restoreWave(raw); }
      catch { return result; }
      throw new Error("Invalid checksum accepted: " + path);
    }, packed);
    assert.equal(actual, hash, packed);
  }
}

for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: chrome } : {});
  try {
    const page = await browser.newPage({ serviceWorkers: "block", reducedMotion: "reduce" });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(instrument);
    await page.goto(base + "#scene=2003");
    const audio = await page.evaluate(() => !!(window.AudioContext || window.webkitAudioContext));
    if (audio) await checkPlayback(page);
    else await checkWithoutAudio(page);
    assert.deepEqual(errors, []);
    console.log(engine.name(), browser.version(), cases.length, "WA2P cases:",
      audio ? "worker bytes, decoded audio, scheduling, rendered samples, alias and retry verified"
        : "byte restoration and checksum rejection verified, no Web Audio API");
  } finally { await browser.close(); }
}
