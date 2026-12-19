"""
Build the enrichment layer of the knowledge graph in the loader's CSV format (run from repo root):
    python kg/build_enrich_kg.py            -> kg/out_enrich/kg/entities/*.csv, relationships/*.csv
Then load it (ArcGIS Pro Python):
    propy.bat kg/load_to_arcgis_knowledge.py --use-pro --src out_enrich/kg --only-new
    propy.bat kg/load_enrich_properties.py --use-pro        (centrality properties on existing terminals)

New entity types: Chokepoint, GatewayPort, PortWatchPort, Service, KEK, Event (+ new Commodity rows)
New relationship types: SEA_LANE, EXPOSED_TO, SAME_AS, SERVES, NEAREST_PORT, PRODUCES, AFFECTS (+ LOCATED_IN rows for KEK)
Needs kg/out_enrich/*.csv from compute_enrich.py and link_enrich.py.
"""
import csv, json, re
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
E, D = ROOT / "kg/raw/enrich", ROOT / "kg/out_enrich"
OUT = D / "kg"
(OUT / "entities").mkdir(parents=True, exist_ok=True); (OUT / "relationships").mkdir(parents=True, exist_ok=True)
rd = lambda p: list(csv.DictReader(open(p, encoding="utf-8")))
slug = lambda s: re.sub(r"[^A-Za-z0-9]+", "_", s).strip("_")

def write(kind, name, rows, cols):
    with open(OUT / kind / f"{name}.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore"); w.writeheader(); w.writerows(rows)
    print(f"{kind[:-1]} {name}: {len(rows)}")

sea = rd(ROOT / "kg/out/entities/SeaPort.csv")
tid = {r["net_term_id"]: r["kg_key"] for r in sea if r.get("net_term_id")}           # SEA_0001 / X_SGSIN -> SEA:...
intl = json.load(open(ROOT / "app/data/intl_network.json"))
def port_ref(i):
    """intl / network term id -> (type, kg_key)."""
    i = i if i.startswith(("SEA_", "AIR_")) else "SEA_" + i
    k = tid.get(i) or tid.get(i[4:])
    return ("SeaPort", k) if k else ("GatewayPort", "GW:" + i)

# ---------------- Chokepoint
mon = defaultdict(dict)
for r in rd(E / "pw_chokepoint_monthly_2025_2026.csv"): mon["chokepoint" + r["cp"][2:]][r["month"]] = r
base = {"chokepoint" + r["cp"][2:]: r for r in rd(E / "pw_chokepoint_baseline_2023.csv")}
cps = []
for r in rd(E / "pw_chokepoints.csv"):
    m = mon.get(r["portid"], {}); last = m.get("2026-11"); b = base.get(r["portid"])
    pct = int(last["transits_vs_2023avg_pct"]) if last else None
    cps.append({"kg_key": r["portid"], "name": r["portname"], "lat": r["lat"], "lon": r["lon"],
                "vessels_per_year": r["vessel_count_total"], "container_vessels": r["vessel_count_container"],
                "tanker_vessels": r["vessel_count_tanker"], "transits_month_2023": b["transits_month_avg_2023"] if b else None,
                "transits_nov_2026": last["transits"] if last else None, "change_vs_2023_pct": pct,
                "status": None if pct is None else "disrupted" if pct <= -40 else "reduced" if pct <= -15 else "normal",
                "source": "IMF PortWatch"})
write("entities", "Chokepoint", cps, list(cps[0]))

# ---------------- GatewayPort (foreign SEA nodes not already SeaPort entities)
gw = [{"kg_key": "GW:" + k, "name": v[0], "country": v[4], "lon": v[2], "lat": v[3], "net_term_id": k}
      for k, v in intl["nodes"].items() if v[1] == "SEA" and v[4] != "ID" and port_ref(k)[0] == "GatewayPort"]
write("entities", "GatewayPort", gw, ["kg_key", "name", "country", "lat", "lon", "net_term_id"])

# ---------------- PortWatchPort + SAME_AS
pw = rd(E / "pw_ports_activity.csv"); conn = {r["id"]: r for r in rd(E / "pw_port_connectivity.csv")}
pwe = []
for p in pw:
    c = conn.get(p["id"], {})
    pwe.append({"kg_key": "PW:port" + p["id"], **{k: p[k] for k in p if k not in ("id",)},
                "connected_ports": c.get("connected_ports"), "partner_countries": c.get("partner_countries"), "source": "IMF PortWatch"})
write("entities", "PortWatchPort", pwe, list(pwe[0]))
same = []
for r in rd(D / "same_as_portwatch.csv"):
    t, k = ("SeaPort", r["kg_key"]) if r["kg_type"] == "SeaPort" else port_ref(r["kg_key"])
    same.append({"from_type": "PortWatchPort", "from_key": "PW:" + r["portwatch_id"], "to_type": t, "to_key": k, "km": r["km"]})
