// node tools/test_cloud_api.mjs [http://127.0.0.1:8788]
// Optional target: local wrangler pages dev, test D1 with cloud/schema.sql.
// Reject non-loopback destinations and redirects.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { onRequest } from "../cloud/functions/api/save.js";
import { createTestD1, schema } from "./cloud_test_db.mjs";

const read = path => readFileSync(new URL("../cloud/" + path, import.meta.url), "utf8");
assert.deepEqual(JSON.parse(read("_routes.json")), {version:1,include:["/api/save"],exclude:[]});
assert.deepEqual(JSON.parse(read("../public/_routes.json")),JSON.parse(read("_routes.json")));
const {db,env} = createTestD1();
const total = () => db.prepare("SELECT bytes FROM save_usage WHERE id=1").get().bytes;
const hex = n => randomBytes(n).toString("hex");
const bytes = n => new Uint8Array(randomBytes(n));
const token = hex(32), login = hex(32), salt = hex(16);
const owner = createHash("sha256").update(token).digest("hex");
const base = "https://example.invalid";
const lookup = {"X-WA2-Login":login};
const user = {...lookup,Authorization:"Bearer "+token};
const other = {Authorization:"Bearer "+hex(32)};
const binary = { "Content-Type":"application/octet-stream" };
const write = {...user,"Content-Type":"application/vnd.wa2.account+octet-stream"};
const create = {...write,"If-None-Match":"*","X-WA2-Salt":salt};
const update = version => ({...write,"If-Match":version});
const history = version => ({...user,"X-WA2-History":version});
const known = version => ({...user,"If-None-Match":version});
const tag = r => r.headers.get("ETag");
const min = bytes(29), current = bytes(7109);
const legacyBytes = min.length+8192;
db.prepare("INSERT INTO saves(owner,version,payload) VALUES(?,?,?)").run(owner,hex(16),min);
db.exec(schema);
assert.equal(total(),legacyBytes);

