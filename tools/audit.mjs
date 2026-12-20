/** full audit: standing probes → acceptance checkpoint → dist size gate. */
import { execSync } from "node:child_process";

const base = process.env.BASE ?? "http://localhost:4174/";
const run = (cmd) => {
  try {
    return execSync(cmd, {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf-8",
      env: { ...process.env, BASE: base },
    });
  } catch (e) {
    return e?.stdout ?? String(e);
  }
};

const sweep = run("node tools/sweep.mjs");
const sweepOk = sweep.includes("sweep clean");
const accept = run("node tools/accept.mjs");
const acceptOk = accept.includes("accept done");
const dist = run("node tools/check_dist.mjs");
const distOk = dist.includes("over-limit 0");
console.log(
  `audit: sweep ${sweepOk ? "PASS" : "FAIL"} | accept ${acceptOk ? "PASS" : "FAIL"} | dist ${distOk ? "PASS" : "FAIL"}`,
);
console.log(dist.trim().split("\n").slice(-1)[0]);
process.exit(sweepOk && acceptOk && distOk ? 0 : 1);