write("relationships", "SAME_AS", same, ["from_type", "from_key", "to_type", "to_key", "km"])

# ---------------- SEA_LANE (international legs) and EXPOSED_TO (port -> chokepoint)
cpid = {r["name"]: r["kg_key"] for r in cps}
passes = defaultdict(list)
for r in rd(D / "passes_through.csv"): passes[tuple(sorted((r["from_term"], r["to_term"])))].append(r["chokepoint"])
lanes = []
for a, b, mode, km, minutes, cost, detail in intl["edges"]:
    if mode != "SEA": continue
    (ta, ka), (tb, kb) = port_ref(a), port_ref(b)
    if ka == kb: continue
    lanes.append({"from_type": ta, "from_key": ka, "to_type": tb, "to_key": kb, "km": km, "minutes": minutes,
                  "cost_rp_ton": cost, "via_chokepoints": "; ".join(sorted(set(passes.get(tuple(sorted((a, b))), [])))), "detail": detail})
write("relationships", "SEA_LANE", lanes, ["from_type", "from_key", "to_type", "to_key", "km", "minutes", "cost_rp_ton", "via_chokepoints", "detail"])
legs = defaultdict(int); via = defaultdict(lambda: defaultdict(int))
for (a, b), cl in passes.items():
    for t in (a, b):
        legs[t] += 1
        for c in set(cl): via[t][c] += 1
allp = defaultdict(int)
for k in (k for k in intl["paths"] if "AIR_" not in k):
    for t in k.split("|"): allp[t] += 1
exp = []
for t, d in via.items():
    ty, key = port_ref(t)
    tot = max(allp.get(t, 0), legs[t])
    for c, n in d.items():
        if c in cpid: exp.append({"from_type": ty, "from_key": key, "to_type": "Chokepoint", "to_key": cpid[c], "legs": n, "share_pct": round(100 * n / tot, 1)})
write("relationships", "EXPOSED_TO", exp, ["from_type", "from_key", "to_type", "to_key", "legs", "share_pct"])

# ---------------- Service + SERVES
svc, serves = [], []
for s in rd(E / "carrier_services_2026.csv"):
    svc.append({"kg_key": "SVC:" + s["service_code"], "name": f'{s["carrier"]} {s["name"]} ({s["service_code"]})', "kind": "Container liner",
                "operator": s["carrier"], "rotation": s["rotation"], "frequency": s["frequency"], "first_sailing": s["first_sailing"], "notes": s["notes"], "source": s["source"]})
for r in rd(D / "services_calls_linked.csv"):
    if r["kg_key"]:
        t, k = ("SeaPort", r["kg_key"]) if r["kg_key"].startswith("SEA:") else port_ref(r["kg_key"])
        serves.append({"from_type": "Service", "from_key": "SVC:" + r["service"], "to_type": t, "to_key": k, "seq": r["seq"], "nm_from_previous": ""})
tr = {r["trayek"]: r for r in rd(E / "tollaut_fy2024_trayek.csv")}
for code, r in tr.items():
    svc.append({"kg_key": "TOL:" + code, "name": f"Tol Laut {code} ({r['home_port']})", "kind": "Tol Laut (subsidised, FY2024 network)",
                "operator": "", "rotation": r["ports_of_call"], "frequency": "", "first_sailing": "", "notes": f"round trip {r['round_trip_nm']} nm",
                "source": "Kepdirjen Hubla jaringan trayek angkutan barang di laut TA 2024"})
for r in rd(D / "tollaut_calls_linked.csv"):
    if r["kg_key"]:
        serves.append({"from_type": "Service", "from_key": "TOL:" + r["trayek"], "to_type": "SeaPort", "to_key": r["kg_key"], "seq": r["seq"], "nm_from_previous": r["nm_from_previous"]})
seen = set(); serves = [s for s in serves if not ((s["from_key"], s["to_key"], s["seq"]) in seen or seen.add((s["from_key"], s["to_key"], s["seq"])))]
write("entities", "Service", svc, list(svc[0]))
write("relationships", "SERVES", serves, ["from_type", "from_key", "to_type", "to_key", "seq", "nm_from_previous"])

