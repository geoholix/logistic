"""
Export the sea + air part of the multimodal network (domestic Kemenhub legs + the international legs of
SupplyChain Phase 3, scripts 16-17) for the app's cross-border routing (main.js solveCrossBorder).
  in : SupplyChain/data/network/multimodal.gpkg  (terminals, sea_edges, air_edges, intl_sea_edges, intl_air_edges)
  out: app/data/intl_network.json
       {"nodes": {term_id: [name, mode, lon, lat, country, city]},
        "edges": [[from_term, to_term, mode, km, minutes, cost_rp_ton, detail], ...],
        "paths": {"A|B": [[lon, lat], ...]}}   (key = terminal ids sorted; path runs from the smaller id)
Edge minutes/costs are the network's own (config/cost_parameters.csv); international legs already include the
per-leg port-call or flight fixed part and, on border-crossing legs, customs time.
Run: python tools/build_intl_network.py [path-to-multimodal.gpkg]    (standard library only)
Then run tools/build_sea_paths.py: it smooths the sea paths written here (and adds the KG sea-link paths).
"""
import json, math, sqlite3, struct, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
GPKG = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "SupplyChain/data/network/multimodal.gpkg"
OUT = HERE / "app/data/intl_network.json"
TABLES = {"sea_edges": 0.01, "air_edges": 0.05, "intl_sea_edges": 0.03, "intl_air_edges": 0.1}  # RDP tolerance, degrees


def rdp(pts, tol):
    if len(pts) < 3: return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1
    n = math.hypot(dx, dy) or 1e-12
    dmax, idx = 0, 0
    for i in range(1, len(pts) - 1):
        d = abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / n
        if d > dmax: dmax, idx = d, i
    if dmax <= tol: return [pts[0], pts[-1]]
    return rdp(pts[: idx + 1], tol)[:-1] + rdp(pts[idx:], tol)


def coords(blob):
    """GeoPackage geometry blob -> list of [x, y] (Point or LineString)."""
    env = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[(blob[3] >> 1) & 7]
    w = blob[8 + env:]
    bo = "<" if w[0] == 1 else ">"
    t = struct.unpack(bo + "I", w[1:5])[0]
    dim = 3 if t > 1000 else 2
    if t % 1000 == 1:
        x, y = struct.unpack(bo + "dd", w[5:21]); return [[x, y]]
    k = struct.unpack(bo + "I", w[5:9])[0]
    v = struct.unpack(bo + "d" * (k * dim), w[9:9 + 8 * k * dim])
    return [[v[i * dim], v[i * dim + 1]] for i in range(k)]


con = sqlite3.connect(f"file:{GPKG}?mode=ro", uri=True)
layers = {r[0] for r in con.execute("SELECT table_name FROM gpkg_contents")}
cols = {r[1] for r in con.execute("PRAGMA table_info(terminals)")}
sel = ", ".join(c if c in cols else f"NULL AS {c}" for c in ["term_id", "name", "mode", "country", "city"])
nodes = {}
for tid, name, mode, cty, city, blob in con.execute(f"SELECT {sel}, geom FROM terminals WHERE mode IN ('SEA','AIR')"):
    (x, y), = coords(blob)
    nodes[tid] = [name, mode, round(x, 5), round(y, 5), cty or "ID", city]

edges, paths, counts = [], {}, {}
for table, tol in TABLES.items():
    if table not in layers:
        print("skip (missing):", table); continue
    tcols = {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
    det = "detail" if "detail" in tcols else "NULL"
    for a, b, mode, km, mins, cost, d, blob in con.execute(
            f"SELECT from_term, to_term, mode, length_km, time_min, cost_rp_ton, {det}, geom FROM {table}"):
        if a not in nodes or b not in nodes:
            continue
        edges.append([a, b, mode, round(km, 1), round(mins), round(cost), d or ""])
        pts = rdp(coords(blob), tol)
        if a > b: a, b, pts = b, a, pts[::-1]
        paths[f"{a}|{b}"] = [[round(x, 3), round(y, 3)] for x, y in pts]
        counts[table] = counts.get(table, 0) + 1

used = {e[0] for e in edges} | {e[1] for e in edges}
nodes = {k: v for k, v in nodes.items() if k in used}
OUT.parent.mkdir(parents=True, exist_ok=True)
json.dump({"source": str(GPKG.name), "nodes": nodes, "edges": edges, "paths": paths}, open(OUT, "w"), separators=(",", ":"))
print(counts, "nodes:", len(nodes), f"-> {OUT} ({OUT.stat().st_size // 1024} KB)")
