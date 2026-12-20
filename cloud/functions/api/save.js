// The client derives independent login and encryption keys. This endpoint
// handles opaque bytes only. No URL tokens, cookies, redirects or CORS.
const type = "application/octet-stream";
const accountType = "application/vnd.wa2.account+octet-stream";
const tagPattern = /^"[0-9a-f]{32}"$/;
const versionPattern = /^[0-9a-f]{32}$/;
const maxBytes = 1_900_000;
const minBytes = 29;
const methods = "HEAD, GET, PUT, DELETE";
const common = {
  "Cache-Control": "private, no-store, no-transform",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};
function reply(status, headers, body = null) {
  return new Response(body, { status, headers: { ...common, ...headers } });
}

const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
const random = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const digest = async value => hex(new Uint8Array(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
));

// A bounded, best-effort per-isolate burst guard, not a distributed quota.
// No DB write for reads or bad tokens. Rotate the salt with the buckets.
let windowEnd = 0, salt;
const bursts = new Map();
async function limited(ip, create, lookup) {
  if (!ip) return false;
  const now = Date.now();
  if (now >= windowEnd) {
    bursts.clear();
    salt = random();
    windowEnd = now + 60_000;
  }
  const id = await digest(salt + ip);
  let bucket = bursts.get(id);
  if (!bucket) {
    if (bursts.size >= 4096) bursts.delete(bursts.keys().next().value);
    bucket = { requests: 0, creates: 0, lookups: 0 };
    bursts.set(id, bucket);
  }
  return ++bucket.requests > 80 || (create && ++bucket.creates > 10) ||
    (lookup && ++bucket.lookups > 20);
}

// Don't trust Content-Length alone. Stop reading even a chunked request
// at the first byte beyond the cap, before it reaches a D1 binding.
async function readPayload(request) {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && !/^\d+$/.test(declared)) return reply(400);
  const limit = declared === null ? maxBytes : Number(declared);
  if (limit > maxBytes) return reply(413);
  if (limit < minBytes || !request.body) return reply(400);
  const bytes = new Uint8Array(limit);
  const reader = request.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      if (size + step.value.length > limit) {
        void reader.cancel().catch(() => {});
        return reply(declared === null ? 413 : 400);
      }
      bytes.set(step.value, size);
      size += step.value.length;
    }
  } catch {
    return reply(400);
  } finally {
    reader.releaseLock();
  }
  if (size < minBytes || (declared !== null && size !== limit)) return reply(400);
  return size === limit ? bytes.buffer : bytes.buffer.slice(0, size);
}