# ---------------- KEK + NEAREST_PORT + LOCATED_IN (Province)
prov = {r["name"].lower(): r["kg_key"] for r in rd(ROOT / "kg/out/entities/Province.csv")}
pfix = {"kep. bangka belitung": "kepulauan bangka belitung", "papua barat daya": "papua barat daya"}
kek, near, loc = [], [], []
lk = {r["kek"]: r for r in rd(D / "kek_linked.csv")}
for k in rd(E / "kek_2026.csv"):
    key = "KEK:" + slug(k["name"].replace("KEK ", ""))
    kek.append({"kg_key": key, **{c: k[c] for c in ("name", "regency", "province", "type", "area_ha", "regulation", "lat", "lon", "coord_quality")}})
    l = lk.get(k["name"])
    if l and l["nearest_seaport_key"]:
        near.append({"from_type": "KEK", "from_key": key, "to_type": "SeaPort", "to_key": l["nearest_seaport_key"], "km": l["km"]})
    pk = prov.get(pfix.get(k["province"].lower(), k["province"].lower()))
    if pk: loc.append({"from_type": "KEK", "from_key": key, "to_type": "Province", "to_key": pk})
write("entities", "KEK", kek, list(kek[0]))
write("relationships", "NEAREST_PORT", near, ["from_type", "from_key", "to_type", "to_key", "km"])
write("relationships", "LOCATED_IN", loc, ["from_type", "from_key", "to_type", "to_key"])

# ---------------- Commodity (new rows) + PRODUCES
have = {r["kg_key"] for r in rd(ROOT / "kg/out/entities/Commodity.csv")}
cmap = {"palm_oil_kt_2024": ("Crude palm oil", 1000, 2024), "rubber_kt_2024": ("Rubber", 1000, 2024), "coffee_kt_2024": ("Coffee", 1000, 2024),
        "cocoa_kt_2024": ("Cocoa", 1000, 2024), "sugarcane_kt_2024": ("Sugar cane (sugar)", 1000, 2024), "coconut_kt_2024": ("Coconut (copra)", 1000, 2024),
        "rice_t_2025": ("Rice", 1, 2025)}
write("entities", "Commodity", [{"kg_key": n, "name": n} for n, _, _ in cmap.values() if n not in have], ["kg_key", "name"])
prod = []
for r in rd(D / "province_production.csv"):
    for col, (n, mult, yr) in cmap.items():
        v = float(r[col] or 0) * mult
        if v >= 1000 and r["kg_key"]:
            prod.append({"from_type": "Province", "from_key": r["kg_key"], "to_type": "Commodity", "to_key": n, "tonnes": round(v), "year": yr, "source": "BPS"})
write("relationships", "PRODUCES", prod, ["from_type", "from_key", "to_type", "to_key", "tonnes", "year", "source"])

# ---------------- Event + AFFECTS
ev, aff = [], []
for r in rd(E / "restrictions_events.csv"):
    ev.append({"kg_key": "EV:" + r["id"], "name": r["name"], "kind": r["kind"], "start": r["start"], "end": r["end"],
               "applies_to": r["applies_to"], "scope": r["road_scope"], "daily_window": r["daily_window"], "exempt": r["exempt"],
               "legal_basis": r["legal_basis"], "source": r["source"]})
for k, cs in {"HORMUZ_2026": ["chokepoint6"], "REDSEA_2024_26": ["chokepoint4", "chokepoint1"]}.items():
    for c in cs: aff.append({"from_type": "Event", "from_key": "EV:" + k, "to_type": "Chokepoint", "to_key": c, "effect": "transit collapse" if c == "chokepoint6" else "diversion"})
aff.append({"from_type": "Event", "from_key": "EV:EQ_FLORES_2026", "to_type": "PortWatchPort", "to_key": "PW:port325", "effect": "GDACS red alert"})
pwk = {r["kg_key"] for r in pwe}
for r in rd(E / "pw_disruptions_apac.csv"):
    if r["eventid"] == "1558059": continue  # same as EQ_FLORES_2026
    ev.append({"kg_key": "EV:PW" + r["eventid"], "name": r["name"], "kind": {"TC": "Tropical cyclone", "EQ": "Earthquake", "FL": "Flood", "DR": "Drought"}.get(r["type"], r["type"]),
               "start": r["from"], "end": r["to"], "applies_to": r["country"], "scope": r["severity"], "lat": r["lat"], "lon": r["lon"], "source": "IMF PortWatch / GDACS"})
    for p in re.findall(r"port\d+", r["affected_ports"]):
        if "PW:" + p in pwk: aff.append({"from_type": "Event", "from_key": "EV:PW" + r["eventid"], "to_type": "PortWatchPort", "to_key": "PW:" + p, "effect": r["alert"]})
write("entities", "Event", ev, ["kg_key", "name", "kind", "start", "end", "applies_to", "scope", "daily_window", "exempt", "legal_basis", "lat", "lon", "source"])
write("relationships", "AFFECTS", aff, ["from_type", "from_key", "to_type", "to_key", "effect"])
