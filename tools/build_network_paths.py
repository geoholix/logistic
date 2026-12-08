"""
Export the line geometry of the multimodal network's costed connections (sea, ferry, rail, air)
so the app can draw knowledge graph CONNECTS_TO links along their real paths instead of straight lines.
  in : SupplyChain/data/network/multimodal.gpkg  (sea_edges, ferry_edges, rail_edges, air_edges)
  out: app/data/network_paths.json  {"SEA_0119|SEA_0191": [[lon, lat], ...], ...}  (key = terminal ids, sorted)
The graph's facilities carry the same terminal ids in their net_term_id property.
Run: python tools/build_network_paths.py [path-to-multimodal.gpkg]
"""
import json, math, sqlite3, struct, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
GPKG = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "SupplyChain/data/network/multimodal.gpkg"
OUT = HERE / "app/data/network_paths.json"
TOL = {"sea_edges": 0.01, "ferry_edges": 0.002, "rail_edges": 0.002, "air_edges": 0.02}  # degrees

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

def line(blob):
    env = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[(blob[3] >> 1) & 7]
    w = blob[8 + env:]
    bo = "<" if w[0] == 1 else ">"
    t, k = struct.unpack(bo + "II", w[1:9])
    dim = 3 if t > 1000 else 2
    v = struct.unpack(bo + "d" * (k * dim), w[9:9 + 8 * k * dim])
    return [[v[i * dim], v[i * dim + 1]] for i in range(k)]

con = sqlite3.connect(GPKG)
paths, counts = {}, {}
for table, tol in TOL.items():
    for blob, a, b in con.execute(f"SELECT geom, from_term, to_term FROM {table}"):
        pts = rdp(line(blob), tol)
        if a > b: a, b, pts = b, a, pts[::-1]
        paths[f"{a}|{b}"] = [[round(x, 4), round(y, 4)] for x, y in pts]
        counts[table] = counts.get(table, 0) + 1
OUT.parent.mkdir(parents=True, exist_ok=True)
json.dump(paths, open(OUT, "w"), separators=(",", ":"))
print(counts, f"→ {OUT} ({OUT.stat().st_size // 1024} KB)")
