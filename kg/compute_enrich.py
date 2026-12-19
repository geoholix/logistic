"""
Derived graph data for the scenario layer (run from repo root: python kg/compute_enrich.py)
1. PASSES_THROUGH: every sea leg (app/data/intl_network.json + network_paths.json) that passes
   a PortWatch chokepoint (kg/raw/enrich/pw_chokepoints.csv) within its radius.
2. Centrality per mode layer (kg/out CONNECTS_TO plus the international SEA/AIR legs): betweenness weighted by km, degree, articulation points (single points of failure)
   and the number of terminals cut off if each articulation point is removed.
Outputs: kg/out_enrich/passes_through.csv, kg/out_enrich/centrality.csv
"""
import csv, json, math
from collections import defaultdict
import networkx as nx

R = {"Malacca Strait": 120, "Singapore Strait": 40, "Sunda Strait": 40, "Lombok Strait": 40, "Makassar Strait": 120,
     "Ombai Strait": 60, "Taiwan Strait": 120, "Luzon Strait": 120, "Balabac Strait": 50, "Mindoro Strait": 60,
     "Torres Strait": 60, "Strait of Hormuz": 60, "Bab el-Mandeb Strait": 60, "Suez Canal": 50, "Cape of Good Hope": 250}
DEFAULT_R = 60

def hav(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))

def densify(path, step_km=10):
    out = [path[0]]
    for a, b in zip(path, path[1:]):
        d = hav(a, b); n = max(1, int(d // step_km))
        out += [[a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n] for i in range(1, n + 1)]
    return out

cps = [r for r in csv.DictReader(open("kg/raw/enrich/pw_chokepoints.csv"))]
cps = [(r["portid"], r["portname"], float(r["lon"]), float(r["lat"])) for r in cps]

intl = json.load(open("app/data/intl_network.json"))
dom = json.load(open("app/data/network_paths.json"))
paths = {}
for k, p in intl["paths"].items():
    if "AIR_" not in k: paths[k] = p   # sea legs only; air legs fly over the straits
for k, p in dom.items():
    a, b = k.split("|")
    if a.startswith(("SEA_", "X_")) and b.startswith(("SEA_", "X_")): paths.setdefault(k, p)

rows = []
for k, p in paths.items():
    pts = densify(p)
    for cid, name, x, y in cps:
        r = R.get(name, DEFAULT_R)
        if min(hav(q, (x, y)) for q in pts[::1]) <= r:
            rows.append((k.split("|")[0], k.split("|")[1], cid, name))
with open("kg/out_enrich/passes_through.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["from_term", "to_term", "chokepoint_id", "chokepoint"]); w.writerows(rows)
cnt = defaultdict(int)
for r in rows: cnt[r[3]] += 1
print("sea legs:", len(paths), "PASSES_THROUGH:", len(rows), dict(sorted(cnt.items(), key=lambda x: -x[1])))

# ---- centrality --------------------------------------------------------------
G = nx.Graph()
name = {}
for t in ("SeaPort", "FerryPort", "Airport", "RailStation"):
    for r in csv.DictReader(open(f"kg/out/entities/{t}.csv")):
        name[r["kg_key"]] = (t, r["name"])
for r in csv.DictReader(open("kg/out/relationships/CONNECTS_TO.csv")):
    G.add_edge(r["from_key"], r["to_key"], km=float(r["km"] or 1), mode=r["mode"])
for r in csv.DictReader(open("kg/out/relationships/TRANSFER_NEAR.csv")):
    G.add_edge(r["from_key"], r["to_key"], km=float(r["distance_km"] or 1), mode="TRANSFER")
# international legs keyed by net_term_id: map SEA_xxxx -> kg_key
tid = {}
for r in csv.DictReader(open("kg/out/entities/SeaPort.csv")):
    if r.get("net_term_id"): tid[r["net_term_id"]] = r["kg_key"]
for a, b, mode, km, *_ in intl["edges"]:
    ka = tid.get(a, a); kb = tid.get(b, b)
    if a in intl["nodes"] and ka not in name: name[ka] = ("Foreign" + mode.title(), intl["nodes"][a][0])
    if b in intl["nodes"] and kb not in name: name[kb] = ("Foreign" + mode.title(), intl["nodes"][b][0])
    G.add_edge(ka, kb, km=float(km), mode=mode + "_INTL")
print("graph:", G.number_of_nodes(), "nodes", G.number_of_edges(), "edges", nx.number_connected_components(G), "components")
# Per-mode layers: mixing ferry, sea, air and rail in one shortest-path graph makes small bridging
# terminals look critical, so betweenness and cut-offs are computed inside each mode's own network.
LAYERS = {"SEA": ("SEA", "SEA_INTL"), "AIR": ("AIR", "AIR_INTL"), "FERRY": ("FERRY",), "RAIL": ("RAIL",)}
out = []
for layer, modes in LAYERS.items():
    L = nx.Graph([(a, b, d) for a, b, d in G.edges(data=True) if d["mode"] in modes])
    if not L.number_of_nodes(): continue
    bc = nx.betweenness_centrality(L, weight="km", normalized=True)
    art = set(nx.articulation_points(L))
    cut = {}
    for v in art:
        H = L.subgraph([n for n in nx.node_connected_component(L, v) if n != v])
        sizes = sorted((len(c) for c in nx.connected_components(H)), reverse=True)
        cut[v] = sum(sizes[1:])
    ranked = sorted(L.nodes, key=lambda n: -bc[n])
    for i, n in enumerate(ranked, 1):
        t, nm = name.get(n, ("", n))
        out.append([layer, n, t, nm, L.degree(n), round(bc[n], 5), i, n in art, cut.get(n, 0)])
    print(layer, L.number_of_nodes(), "nodes;", "top:", [(name.get(n, ("", n))[1], round(bc[n], 3)) for n in ranked[:8]])
    print("   cut-off risk:", sorted(((cut[v], name.get(v, ("", v))[1]) for v in art), reverse=True)[:6])
with open("kg/out_enrich/centrality.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["layer", "kg_key", "type", "name", "degree", "betweenness", "rank_in_layer", "articulation_point", "terminals_cut_off"])
    w.writerows(out)
