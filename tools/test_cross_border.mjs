// Headless check of the cross-border sea/air solver in app/main.js (no ArcGIS Online: truck legs are
// straight-line estimates). Run from the repo root:  node tools/test_cross_border.mjs
import fs from "fs";
const src = fs.readFileSync("app/main.js", "utf8");
const a = src.indexOf("// ---- Cross-border sea / air"), b = src.indexOf("\nconst truckRate = () =>");
if (a < 0 || b < a) throw new Error("solver block not found in app/main.js");
const net = JSON.parse(fs.readFileSync("app/data/intl_network.json", "utf8"));
globalThis.fetch = async () => ({ ok: true, json: async () => net });
globalThis.window = {}; new Function(fs.readFileSync("app/config.js", "utf8").replace("window.APP_CONFIG", "globalThis.window.APP_CONFIG"))();
const COSTS = window.APP_CONFIG.costs;
const straightKm = (p, q) => { const k = 111.32 * Math.cos((((p.y + q.y) / 2) * Math.PI) / 180); return Math.hypot((p.x - q.x) * k, (p.y - q.y) * 110.57); };
const truckRate = () => COSTS.truckRpPerTonKm ?? 500;
const modeInfo = (id) => window.APP_CONFIG.routeService.travelModes.find((m) => m.id === id) ?? {};
const solveAgol = async () => { throw new Error("offline"); };
// closed straits (same helpers as main.js)
const CPD = JSON.parse(fs.readFileSync("app/data/chokepoints.json", "utf8"));
const od = { closedStraits: new Set() };
const chokepoints = async () => CPD;
const legKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const legVia = (CP, a, b) => CP?.legs?.[legKey(a, b)] ?? [];
const viaClosed = (CP, a, b) => od.closedStraits.size > 0 && legVia(CP, a, b).some((c) => od.closedStraits.has(c));
const cpById = Object.fromEntries(CPD.chokepoints.map((c) => [c.id, c]));
const cpNames = (ids) => (ids ?? []).map((i) => cpById[i]?.name ?? i).join(", ");
const solve = new Function("COSTS", "straightKm", "truckRate", "modeInfo", "solveAgol", "od", "chokepoints", "legVia", "viaClosed", "cpNames",
  src.slice(a, b) + "\nreturn solveCrossBorder;")(COSTS, straightKm, truckRate, modeInfo, solveAgol, od, chokepoints, legVia, viaClosed, cpNames);
const trips = [
  ["SIER Rungkut, Surabaya", 112.772, -7.33, "Jurong, Singapore", 103.72, 1.33],
  ["Cikarang", 107.15, -6.3, "Ho Chi Minh City", 106.75, 10.78],
  ["Lampung Tengah", 105.21, -4.87, "Shanghai", 121.6, 31.2],
  ["Medan", 98.67, 3.59, "Penang", 100.33, 5.41],
  ["Semarang", 110.42, -6.97, "Rotterdam", 4.4, 51.9],
];
const scenarios = (process.argv[2] ?? "").split(";").filter(Boolean).map((x) => x.split(","));  // e.g. "chokepoint5;chokepoint5,chokepoint19"
for (const closed of [[], ...scenarios]) {
  od.closedStraits = new Set(closed);
  if (closed.length) console.log(`--- closed: ${cpNames(closed)}`);
  for (const [on, ox, oy, dn, dx, dy] of trips) for (const m of closed.length ? ["Truck + sea (cross-border)"] : ["Truck + sea (cross-border)", "Truck + air"]) {
    try {
      const r = await solve(m, [{ name: on, x: ox, y: oy }, { name: dn, x: dx, y: dy }], 20);
      const cost = r.legs.reduce((s, l) => s + (l.fixed_rp_ton ?? l.km * truckRate()), 0);
      const via = [...new Set(r.legs.flatMap((l) => l.via ?? []))];
      console.log(`${on} -> ${dn} | ${m} | ${r.attributes.mode_chain} | ${r.attributes.total_km} km, ${r.attributes.hours} h, Rp ${Math.round(cost).toLocaleString("en")}/t${via.length ? ` | via ${cpNames(via)}` : ""}`);
    } catch (e) { console.log(`${on} -> ${dn} | ${m} | ERROR ${e.message}`); }
  }
}