export async function onRequest({ request, env }) {
  const { method, headers } = request;
  const url = new URL(request.url);
  if (url.pathname !== "/api/save" || url.search) return reply(400);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    return reply(403);
  if ((headers.has("Origin") && headers.get("Origin") !== url.origin) ||
      ![null, "same-origin", "none"].includes(headers.get("Sec-Fetch-Site"))) return reply(403);
  if (!["HEAD","GET","PUT","DELETE"].includes(method)) return reply(405, { Allow: methods });
  const lookup = method === "HEAD";
  const token = /^Bearer ([0-9a-f]{64})$/.exec(headers.get("Authorization") ?? "")?.[1];
  if (!lookup && !token) return reply(401, { "WWW-Authenticate": "Bearer" });
  const login = headers.get("X-WA2-Login"), userSalt = headers.get("X-WA2-Salt");
  const history = headers.get("X-WA2-History");
  if (!/^[0-9a-f]{64}$/.test(login ?? "")) return reply(400);
  if (!env?.SAVES?.prepare) return reply(503);
  const match = headers.get("If-Match"), absent = headers.get("If-None-Match");
  const create = method === "PUT" && absent === "*";
  if (create ? !versionPattern.test(userSalt ?? "") : userSalt !== null) return reply(400);
  if (history !== null && (method !== "GET" || (history !== "list" && !tagPattern.test(history))))
    return reply(400);
  if (lookup || method === "GET") {
    if (match !== null || headers.has("Range")) return reply(400);
    if (absent !== null && (lookup || history !== null || !tagPattern.test(absent))) return reply(400);
  } else {
    if (match === null && absent === null) return reply(428);
    if (create ? match !== null : absent !== null || !tagPattern.test(match ?? ""))
      return reply(400);
  }
  if (method === "PUT") {
    if (headers.get("Content-Type")?.toLowerCase() !== accountType || headers.has("Content-Encoding"))
      return reply(415);
  } else {
    if (headers.has("Content-Length") && headers.get("Content-Length") !== "0") return reply(400);
    // workerd can expose an empty stream on DELETE instead of null.
    if (request.body) {
      const reader = request.body.getReader();
      try {
        if (!(await reader.read()).done) {
          void reader.cancel().catch(() => {});
          return reply(400);
        }
      } catch {
        return reply(400);
      } finally {
        reader.releaseLock();
      }
    }
  }

  try {
    if (await limited(headers.get("CF-Connecting-IP"), create, lookup))
      return reply(429, { "Retry-After": "60" });
    const db = env.SAVES;
    if (lookup) {
      const row=await db.prepare("SELECT salt FROM named_saves WHERE login=?").bind(login).first();
      if (!row) return reply(404);
      if (!versionPattern.test(row.salt)) return reply(503);
      return reply(200, {"X-WA2-Salt":row.salt});
    }
    const owner = await digest(token);
    if (method === "GET") {
      if (history === "list") {
        // A left join distinguishes a new account with no previous saves from
        // an unknown account, without fetching any ciphertext.
        const {results}=await db.prepare(
          "SELECT h.version FROM named_saves s LEFT JOIN named_save_history h ON h.login=s.login " +
          "WHERE s.login=? AND s.owner=? ORDER BY h.seq DESC LIMIT 3"
        ).bind(login,owner).all();
        if (!results.length) return reply(404);
        const versions=[];
        for (const row of results) {
          if (row.version===null) continue;
          if (!versionPattern.test(row.version)) return reply(503);
          versions.push('"'+row.version+'"');
        }
        return reply(200,{"Content-Type":"application/json"},JSON.stringify({versions}));
      }
      // Conditional reads are a single snapshot. On a hit, SQLite does not
      // materialize the blob and D1 never transfers it to the Worker.
      const row = history === null
        ? await db.prepare("SELECT version,CASE WHEN version=? THEN NULL ELSE payload END AS payload " +
            "FROM named_saves WHERE login=? AND owner=?").bind(absent?.slice(1,-1)??"",login,owner).first()
        : await db.prepare("SELECT h.version,h.payload FROM named_save_history h " +
            "JOIN named_saves s ON h.login=s.login WHERE s.login=? AND s.owner=? AND h.version=?")
          .bind(login,owner,history.slice(1,-1)).first();
      if (!row) return reply(404);
      if (!versionPattern.test(row.version)) return reply(503);
      const etag='"'+row.version+'"';
      if (etag===absent) return reply(304,{ETag:etag});
      const body = new Uint8Array(row.payload);
      if (body.length < minBytes || body.length > maxBytes) return reply(503);
      return reply(200, { "Content-Type": type, ETag: etag }, body);
    }
    // Do not split the version check from its mutation. Concurrent saves
    // and deletes can succeed at most once for the same version.
    if (method === "DELETE") {
      const result = await db.prepare("DELETE FROM named_saves WHERE login=? AND owner=? AND version=?")
        .bind(login, owner, match.slice(1,-1)).run();
      return reply(result.meta.changes ? 204 : 412);
    }
    const payload = await readPayload(request);
    if (payload instanceof Response) return payload;
    const version = random();
    const statement = create
      ? db.prepare("INSERT INTO named_saves(login,salt,owner,version,payload) VALUES(?,?,?,?,?) ON CONFLICT(login) DO NOTHING")
        .bind(login, userSalt, owner, version, payload)
      : db.prepare("UPDATE named_saves SET version=?,payload=? WHERE login=? AND owner=? AND version=?")
        .bind(version, payload, login, owner, match.slice(1,-1));
    const result = await statement.run();
    if (!result.meta.changes) return reply(create ? 409 : 412);
    return reply(create ? 201 : 204, { ETag: '"' + version + '"' });
  } catch (error) {
    // Never send database error text or request details to the caller.
    return reply(String(error?.message).includes("save_capacity") ? 507 : 503);
  }
}
