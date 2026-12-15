// Multimodal Logistics Explorer — local server.
// Serves app/ and swaps client secrets for app tokens (secrets never reach the browser).
//   APCOP  (ArcGIS Enterprise) → knowledge graph Indonesia_Logistics_KG
//   GIS    (gis.esriindonesia.co.id) → MultimodalRoute geoprocessing service
// Run: npm start   (Node 18+, no npm install needed)
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(REPO, "app");

// --- .env (KEY=VALUE) -------------------------------------------------------
const env = { ...process.env };
const envPath = join(REPO, ".env");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] ??= m[2].replace(/^["']|["']$/g, "");
  }
}
const PORT = Number(env.PORT ?? 8082);
const trim = (u) => (u || "").replace(/\/$/, "");

// Enterprise portals reached with app authentication (client_credentials)
const PORTALS = {
  apcop: { url: trim(env.APCOP_PORTAL_URL), id: env.APCOP_CLIENT_ID, secret: env.APCOP_CLIENT_SECRET },
  gis: { url: trim(env.GIS_PORTAL_URL || "https://gis.esriindonesia.co.id/portal"), id: env.GIS_CLIENT_ID, secret: env.GIS_CLIENT_SECRET },
};
const TIGER = { url: trim(env.TIGER_PORTAL_URL || "https://tiger.maps.arcgis.com"), id: env.TIGER_CLIENT_ID || null };
const ready = (p) => Boolean(p.url && p.id && p.secret);

for (const [k, p] of Object.entries(PORTALS)) console.log(`${k.padEnd(6)} (app auth): ${ready(p) ? "ready" : "incomplete"} · ${p.url || "-"}`);
console.log(`tiger  (user auth, AI assistant): ${TIGER.id ? "client ID set" : "TIGER_CLIENT_ID empty"} · ${TIGER.url}`);

// Hosts the proxy may forward to, and which portal's app token they get
const PROXY_HOSTS = [
  [/^apcop-[a-z0-9-]+\.bd\.esri\.com$/i, "apcop"],
  [/^gis\.esriindonesia\.co\.id$/i, "gis"],
];
const proxyKey = (host) => (PROXY_HOSTS.find(([re, k]) => re.test(host) && ready(PORTALS[k])) ?? [])[1] ?? null;
const readBody = (req) => new Promise((ok, fail) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c)).on("end", () => ok(Buffer.concat(chunks))).on("error", fail);
});

const cache = {};
async function appToken(key) {
  const p = PORTALS[key];
  const c = cache[key];
  if (c && c.expires - Date.now() > 5 * 60_000) return c;
  const body = new URLSearchParams({ client_id: p.id, client_secret: p.secret, grant_type: "client_credentials", expiration: "120", f: "json" });
  const res = await fetch(`${p.url}/sharing/rest/oauth2/token`, { method: "POST", body });
  const json = await res.json();
  if (!json.access_token) throw new Error(json.error?.message || json.error_description || `No token from ${key}`);
  cache[key] = { token: json.access_token, expires: Date.now() + Number(json.expires_in) * 1000, portalUrl: p.url };
  return cache[key];
}

// --- HTTP -----------------------------------------------------------------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css",
  ".json": "application/json", ".geojson": "application/geo+json", ".png": "image/png", ".svg": "image/svg+xml" };
const BLOCKED = /(^|[\\/])(\.env|\..*|server\.m?js|node_modules)([\\/]|$)/;
const sendJson = (res, code, obj) => {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/api/auth-config") {
    return sendJson(res, 200, {
      tiger: { portalUrl: TIGER.url, clientId: TIGER.id },
      // clientId is public (not a secret): used for OAuth user sign-in in the browser
      portals: Object.fromEntries(Object.entries(PORTALS).map(([k, p]) => [k, { portalUrl: p.url || null, clientId: p.id || null, available: ready(p) }])),
    });
  }

  const m = url.pathname.match(/^\/api\/token\/(apcop|gis)$/);
  if (m) {
    const site = req.headers["sec-fetch-site"];
    if (site && site !== "same-origin") return sendJson(res, 403, { error: "forbidden" });
    if (!ready(PORTALS[m[1]])) return sendJson(res, 503, { error: `${m[1]} is not configured in .env` });
    try {
      return sendJson(res, 200, await appToken(m[1]));
    } catch (e) {
      console.error(`[${m[1]}]`, e.message);
      return sendJson(res, 502, { error: e.message });
    }
  }

  // Resource proxy (Esri proxyRules format: /proxy?https://host/path?query): adds the app token server-side,
  // so tokens never reach the browser and the request comes from the same machine that minted the token.
  if (url.pathname === "/proxy") {
    const raw = req.url.slice(req.url.indexOf("?") + 1);
    let target;
    try {
      target = new URL(raw);
    } catch {
      return sendJson(res, 400, { error: "bad proxy url" });
    }
    const key = proxyKey(target.hostname);
    if (target.protocol !== "https:" || !key) return sendJson(res, 403, { error: "host not allowed" });
    try {
      const tok = await appToken(key);
      target.searchParams.delete("token");
      target.searchParams.set("token", tok.token);
      const body = ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req);
      const headers = {};
      for (const h of ["content-type", "accept"]) if (req.headers[h]) headers[h] = req.headers[h];
      const up = await fetch(target, { method: req.method, headers, body });
      const buf = Buffer.from(await up.arrayBuffer());
      res.writeHead(up.status, { "Content-Type": up.headers.get("content-type") ?? "application/octet-stream", "Cache-Control": "no-store" });
      return res.end(buf);
    } catch (e) {
      console.error("[proxy]", target.hostname, e.message);
      return sendJson(res, 502, { error: e.message });
    }
  }

  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = normalize(join(ROOT, rel));
  if (!file.startsWith(ROOT) || BLOCKED.test(rel)) {
    res.writeHead(404); return res.end("Not found");
  }
  try {
    if (!(await stat(file)).isFile()) throw new Error();
    // no-cache: browsers revalidate each load, so code updates show without a hard refresh
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404); res.end("Not found");
  }
}).listen(PORT, "127.0.0.1", () => console.log(`\nOpen http://localhost:${PORT}\n`));
