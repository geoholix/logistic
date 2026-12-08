"""
Build a compact rail network for the browser from Kemenhub RELKA_LN (railway lines).
  in : SupplyChain/data/raw/kemenhub/kereta__RELKA_LN.geojson
  out: app/data/rail_graph.json  {nodes: [[lon, lat], ...], edges: [[i, j, km], ...]}
Active (STAT_OPS 1) and not-recorded (0) tracks are used; inactive (2) are left out.
Lines are simplified (~30 m), joined where their ends meet within 150 m, so the app can find
the shortest track path between two rail terminals (Dijkstra) and draw it on the map.
Also adds the track geometry of the rail freight relations from the multimodal network
(SupplyChain/data/network/multimodal.gpkg, layer rail_edges), which bridges gaps in RELKA_LN
(e.g. Randublatung – Cepu on the Semarang – Surabaya north line).
Run: python tools/build_rail_graph.py [path-to-RELKA_LN.geojson] [path-to-multimodal.gpkg]
"""
import json, math, sqlite3, struct, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "SupplyChain/data/raw/kemenhub/kereta__RELKA_LN.geojson"
GPKG = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE.parent / "SupplyChain/data/network/multimodal.gpkg"
OUT = HERE / "app/data/rail_graph.json"

def gpkg_lines(path, table="rail_edges"):
    """LineStrings from a GeoPackage table (GPKG binary header + WKB)."""
    if not Path(path).exists(): return []
    out = []
    for (blob,) in sqlite3.connect(path).execute(f"SELECT geom FROM {table}"):
        flags = blob[3]
        env = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[(flags >> 1) & 7]
        wkb = blob[8 + env:]
        bo = "<" if wkb[0] == 1 else ">"
        gtype, n = struct.unpack(bo + "II", wkb[1:9])
        if gtype % 1000 != 2: continue
        dim = 3 if gtype > 1000 else 2
        vals = struct.unpack(bo + "d" * (n * dim), wkb[9:9 + 8 * n * dim])
        out.append([[vals[i * dim], vals[i * dim + 1]] for i in range(n)])
    return out
TOL = 0.0003      # simplification tolerance (deg, ~30 m)
SNAP_KM = 2.0     # join dangling line ends this close to another track
# Corridors in service whose segments are partly coded inactive (STAT_OPS 2) in RELKA_LN
KEEP_LINES = {"Gundih - Surabaya Pasar Turi"}

def km(a, b):
    k = 111.32 * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * k, (a[1] - b[1]) * 110.57)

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

g = json.load(open(SRC, encoding="utf-8"))
nodes, index, edges = [], {}, {}
def node(p):
    key = (round(p[0], 4), round(p[1], 4))
    if key not in index:
        index[key] = len(nodes); nodes.append([round(p[0], 5), round(p[1], 5)])
    return index[key]
def edge(i, j):
    if i == j: return
    a, b = min(i, j), max(i, j)
    edges[(a, b)] = round(km(nodes[a], nodes[b]), 3)

ends = []
for f in g["features"]:
    props = f["properties"]
    if not f.get("geometry") or (props.get("STAT_OPS") == 2 and props.get("LINTASID") not in KEEP_LINES): continue
    geom = f["geometry"]
    parts = geom["coordinates"] if geom["type"] == "MultiLineString" else [geom["coordinates"]]
    for part in parts:
        pts = rdp([c[:2] for c in part], TOL)
        ids = [node(p) for p in pts]
        for i, j in zip(ids, ids[1:]): edge(i, j)
        ends += [ids[0], ids[-1]]

# rail freight relations of the multimodal network (cleaned, continuous track)
extra = 0
for line in gpkg_lines(GPKG):
    pts = rdp(line, TOL)
    ids = [node(p) for p in pts]
    for i, j in zip(ids, ids[1:]): edge(i, j)
    ends += [ids[0], ids[-1]]; extra += 1
print(f"{extra} rail relations added from {GPKG.name}")

# join dangling line ends to the nearest other node within SNAP_KM (grid index)
cell = 0.002
grid = {}
for i, (x, y) in enumerate(nodes): grid.setdefault((int(x / cell), int(y / cell)), []).append(i)
deg = {}
for a, b in edges: deg[a] = deg.get(a, 0) + 1; deg[b] = deg.get(b, 0) + 1
joined = 0
for e in set(ends):
    if deg.get(e, 0) > 1: continue
    x, y = nodes[e]; cx, cy = int(x / cell), int(y / cell)
    best, bd = None, SNAP_KM
    for gx in range(cx - 1, cx + 2):
        for gy in range(cy - 1, cy + 2):
            for j in grid.get((gx, gy), []):
                if j == e or (min(e, j), max(e, j)) in edges: continue
                d = km(nodes[e], nodes[j])
                if d < bd: best, bd = j, d
    if best is not None: edge(e, best); joined += 1

# Lines that touch mid-way (stations, junctions) often have separate vertices a few metres apart:
# link every pair of nodes within MERGE_KM so the network is continuous
MERGE_KM = 0.3
merged = 0
for (gx, gy), ids in grid.items():
    near = [j for dx in (-1, 0, 1) for dy in (-1, 0, 1) for j in grid.get((gx + dx, gy + dy), [])]
    for i in ids:
        for j in near:
            if i < j and (i, j) not in edges and km(nodes[i], nodes[j]) < MERGE_KM:
                edge(i, j); merged += 1
print(f"{merged} near-coincident node pairs linked")

OUT.parent.mkdir(parents=True, exist_ok=True)
json.dump({"source": "Kemenhub RELKA_LN (active + not recorded)", "nodes": nodes,
           "edges": [[a, b, d] for (a, b), d in edges.items()]}, open(OUT, "w"), separators=(",", ":"))
print(f"{len(nodes)} nodes, {len(edges)} edges, {joined} ends joined → {OUT} ({OUT.stat().st_size // 1024} KB)")
