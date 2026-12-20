// node tools/test_chinese.mjs [--archive [GAME_DIR or path/to/ck-gal.pak]]
// The optional archive check uses the extractor in memory and never rewrites public.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cleanText } from "../src/engine/text.ts";

const root = new URL("../", import.meta.url);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const read = name => utf8.decode(readFileSync(new URL(name, root)));
const data = name => read("public/data/" + name);
const scripts = JSON.parse(data("manifest.json")).scripts.root;
const cells = new Set(read("tools/chinese.txt").replace(/[\r\n]/g, ""));
const count = { scripts: scripts.length, scenes: 0, line: 0, characters: 0, speaker: 0, choice: 0 };
const known = { hiddenSpeaker: 0, puzzled: 0, intentionalKana: 0, hot: 0, removedDEL: 0, literalPipe: 0 };
const errors = [];
const kana = new Map([["2410:179", "あいうえお"], ["3022:58", "お義母さん"]]);

for (const scene of scripts) {
  const { ops } = JSON.parse(data("scenario/" + scene + ".json"));
  const tokens = scope => data("scripts/" + scope + "/" + scene + ".txt").split(",");
  const cn = tokens("root"), jp = tokens("root_jp");
  assert.equal(cn.length, jp.length, scene + " token count differs from original");
  if (ops.some(op => op.t === "line")) count.scenes++;

  function inspect(kind, index) {
    const key = scene + ":" + index;
    const fail = reason => errors.push(key + " " + kind + " " + reason);
    const raw = cn[index];
    count[kind]++;
    if (!raw || jp[index] == null) return fail("missing source token");
    const text = cleanText(raw);
    if (!text || (kind === "choice" && !text.replace(/^[０-９0-9]+[．.]\s*/, ""))) fail("empty display");
    if (kind === "line") count.characters += text.length;
    // Independent projection: only script formatting and this one patch DEL
    // may disappear. Ruby text remains available in the plain-text transcript.
    let source = raw;
    if (key === "2411:242" && raw.endsWith("吧\x7f」")) {
      source = raw.replace("\x7f", "");
      known.removedDEL++;
    }
    const plain = source.replace(/<R([^>|]+)\|([^>]*)>/g, "$1（$2）")
      .replace(/<[Ww]\d+>|<[FS]\d+|>|\\k/g, "");
    // The patch has one bare opening style bracket before the second line.
    const expected = key === "2002:378" ? plain.replace("\n<你", "\n你") : plain;
    if (text !== expected.trim()) fail("unaccounted text loss or formatting");
    if (/[\p{C}&&[^\n]]/v.test(source) || /[\p{C}&&[^\n]]/v.test(text)) fail("unexpected control or private-use code");
    if (/[�□■?]|锟斤拷|屯屯|鈥|銆|锛|浣犲ソ|Ã.|Â.|â€/.test(source)) fail("replacement or mojibake signature");
    if (/[<>\\]/.test(text)) fail("residual markup");
    for (const c of text) {
      if (/\p{sc=Han}/u.test(c) && !cells.has(c)) fail("outside patch glyph table U+" + c.codePointAt(0).toString(16));
    }
    if (/[\p{sc=Hiragana}\p{sc=Katakana}]/u.test(text)) {
      const quote = kana.get(key);
      if (quote && text.includes(quote) && !/[\p{sc=Hiragana}\p{sc=Katakana}]/u.test(text.replace(quote, ""))) known.intentionalKana++;
      else fail("possible Japanese fallback");
    }
    if (/？{3,}/.test(text)) {
      if (kind === "speaker" && text === "？？？") known.hiddenSpeaker++;
      else if (["1006:2650", "3003:224"].includes(key) && text === "「？？？」") known.puzzled++;
      else fail("question-mark run");
    }
    if (text.includes("烫烫")) {
      if (key === "3003:801" && text === "「烫烫烫…」" && cleanText(jp[index]) === "「あちっ…」") known.hot++;
      else fail("repeated filler glyph");
    }
    if (text.includes("|")) {
      if (key === "3201:51" && text.includes("Ｅｎｓｅｍｂｌｅ|増刊号") && text.split("|").length === 2) known.literalPipe++;
      else fail("possible unparsed ruby delimiter");
    }
  }

  for (const op of ops) {
    if (op.t === "line" || (op.t === "speaker" && op.token !== 0)) inspect(op.t, op.token);
    if (op.t === "choice") for (const option of op.options) inspect("choice", option.token);
  }
}
console.log("Chinese scenario audit", count, "Known source exceptions", known);
assert.equal(errors.length, 0, errors.slice(0, 20).join("\n"));
assert.deepEqual(count, { scripts: 187, scenes: 182, line: 71135, characters: 1695650, speaker: 45788, choice: 65 });

if (process.argv[2] === "--archive") {
  const run=spawnSync(process.env.PYTHON || (process.platform === "win32" ? "py" : "python3"), ["-B", "-X", "utf8", "-c", String.raw`
import sys, json
sys.path.insert(0, sys.argv.pop(1))
from game_paths import game_args, game_parser
from extract2 import read_scripts, decode_script
args = game_args(game_parser("Verify Chinese script exports against ck-gal.pak"), allow_archive=True)
files = read_scripts(args.archive)
names = {s + ".txt" for s in json.loads((args.out/"data/manifest.json").read_bytes())["scripts"]["root"]}
assert names == {n for n in files if n.endswith(".txt")}
for name in sorted(names):
    actual = (args.out/"data/scripts/root"/name).read_bytes()
    assert decode_script(files[name], True).encode("utf8") == actual, name
print("Chinese archive matches all", len(names), "exported scripts")
`, fileURLToPath(new URL("./", import.meta.url)), ...process.argv.slice(3)], { stdio: "inherit" });
  if(run.error) throw run.error;
  if(run.status!==0) process.exitCode=run.status??1;
}
