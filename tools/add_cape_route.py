"""
Add a Cape of Good Hope alternative to app/data/intl_network.json, so Asia/Indonesia - Europe cargo can
still be routed when the Red Sea (Bab el-Mandeb / Suez) is closed in the app's "closed straits" analysis.

Adds one waypoint node SEA_X_ZACAP "Cape of Good Hope (waypoint)" and, for every SEA node that already has
a lane to a European gateway, a lane node -> waypoint; plus waypoint -> each European gateway.
Paths from searoute-py (Eurostat marnet). Costs/times use the same tariffs as the other international lanes
(config/intl_params.csv: 120 Rp/t-km, 30 km/h, Rp 300,000/t and 24 h per sailing, 48 h border for import/export),
except that the waypoint is not a port call: waypoint -> Europe carries no fixed charge and no port time.
Run (needs searoute):  python tools/add_cape_route.py app/data/intl_network.json
Then re-run kg/compute_enrich.py, kg/build_enrich_kg.py and tools/build_chokepoints.py.
"""
import json, sys
import searoute as sr

RATE, FIXED, KMH, LEG_MIN, BORDER_MIN = 120, 300000, 30, 1440, 2880
WP, WP_XY = "SEA_X_ZACAP", (18.47, -34.36)
path_file = sys.argv[1] if len(sys.argv) > 1 else "app/data/intl_network.json"
net = json.load(open(path_file))
nodes, edges, paths = net["nodes"], net["edges"], net["paths"]
# idempotent: drop a previous run
edges[:] = [e for e in edges if WP not in (e[0], e[1])]
for k in [k for k in paths if WP in k]: del paths[k]
nodes[WP] = ["Cape of Good Hope (waypoint)", "SEA", WP_XY[0], WP_XY[1], "ZA", None]

eu = [k for k, v in nodes.items() if v[1] == "SEA" and v[4] in ("NL", "DE")]
asia = sorted({e[0] if e[1] in eu else e[1] for e in edges if e[2] == "SEA" and (e[0] in eu) != (e[1] in eu)})
def route(a, b):
    r = sr.searoute(list(a), list(b), units="km")
    return [[round(x, 4), round(y, 4)] for x, y in r["geometry"]["coordinates"]], r["properties"]["length"]
def add(a, b, waypoint_leg):
    pa, pb = (nodes[a][2], nodes[a][3]), (nodes[b][2], nodes[b][3])
    coords, km = route(pa, pb)
    km = round(km, 1)
    if waypoint_leg:   # waypoint -> Europe: no call, no fixed charge, no port time
        minutes, cost, detail = round(km / KMH * 60), round(km * RATE), "INTL transit via Cape of Good Hope (no call)"
    else:
        border = nodes[a][4] == "ID" or nodes[b][4] == "ID"
        minutes = round(km / KMH * 60 + LEG_MIN + (BORDER_MIN if border else 0))
        cost = round(km * RATE + FIXED)
        detail = "INTL import/export via Cape of Good Hope" if border else "INTL transit via Cape of Good Hope"
    edges.append([a, b, "SEA", km, minutes, cost, detail])
    paths[f"{a}|{b}" if a < b else f"{b}|{a}"] = coords if a < b else coords[::-1]
for a in asia: add(a, WP, False)
for b in eu: add(WP, b, True)
json.dump(net, open(path_file, "w"), separators=(",", ":"))
print(f"waypoint lanes: {len(asia)} from Asia/Indonesia, {len(eu)} to Europe -> {path_file}")
