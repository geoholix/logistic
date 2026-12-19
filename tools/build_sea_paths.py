"""
Make the app's sea lanes follow the sea instead of cutting across land or overshooting a port.
  1. Knowledge-graph sea links that have no network path (kg/raw/foreign_sea_links.csv: Indonesia, Singapore and
     Malaysia ports) get a searoute path (Eurostat marnet) -> app/data/network_paths.json, keyed by the ports'
     net_term_id like the other links ("SEA_0017|X_SGSIN").
  2. Every sea path in app/data/network_paths.json and app/data/intl_network.json is smoothed by line of sight:
     from each vertex the path jumps to the farthest later vertex that a straight line reaches without crossing land
     (Natural Earth 10 m land, eroded ~400 m so lines may hug the coast). This removes the marnet "overshoot and
     turn back" at ports and the 0.05-degree grid staircase of the domestic lanes. Leg km and costs are unchanged
     (they come from the network); only the drawn line changes.
Run: pip install searoute shapely
     python tools/build_sea_paths.py [path-to-ne_10m_land.geojson]   (default ../SupplyChain/data/raw/ne_10m_land.geojson)
"""
import csv, json, sys
from pathlib import Path
import numpy as np
import searoute as sr
import shapely
from shapely.geometry import shape, box, LineString

HERE = Path(__file__).resolve().parent.parent
LAND = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "SupplyChain/data/raw/ne_10m_land.geojson"
NP, XN = HERE / "app/data/network_paths.json", HERE / "app/data/intl_network.json"
ERODE, LOOKAHEAD = 0.004, 150  # degrees (~400 m); max vertices skipped in one jump

# ---- land, clipped to the region the network uses, simplified and eroded once ----
region = box(-12, -50, 180, 62)
polys = []
for f in json.load(open(LAND, encoding="utf-8"))["features"]:
    # explode first: eroding Natural Earth's giant world MultiPolygon in one piece silently drops most of it
    for part in shapely.get_parts(shape(f["geometry"])):
        if not part.intersects(region):
            continue
        g = shapely.make_valid(part.intersection(region).simplify(0.002)).buffer(-ERODE)
        if not g.is_empty:
            polys.extend(p for p in shapely.get_parts(g) if p.geom_type == "Polygon")
# cut big polygons into 1-degree tiles: an intersects test against a tile is far cheaper than against a continent
tiles = []
for g in polys:
    x0, y0, x1, y1 = g.bounds
    if x1 - x0 <= 1 and y1 - y0 <= 1:
        tiles.append(g); continue
    cells = [box(x, y, x + 1, y + 1) for x in range(int(np.floor(x0)), int(np.ceil(x1))) for y in range(int(np.floor(y0)), int(np.ceil(y1)))]
    for piece in shapely.intersection(g, np.array(cells, dtype=object)):
        if not piece.is_empty:
            tiles.extend(getattr(piece, "geoms", [piece]))
polys = [p for p in tiles if p.geom_type == "Polygon"]
tree = shapely.STRtree(polys)
print("land polygons:", len(polys))


def densify(pts, step=0.05):
    """Insert points every ~5 km so a line can join a long lane segment partway (marnet has few vertices)."""
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        k = int(max(abs(b[0] - a[0]), abs(b[1] - a[1])) / step)
        out.extend([a[0] + (b[0] - a[0]) * t / (k + 1), a[1] + (b[1] - a[1]) * t / (k + 1)] for t in range(1, k + 1))
        out.append(b)
    return out


def smooth(pts):
    """Line-of-sight simplification of a (densified) sea path; keeps first and last point."""
    pts = densify(pts)
    if len(pts) < 3:
        return pts
    P = np.asarray(pts, float)
    out, i, n = [pts[0]], 0, len(pts)
    while i < n - 1:
        js = np.arange(min(n - 1, i + LOOKAHEAD), i, -1)
        lines = shapely.linestrings(np.stack([np.repeat(P[i:i + 1], len(js), 0), P[js]], 1))
        hit = set(tree.query(lines, predicate="intersects")[0].tolist())
        k = next((k for k in range(len(js)) if k not in hit), len(js) - 1)  # farthest clear; else the next vertex
        i = int(js[k])
        out.append(pts[i])
    return [[round(x, 4), round(y, 4)] for x, y in out]


# ---- 1. KG sea links without a network path ----
ports = {r["kg_key"]: r for r in csv.DictReader(open(HERE / "kg/out/entities/SeaPort.csv", encoding="utf-8"))}
paths = json.load(open(NP, encoding="utf-8"))
added = 0
for r in csv.DictReader(open(HERE / "kg/raw/foreign_sea_links.csv", encoding="utf-8")):
    a, b = ports.get(r["from_key"]), ports.get(r["to_key"])
    if not a or not b or not a["net_term_id"] or not b["net_term_id"]:
        print("skip (no port / net_term_id):", r["from_key"], r["to_key"]); continue
    ta, tb = a["net_term_id"], b["net_term_id"]
    pa, pb = [float(a["lon"]), float(a["lat"])], [float(b["lon"]), float(b["lat"])]
    if ta > tb:
        ta, tb, pa, pb = tb, ta, pb, pa
    route = sr.searoute(pa, pb, units="km")["geometry"]["coordinates"]
    paths[f"{ta}|{tb}"] = [pa] + [list(c) for c in route[1:-1]] + [pb]
    added += 1

# ---- 2. smooth all sea paths ----
is_sea = lambda k: all(t.startswith(("SEA_", "X_")) for t in k.split("|"))
n1 = 0
for k in list(paths):
    if is_sea(k):
        paths[k] = smooth(paths[k]); n1 += 1
json.dump(paths, open(NP, "w"), separators=(",", ":"))
print(f"network_paths.json: {added} KG sea links added, {n1} sea paths smoothed")

if XN.exists():
    net = json.load(open(XN, encoding="utf-8"))
    sea_keys = {"|".join(sorted(e[:2])) for e in net["edges"] if e[2] == "SEA"}
    n2 = 0
    for k in sea_keys:
        if k in net["paths"]:
            net["paths"][k] = smooth(net["paths"][k]); n2 += 1
    json.dump(net, open(XN, "w"), separators=(",", ":"))
    print(f"intl_network.json: {n2} sea paths smoothed")