async function check(origin, send) {
  const call = (method, headers, body) => send(new Request(origin+"/api/save", {
    method,headers:{Origin:origin,...headers},body,redirect:"error",
  }));
  async function request(expected, method, headers=user, body) {
    const response = await call(method,headers,body);
    assert.equal(response.status,expected,method+" expected "+expected+", got "+response.status);
    assert.match(response.headers.get("Cache-Control"),/no-store/);
    assert.match(response.headers.get("Cache-Control"),/no-transform/);
    assert.equal(response.headers.get("Cross-Origin-Resource-Policy"),"same-origin");
    assert(!response.headers.has("Access-Control-Allow-Origin"));
    assert.equal(response.headers.get("X-WA2-Salt"),method==="HEAD" && expected===200 ? salt : null);
    if (expected>=400 || method==="DELETE" || method==="HEAD" || headers["X-WA2-History"]==="list") {
      assert.equal(tag(response),null);
    } else {
      assert.match(tag(response),/^"[0-9a-f]{32}"$/);
    }
    if (expected!==200 || method==="HEAD") assert.equal(await response.text(),"");
    return response;
  }
  async function saved(version, data, headers=user) {
    const result = await request(200,"GET",headers);
    assert.equal(tag(result),version);
    assert.equal(result.headers.get("Content-Type"),binary["Content-Type"]);
    const actual = Buffer.from(await result.arrayBuffer());
    assert.equal(actual.length,data.length);
    assert(actual.equals(data),"ciphertext differs from the committed version");
  }
  async function versions(...versions) {
    const result = await request(200,"GET",history("list"));
    assert.match(result.headers.get("Content-Type"),/^application\/json/);
    assert.deepEqual(await result.json(),{versions});
  }

  await request(401,"GET",lookup);
  await request(401,"GET",{...user,Authorization:"Bearer "+"B".repeat(64)});
  await request(400,"GET",{Authorization:user.Authorization});
  await request(400,"PUT",{Authorization:user.Authorization,...binary,"If-None-Match":"*"},min);
  await request(403,"GET",{...user,Origin:"https://other.invalid"});
  await request(403,"OPTIONS",{Origin:"https://other.invalid"});
  await request(405,"POST");
  await request(404,"GET");
  await request(404,"GET",history("list"));
  await request(404,"HEAD",lookup);
  await request(400,"HEAD",{"X-WA2-Login":"F".repeat(64)});
  await request(400,"HEAD",history("list"));
  await request(400,"GET",history("old"));
  await request(400,"GET",known("*"));
  await request(428,"PUT",write,min);
  await request(428,"DELETE");
  await request(400,"PUT",update("*"),min);
  await request(400,"PUT",{...create,"If-Match":'"'+hex(16)+'"'},min);
  await request(400,"PUT",{...write,"If-None-Match":"*"},min);
  await request(400,"PUT",{...create,"X-WA2-Salt":hex(12)},min);
  await request(415,"PUT",{...create,...binary},min);
  await request(400,"PUT",create,bytes(28));
  await request(413,"PUT",create,bytes(1900001));

  const registrations = await Promise.all([call("PUT",create,min),call("PUT",create,min)]);
  assert.deepEqual(registrations.map(r=>r.status).sort(),[201,409]);
  const first = tag(registrations.find(r=>r.status===201));
  await request(409,"PUT",{...create,...other,"X-WA2-Salt":hex(16)},current);
  await request(200,"HEAD",lookup);
  await saved(first,min);
  await versions();
  assert.equal(tag(await request(304,"GET",known(first))),first);
  await request(400,"GET",{...known(first),...history("list")});
  await request(400,"PUT",{...update(first),"X-WA2-Salt":salt},current);
  await request(415,"PUT",{...update(first),...binary},current);
  for (const wrong of [other,{"X-WA2-Login":hex(32)}]) {
    await request(404,"GET",{...known(first),...wrong});
    await request(412,"PUT",{...update(first),...wrong},current);
    await request(412,"DELETE",{...user,"If-Match":first,...wrong});
  }
  const writes = [current,bytes(5013)];
  const race = await Promise.all(writes.map(body=>call("PUT",update(first),body)));
  assert.deepEqual(race.map(r=>r.status).sort(),[204,412]);
  const winner = race.findIndex(r=>r.status===204), second = tag(race[winner]);
  assert.notEqual(first,second);
  await saved(second,writes[winner],known(first));
  await versions(first);
  await saved(first,min,history(first));
  await request(404,"GET",{...history(first),...other});
  await request(404,"GET",{...history("list"),...other});
  await request(412,"DELETE",{...user,"If-Match":first});
  await request(400,"DELETE",{...user,"If-Match":second},min);
  const large = bytes(1900000);
  const third = tag(await request(204,"PUT",update(second),large));
  await saved(third,large);
  const fourth = tag(await request(204,"PUT",update(third),min));
  await versions(third,second,first);
  const charge = legacyBytes+4*8192+2*min.length+writes[winner].length+large.length;
  if (origin===base) {
    assert.equal(db.prepare("SELECT owner FROM named_saves").get().owner,owner);
    assert.equal(total(),charge);
    db.exec(schema);
    assert.equal(total(),charge,"setup must not reset storage usage");
    db.exec("UPDATE save_usage SET bytes=384000000 WHERE id=1");
    await request(507,"PUT",{...create,"X-WA2-Login":hex(32)},min);
    await request(507,"PUT",update(fourth),current);
    assert.equal(total(),384000000);
    await saved(fourth,min);
    await versions(third,second,first);
  }
  // A same-size replacement of the oldest entry still succeeds at capacity.
  const latest = tag(await request(204,"PUT",update(fourth),bytes(29)));
  if (origin===base) {
    assert.equal(total(),384000000);
    db.prepare("UPDATE save_usage SET bytes=? WHERE id=1").run(charge);
  }
  await versions(fourth,third,second);
  await request(404,"GET",history(first));
  await saved(third,large,history(third));
  await saved(second,writes[winner],history(second));
  await saved(fourth,min,history(fourth));
  await request(204,"DELETE",{...user,"If-Match":latest});
  await request(412,"DELETE",{...user,"If-Match":latest});
  await request(404,"GET");
  await request(404,"GET",history(third));
  await request(404,"HEAD",lookup);
  const fresh = tag(await request(201,"PUT",create,min));
  await versions();
  await request(404,"GET",history(third));
  await request(204,"DELETE",{...user,"If-Match":fresh});
  if (origin===base) {
    assert.equal(total(),legacyBytes);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM named_save_history").get().n,0);
    assert.equal(db.prepare("SELECT owner FROM saves").get().owner,owner);
  }
  console.log(origin,"registration, login, 304, concurrent updates, three backups, isolation and deletion passed");
}

const local = request => onRequest({request,env});
await check(base,local);
const empty = new Request(base+"/api/save",{headers:user});
assert.equal((await onRequest({request:empty,env:{}})).status,503);
for(const [url,extra,status] of [
  [base+"/api/save?token=x",{},400],[base+"/api/save/",{},400],
  ["http://bad.invalid/api/save",{},403],[base+"/api/save",{"Sec-Fetch-Site":"same-site"},403],
  [base+"/api/save",{Range:"bytes=0-1"},400],
]) assert.equal((await local(new Request(url,{headers:{...user,...extra}}))).status,status);
for (const [size,contentLength,status] of [[30,"29",400],[30,"31",400],[1900001,null,413]]) {
  const fields = {...create};
  if (contentLength) fields["Content-Length"]=contentLength;
  assert.equal((await local(new Request(base+"/api/save",{
    method:"PUT",headers:fields,body:bytes(size)
  }))).status,status);
}
for (const [method,limit,fields] of [["GET",80,user],["HEAD",20,lookup],["PUT",10,create]]) {
  const rate = () => local(new Request(base+"/api/save",{
    method,headers:{...fields,"CF-Connecting-IP":"192.0.2."+limit},body:method==="PUT"?min:undefined,
  }));
  for (let i=0;i<limit;i++) assert.equal((await rate()).status,method==="PUT"?(i?409:201):404);
  const response=await rate();
  assert.equal(response.status,429);
  assert.equal(response.headers.get("Retry-After"),"60");
}
db.close();
console.log("Legacy retention, capacity rollback, schema reapplication, burst limits and malformed requests passed");
if (process.argv[2]) {
  const target = new URL(process.argv[2]);
  assert(target.protocol==="http:" && ["127.0.0.1","[::1]"].includes(target.hostname));
  await check(target.origin,r=>fetch(r));
}
