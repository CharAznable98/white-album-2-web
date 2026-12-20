import assert from "node:assert/strict";
import {effectiveType,observeStartup,slowStartup} from "../src/engine/network.ts";
import {permitsPreload,permitsConstrainedPreload} from "../src/engine/lookahead.ts";

const origin="https://example.invalid";
const body=(path,bytes,start,end)=>({name:origin+path,transferSize:bytes+300,encodedBodySize:bytes,
  responseStart:start,responseEnd:end});
const app=body("/assets/index-x_2-D.js",146037,426,1795);
const catalog=body("/data/manifest.json?v=1",74822,791,1641);
assert(slowStartup([catalog,app],origin));
assert(!slowStartup([{...app,responseEnd:1280},{...catalog,responseEnd:1270}],origin)); // overlap counts once
assert(!slowStartup([{...app,responseEnd:810},{...catalog,responseStart:5000,responseEnd:5250}],origin));
for(const change of [{transferSize:0},{transferSize:300},{responseStart:0},{encodedBodySize:0},
  {name:origin+"/assets/title.png"},{name:origin+".other/assets/index-x.js"}])
  assert(!slowStartup([{...app,...change}],origin));

globalThis.window=new EventTarget();
globalThis.document={hidden:false};
globalThis.location={origin};
let items=[catalog,app];
globalThis.performance={getEntriesByType:()=>items};
const session=new Map();
globalThis.sessionStorage={getItem:key=>session.get(key),setItem:(k,v)=>session.set(k,v),removeItem:k=>session.delete(k)};
observeStartup();
assert.equal(effectiveType(),"3g");
assert(!permitsPreload() && permitsConstrainedPreload());
const stored=[...session];
items=[];
observeStartup();
assert(permitsConstrainedPreload());
assert.deepEqual([...session],stored);
window.dispatchEvent(new Event("online"));
assert(permitsPreload() && !permitsConstrainedPreload());
assert(!session.size);
session.set(stored[0][0],String(Date.now()-1));
observeStartup();
assert(permitsPreload());
session.set(...stored[0]);
items=[{...app,responseEnd:490}];
observeStartup();
assert(permitsPreload() && !session.size);
items=[catalog,app];
const link=Object.assign(new EventTarget(),{type:"wifi",effectiveType:"4g"});
Object.defineProperty(navigator,"connection",{value:link});
observeStartup();
link.dispatchEvent(new Event("change"));
assert.equal(effectiveType(),"3g");
link.saveData=true;
assert(!permitsPreload() && !permitsConstrainedPreload());
link.saveData=false;
document.hidden=true;
assert(!permitsPreload() && !permitsConstrainedPreload());
document.hidden=false;
link.effectiveType="2g";
assert(!permitsPreload() && !permitsConstrainedPreload());
link.dispatchEvent(new Event("change"));
link.effectiveType="4g";
link.type="cellular";
assert(permitsPreload() && !permitsPreload(true));
console.log("Cold startup throughput, overlapping transfers, cache exclusions and network changes passed");
