/* One-command regression sweep: runs the standing probe suite and prints a
 * per-probe PASS/FAIL line. Usage: BASE=http://localhost:4174/ node tools/sweep.mjs */
import { execFileSync } from "node:child_process";

const PROBES = [
  ["_probe73", /fuzz done/],
  ["_reach", /scenes: 218/],
  ["_probe39", /count 0/],
  ["_probe80", /heap/],
  ["_probe82", /auto progressed/],
  ["_probe83", /resize churn ok/],
  ["_probe85", /in-memory storage ok/],
  ["_probe90b", /cursor on choice: pointer/],
  ["_probe92", /click endcard returns to title: true/],
  ["_probe96", /deeplink:/],
  ["_probe98", /edge:/],
  ["_probe100", /fuzz400/],
  ["_probe102", /hole on resume: false/],
  ["_probe105", /sprites before save/],
  ["_probe108", /menu focus lands on: 继续/],
  ["_probe110", /overflow: false/],
  ["_probe113", /offline boot/],
  ["_probe117", /voice replay: 1 -> 2/],
  ["_probe118", /replay rows: [1-9][\s\S]*vico icons: [1-9]/],
  ["_probe119", /ducked: true \| after skip: false/],
  ["_probe120", /fps over 2s: [5-9]\d|\d{3}/],
  ["_probe121", /playing highlight: [1-9][\s\S]*after stop: 0/],
  ["_probe122", /gallery tab label: 背景 \| thumbs: [1-9]/],
  ["_probe123", /before\/hidden\/back: false true false/],
  ["_probe124", /web port · build \d+/],
  ["_probe125", /settings outputs: .*24 字\/秒/],
  ["_probe126", /cn: .+ \| jp: .+ \| lang hook: jp \| html lang: ja \| errs: 0/],
  ["_probe127", /jp choices: 3 \| scene: 2019 \| errs: 0/],
  ["_probe128", /slow-3G first line ms: \d+ ok/],
  ["_probe129", /mash scene: \d+ \| line: true \| errs: 0/],
  ["_probe86", /entries: 10/],
  ["_probe95", /lightbox arrows: .+ -> .+ -> .+/],
  ["_probe106", /count: 477[\s\S]*filtered: [1-9]/],
  ["_probe114", /overflow-y: false/],
  ["_probe115", /landscape game overflow-x: false errors: 0/],
  ["_probe116", /hint reachable at 800px: true/],
  ["_probe130", /sr mirror at choice: 分支：.+/],
  ["_probe131", /fullscreen via menu: true \| via F key: false \| errs: 0/],
  ["_probe132", /manual images: \{"images":2,"unconstrained":0\}/],
  ["_probe133", /soak 60s: picks \d+ \| heap \d+ -> \d+ MB \| errs 0/],
  ["_probe134", /autosave button: 自动档 · (IC|CC|Coda) 章 · \d+/],
  ["_probe135", /no-webaudio: line: true \| errs: 0/],
  ["_probe136", /error panel: true \| after retry title: true/],
  ["_probe137", /short line cue hidden: true[\s\S]*saw truncated line: true \| len: \d+/],
  ["_probe138", /after keyboard expand: false[\s\S]*before click: true \| after click: false/],
  ["_probe139", /extra 5003 bg: .+ \| failed reqs: 0/],
  ["_probe140", /same line expanded: true[\s\S]*auto saw trunc: true[\s\S]*errs: 0/],
  ["_probe141", /skip ran: scene \d+ \| errs 0[\s\S]*skip off ok: true/],
  ["_probe142", /highlight persists across reopen: 1/],
  ["_probe143", /chip at 3001: Coda 章[\s\S]*chip at 1001: IC 章 \| at 2001: CC 章/],
  ["_probe144", /expanded: true/],
  ["_probe145", /sr mirror during movie: 影片播放中：点击跳过/],
  ["_probe146", /ic endcard shown: true \| dismissed: true \| errs: 0/],
  ["_probe147", /2413:card 2517:card 3111:card 3211:card \| errs: 0/],
  ["_probe148", /kb journey: choice picked true \| backlog rows \d+ \| esc closes backlog true \| errs 0/],
  ["_probe149", /keyboard opens lightbox: true/],
  ["_probe150", /lang churn mid-movie: scene \d+ \| errs 0/],
  ["_probe151", /backlog wheel scrolls: true/],
  ["_probe152", /chapters at 390px: overflow-x false \| buttons 3/],
  ["_probe153", /extras at 390px: overflow-x false \| entries 10 \| wheel scrolls (true|false)/],
  ["_probe154", /menu at 844x390: panel overflows vertically: false/],
  ["_probe155", /movie: true \| menu over movie: true \| settings over movie: true \| errs: 0/],
  ["_probe156", /读档 disabled when empty: true \| disabled after save: false/],
  ["_probe157", /loaded scene: 2019 \| errs: 0/],
  ["_probe158", /private-mode play: scene \d+ \| errs 0/],
  ["_probe159", /offline-first boot: blank page (true|false) \| recovers online: true \| errs 0/],
  ["_probe161", /backlog open: true \| outside click closes: true \| menu opens after: true/],
  ["_probe162", /focus trap forward: true \| backward: true/],
  ["_probe163", /settings trap: true \| lightbox trap: true/],
  ["_probe164", /focus blurred on Esc-close: true \| Space advances after close: true/],
  ["_probe165", /settings close restores focus to trigger: true[\s\S]*Enter on 设定 opens settings only: true/],
  ["_probe166", /choices \d+ \| hover idx \d+ \| after click scene \d+ \| choices now 0/],
  ["_probe167", /320x568: title overflow false \| game overflow false \| menu overflow false \| errs 0/],
  ["_probe168", /gallery figures in IC game: 122 \| ic-scope \(<477\): true/],
];

let fail = 0;
for (const [name, want] of PROBES) {
  try {
    const out = execFileSync(process.execPath, [`tools/${name}.mjs`], {
      encoding: "utf-8",
      timeout: 240000,
      env: process.env,
    });
    const ok = want.test(out);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
    if (!ok) {
      fail += 1;
      console.log(out.trim().split("\n").slice(-3).join("\n"));
    }
  } catch (e) {
    fail += 1;
    console.log(`FAIL  ${name}: ${String(e.message).split("\n")[0]}`);
  }
}
console.log(fail === 0 ? "sweep clean" : `sweep: ${fail} failing`);
process.exit(fail === 0 ? 0 : 1);
