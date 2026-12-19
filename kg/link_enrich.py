"""
Join the enrichment data to knowledge-graph entities (run from repo root: python kg/link_enrich.py).
Writes kg/out_enrich/: same_as_portwatch.csv, tollaut_calls_linked.csv, services_calls_linked.csv,
kek_linked.csv, province_production.csv, and prints a coverage report per scenario.
"""
import csv, json, math, re, unicodedata
def hav(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2-lat1)/2)**2 + math.cos(lat1)*math.cos(lat2)*math.sin((lon2-lon1)/2)**2
    return 6371*2*math.asin(math.sqrt(h))
norm = lambda s: re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKD", s.lower()).replace("tanjung", "tg").replace("pelabuhan", ""))
E = "kg/raw/enrich/"; O = "kg/out_enrich/"
sea = [r for r in csv.DictReader(open("kg/out/entities/SeaPort.csv")) if r["lon"] and r["lat"]]
for r in sea: r["xy"] = (float(r["lon"]), float(r["lat"]))
intl = json.load(open("app/data/intl_network.json"))
foreign = [(k, v[0], (v[2], v[3]), v[4]) for k, v in intl["nodes"].items() if v[1] == "SEA" and v[4] != "ID"]

def nearest_sea(xy, maxkm, prefer_main=True):
    c = sorted(((hav(xy, r["xy"]), r) for r in sea), key=lambda t: t[0])
    c = [t for t in c if t[0] <= maxkm]
    if not c: return None, None
    if prefer_main:
        for d, r in c:
            if r["hierarchy"] in ("Main", "Collector") and d <= c[0][0] + 10: return r, d
    return c[0][1], c[0][0]
def by_name(nm):
    k = norm(nm)
    hits = [r for r in sea if norm(r["name"]).startswith(k) or k in norm(r["name"])]
    return sorted(hits, key=lambda r: (r["hierarchy"] not in ("Main", "Collector"), len(r["name"])))[0] if hits else None

# 1. PortWatch ports -> SeaPort (IDN) / foreign gateway node
pw = list(csv.DictReader(open(E + "pw_ports_activity.csv")))
rows = []; hit = 0
for p in pw:
    xy = (float(p["lon"]), float(p["lat"]))
    if p["iso3"] == "IDN":
        r, d = nearest_sea(xy, 15)
        if r: rows.append(["port" + p["id"], p["name"], "SeaPort", r["kg_key"], r["name"], round(d, 1)]); hit += 1
    else:
        c = sorted(((hav(xy, f[2]), f) for f in foreign), key=lambda t: t[0])
        if c and c[0][0] <= 40: rows.append(["port" + p["id"], p["name"], "ForeignSeaPort", c[0][1][0], c[0][1][1], round(c[0][0], 1)]); hit += 1
