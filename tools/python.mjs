import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The WindowsApps python.exe alias may exit without running the script.
const [task,...args]=process.argv.slice(2);
if (!/^[a-z0-9_]+$/i.test(task)) throw new Error("Expected a Python tool name");
const script=fileURLToPath(new URL("./"+task+".py",import.meta.url));
const candidates=process.env.PYTHON ? [process.env.PYTHON]
  : process.platform==="win32" ? ["py","python"] : ["python3","python"];
for(const bin of candidates) {
  const check=spawnSync(bin,["-c","print('ok')"],{encoding:"utf8",windowsHide:true});
  if(check.status!==0 || check.stdout.trim()!=="ok") continue;
  const run=spawnSync(bin,["-B","-X","utf8",script,...args],{stdio:"inherit",windowsHide:true});
  if(run.error) throw run.error;
  process.exit(run.status??1);
}
throw new Error("Cannot find Python. Set PYTHON to the full path of a Python 3 interpreter.");