with open(O + "same_as_portwatch.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["portwatch_id", "portwatch_name", "kg_type", "kg_key", "kg_name", "km"]); w.writerows(rows)
idn = sum(1 for p in pw if p["iso3"] == "IDN")
print(f"PortWatch->graph: {hit}/{len(pw)} matched (IDN {sum(1 for r in rows if r[2]=='SeaPort')}/{idn}, foreign {sum(1 for r in rows if r[2]!='SeaPort')}/{len(pw)-idn})")

# 2. Tol Laut calls -> SeaPort by name
alias = {"Makassar": "Makasar", "Tanjung Priok": "Tg. Priok", "Lhokseumawe": "Lhokseumawe", "Pomako": "Pomako", "Gunung Sitoli": "Gunung Sitoli"}
calls = list(csv.DictReader(open(E + "tollaut_fy2024_calls.csv"))); out = []; ok = set(); miss = set()
for c in calls:
    nm = re.sub(r"\s*\(.*\)", "", c["port"]).split("/")[0].strip()
    r = by_name(alias.get(nm, nm))
    (ok if r else miss).add(c["port"])
    out.append([c["trayek"], c["seq"], c["port"], c["nm_from_previous"], r["kg_key"] if r else "", r["name"] if r else ""])
with open(O + "tollaut_calls_linked.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["trayek", "seq", "port", "nm_from_previous", "kg_key", "kg_name"]); w.writerows(out)
print(f"Tol Laut ports linked: {len(ok)}/{len(ok)+len(miss)}; unmatched sample: {sorted(miss)[:12]}")

# 3. Carrier service calls -> SeaPort / foreign node by name
fnames = {norm(f[1].split("(")[0]): f for f in foreign}
alias2 = {"jakarta": "Tg. Priok", "surabaya": "Tanjung Perak", "semarang": "Tanjung Emas"}
falias = {"portklang": "portkelang"}
srv = list(csv.DictReader(open(E + "carrier_services_2026.csv"))); out = []; ok = 0; tot = 0
for s in srv:
    for i, raw in enumerate(s["rotation"].split(" > "), 1):
        nm = re.sub(r"\s*\(.*\)", "", raw).strip(); k = norm(nm); tot += 1
        fk = falias.get(k, k)
        f = next((v for kk, v in fnames.items() if kk.startswith(fk) or fk.startswith(kk)), None)
        r = None if f else by_name(alias2.get(k, nm))
        key = r["kg_key"] if r else (f[0] if f else ""); ok += bool(key)
        out.append([s["service_code"], s["carrier"], i, raw, key, (r["name"] if r else f[1] if f else "")])
with open(O + "services_calls_linked.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["service", "carrier", "seq", "port", "kg_key", "kg_name"]); w.writerows(out)
print(f"Service calls linked: {ok}/{tot}; unmatched: {sorted({r[3] for r in out if not r[4]})}")

# 4. KEK -> nearest main/collector SeaPort
kek = list(csv.DictReader(open(E + "kek_2026.csv"))); out = []
for k in kek:
    r, d = nearest_sea((float(k["lon"]), float(k["lat"])), 80)
    out.append([k["name"], k["province"], k["type"], k["lat"], k["lon"], r["kg_key"] if r else "", r["name"] if r else "", round(d, 1) if r else ""])
with open(O + "kek_linked.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["kek", "province", "type", "lat", "lon", "nearest_seaport_key", "nearest_seaport", "km"]); w.writerows(out)
print(f"KEK with a port within 80 km: {sum(1 for r in out if r[5])}/{len(out)}")

# 5. Provinces: production tables -> Province entities
prov = {norm(r["name"]): r["kg_key"] for r in csv.DictReader(open("kg/out/entities/Province.csv"))}
pl = list(csv.DictReader(open(E + "bps_plantation_production_2024_kt.csv"))); rc = {norm(r["province"]): r for r in csv.DictReader(open(E + "bps_rice_production_2025_t.csv"))}
fix = {"kepbangkabelitung": "kepulauanbangkabelitung", "kepriau": "kepulauanriau", "diyogyakarta": "daerahistimewayogyakarta"}
out = []; miss = []
for r in pl:
    k = norm(r["province"]); kk = k if k in prov else fix.get(k, k)
    key = prov.get(kk) or next((v for n, v in prov.items() if kk in n or n in kk), "")
    if not key: miss.append(r["province"])
    rr = rc.get(k) or rc.get(fix.get(k, "")) or next((v for n, v in rc.items() if n.replace("kepulauan", "kep") == k), {})
    out.append([r["province"], key, r["palm_oil"], r["rubber"], r["coffee"], r["cocoa"], r["sugarcane"], r["coconut"], rr.get("rice_t", "")])
with open(O + "province_production.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["province", "kg_key", "palm_oil_kt_2024", "rubber_kt_2024", "coffee_kt_2024", "cocoa_kt_2024", "sugarcane_kt_2024", "coconut_kt_2024", "rice_t_2025"]); w.writerows(out)
print(f"Provinces linked: {len(out)-len(miss)}/{len(out)}; unmatched: {miss}; rice rows filled: {sum(1 for r in out if r[8])}")
