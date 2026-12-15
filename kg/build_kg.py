"""
Build the Indonesia Multimodal Logistics knowledge graph from local data.

Inputs (read-only):
  SupplyChain/data/raw/kemenhub/*.geojson        Kemenhub GISHub layers
  SupplyChain/data/network/multimodal.gpkg        terminals + costed mode edges
  SupplyChain/outputs/scenarios_lampung_denpasar.json
  logistic/kg/raw/portwatch_idn_ports.csv         optional (fetch_portwatch.py)

Outputs (logistic/kg/out/):
  entities/<Type>.csv, relationships/<TYPE>.csv   ready for ArcGIS Knowledge
  logistics_kg.graphml                            for networkx / Gephi checks
  schema.json, summary.md

Usage:  python build_kg.py --supplychain D:/git/SupplyChain --out D:/git/logistic/kg/out
"""
import argparse
import json
import math
import re
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd
import pyogrio

# ----------------------------------------------------------------- helpers
ENT, REL = defaultdict(dict), defaultdict(list)   # ENT[type][key] = props ; REL[type] = [dict]


def add_ent(etype, key, **props):
    key = str(key)
    if key in ENT[etype]:
        for k, v in props.items():
            if ENT[etype][key].get(k) in (None, "") and v not in (None, ""):
                ENT[etype][key][k] = v
    else:
        ENT[etype][key] = {"kg_key": key, **props}
    return key


def add_rel(rtype, ftype, fkey, ttype, tkey, **props):
    if fkey is None or tkey is None:
        return
    REL[rtype].append({"from_type": ftype, "from_key": str(fkey),
                       "to_type": ttype, "to_key": str(tkey), **props})


def clean(v):
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    s = str(v).replace("\n", " ").strip().strip('"').strip()
    return None if s in ("", "-", "None", "nan") else s


def norm_prov(s):
    s = clean(s)
    if not s:
        return None
    s = re.sub(r"^PROV(INSI)?\.?\s+", "", s.upper()).strip()
    s = re.sub(r"^KEP\.\s*", "KEPULAUAN ", s)
    if s in ("PEMKAB", "\\N", "N/A"):
        return None
    return {"DI YOGYAKARTA": "DAERAH ISTIMEWA YOGYAKARTA", "D.I YOGYAKARTA": "DAERAH ISTIMEWA YOGYAKARTA",
            "D.I. YOGYAKARTA": "DAERAH ISTIMEWA YOGYAKARTA", "JAKARTA": "DKI JAKARTA",
            "BANGKA BELITUNG": "KEPULAUAN BANGKA BELITUNG", "NTB": "NUSA TENGGARA BARAT",
            "NTT": "NUSA TENGGARA TIMUR"}.get(s, s)


def norm_kab(s):
    s = clean(s)
    if not s:
        return None
    s = s.upper().strip()
    s = re.sub(r"^(KABUPATEN|KAB\.?)\s+", "", s)
    s = re.sub(r"^KOTA\s+ADM(INISTRASI)?\.?\s+", "KOTA ", s)
    return re.sub(r"\s+", " ", s)


def region(prov, kab):
    """Create Province/Regency entities, return regency key (or province key)."""
    p = norm_prov(prov)
    k = norm_kab(kab)
    if p:
        add_ent("Province", p, name=p.title())
    if k:
        rk = f"{p or '?'}|{k}"
        add_ent("Regency", rk, name=k.title(), province=(p or "").title())
        if p:
            add_rel("PART_OF", "Regency", rk, "Province", p)
        return ("Regency", rk)
    return ("Province", p) if p else (None, None)


def located(etype, key, prov, kab):
    rt, rk = region(prov, kab)
    if rk:
        add_rel("LOCATED_IN", etype, key, rt, rk)


def org(name, kind):
    n = clean(name)
    if not n:
        return None
    n = re.sub(r"\s+", " ", n)
    key = n.upper()
    add_ent("Organization", key, name=n, org_type=kind)
    return key


def hav_km(lat1, lon1, lat2, lon2):
    lat1, lon1, lat2, lon2 = map(np.radians, (lat1, lon1, lat2, lon2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 6371.0 * 2 * np.arcsin(np.sqrt(a))


def nearest(lat, lon, df, max_km):
    d = hav_km(lat, lon, df["lat"].values, df["lon"].values)
    i = int(np.argmin(d))
    return (df.index[i], float(d[i])) if d[i] <= max_km else (None, float(d[i]))


def num(v):
    s = clean(v)
    if s is None:
        return None
    s = s.replace(".", "").replace(",", ".") if re.match(r"^\d{1,3}(\.\d{3})+(,\d+)?$", s) else s
    try:
        return float(s)
    except ValueError:
        return None


def pts(path):
    g = pyogrio.read_dataframe(path)
    g = g[g.geometry.notna()].copy()
    g["lon"], g["lat"] = g.geometry.x, g.geometry.y
    return g


HIER = {"Pelabuhan Utama": "Main", "Pelabuhan Pengumpan": "Collector",
        "Pelabuhan Pengumpan Regional": "Regional Feeder", "Pelabuhan Lokal": "Local Feeder",
        "Belum Terdefinisi": "Undefined"}
SECTOR = {"PERTAMBANGAN": "Mining", "INDUSTRI": "Industry", "ENERGI": "Energy",
          "DOK & GALANGAN KAPAL": "Shipyard", "DOCK DAN GALANGAN KAPAL": "Shipyard",
          "DOK DAN GALANGAN KAPAL": "Shipyard", "PERTANIAN": "Agriculture",
          "KEHUTANAN": "Forestry", "PERKEBUNAN": "Plantation", "PERIKANAN": "Fisheries",
          "MINYAK DAN GAS BUMI": "Oil & Gas", "LAINNYA": "Other"}
COMMODITY = {"PETIKEMAS": "Container", "BATUBARA": "Coal", "SEMEN": "Cement",
             "LOGISTIK": "General logistics", "LOGIS": "General logistics", "BBM": "Fuel",
             "KLINKER": "Clinker", "CPO": "Crude palm oil", "PUPUK": "Fertilizer",
             "KERNEL": "Palm kernel", "PARCEL": "Parcel", "BHP": "Consumables"}


# ----------------------------------------------------------------- build
def build(sc: Path, out: Path, kg_raw: Path):
    k = sc / "data/raw/kemenhub"
    gpkg = sc / "data/network/multimodal.gpkg"

    # --- Sea ports (all hierarchy levels)
    ports = pts(k / "laut__PELABUHAN_PT_NEW.geojson")
    ports["key"] = "SEA:" + ports["kode"].fillna(ports["id"]).astype(str)
    ports = ports.drop_duplicates("key").set_index("key")
    for key, r in ports.iterrows():
        add_ent("SeaPort", key, name=clean(r.nama), code=clean(r.kode),
                hierarchy=HIER.get(clean(r.hirarki_p), clean(r.hirarki_p)),
                status="Active" if str(r.stat_ops) in ("1", "2") else clean(r.stat_ops),
                operator=clean(r.operator), lon=r.lon, lat=r.lat)
        located("SeaPort", key, r.prov, r.kabkot)
        o = org(r.operator, "Port operator")
        if o:
            add_rel("OPERATED_BY", "SeaPort", key, "Organization", o)

    # --- Special terminals (TERSUS) + sectors + owners
    ter = pts(k / "laut__TERSUS_PT.geojson")
    for i, r in ter.iterrows():
        key = f"TERSUS:{clean(r.kode) or r.id}"
        sec = SECTOR.get(str(clean(r.kategori) or "").upper(), (clean(r.kategori) or "Other").title())
        add_ent("SpecialTerminal", key, name=clean(r.namobj), category=sec,
                owner=clean(r.penanggung), lon=r.lon, lat=r.lat)
        located("SpecialTerminal", key, r.prov, r.kabkot)
        add_ent("Sector", sec, name=sec)
        add_rel("IN_SECTOR", "SpecialTerminal", key, "Sector", sec)
        o = org(r.penanggung, "Terminal owner")
        if o:
            add_rel("OWNED_BY", "SpecialTerminal", key, "Organization", o)

    # --- Ferry ports
    ferry = pts(k / "biroren_kspp__PELABUHAN_PENYEBRANGAN.geojson")
    ferry["key"] = "FERRY:" + ferry["OBJECTID"].astype(str)
    ferry = ferry.set_index("key")
    for key, r in ferry.iterrows():
        add_ent("FerryPort", key, name=clean(r.Name), class_=clean(r.KELAS),
                crossing=clean(r.LINTAS), status=clean(r.STAT_OPS), lon=r.lon, lat=r.lat)
        located("FerryPort", key, r.PROV, r.KABKOT)

    # --- Rail stations
    st = pts(k / "kereta__STASIUNKA_PT.geojson")
    st["key"] = "RAIL:" + st["kode_stasi"].astype(str).str.strip().str.upper()
    st = st.drop_duplicates("key").set_index("key")
    for key, r in st.iterrows():
        add_ent("RailStation", key, name=clean(r.nama_stasi), code=clean(r.kode_stasi),
                class_=clean(r.kelas), function=clean(r.fungsi), status=clean(r.stat_ops),
                operating_area=clean(r.daop_divre), lon=r.lon, lat=r.lat)
        located("RailStation", key, r.prov, r.kabkot)
        o = org(r.pengelola, "Rail operator")
        if o:
            add_rel("OPERATED_BY", "RailStation", key, "Organization", o)

    # --- Airports
    ap = pts(k / "udara__AIRPORT_PT.geojson")
    ap = ap[ap["iata"].notna()].copy()
    ap["key"] = "AIR:" + ap["iata"].astype(str).str.strip().str.upper()
    ap = ap.drop_duplicates("key").set_index("key")
    for key, r in ap.iterrows():
        add_ent("Airport", key, name=clean(r["name"]), iata=clean(r.iata),
                status_int=clean(r.status_int), lon=r.lon, lat=r.lat)
        located("Airport", key, r.WADMPR, r.WADMKK)

    # --- Road freight/bus terminals, cold storage, rail warehouses
    for i, r in pts(k / "darat__TERMINAL_PT.geojson").iterrows():
        add_ent("RoadTerminal", f"TERM:{clean(r.kode) or r.objectid}", name=clean(r.namobj),
                terminal_type=clean(r.tipe), class_=clean(r.kelas), operator=clean(r.operator),
                lon=r.lon, lat=r.lat)
    for i, r in pts(k / "penunjang__COLD_STORAGE_PT.geojson").iterrows():
        key = f"COLD:{clean(r.id_gudbeku) or i}"
        add_ent("ColdStorage", key, name=clean(r.nama_gudbeku), capacity=clean(r.kapasitas),
                storage_type=clean(r.jns_gudbeku), lon=r.lon, lat=r.lat)
        located("ColdStorage", key, r.provinsi, r.kab_kot)
    for i, r in pts(k / "kereta__GUDANG_PT.geojson").iterrows():
        key = f"WH:{clean(r.kode) or r.objectid}"
        add_ent("RailWarehouse", key, name=clean(r.namobj), owner=clean(r.pemilik),
                function=clean(r.fungsi), lon=r.lon, lat=r.lat)
        located("RailWarehouse", key, r.prov, r.kabkot)

    # --- Air routes (Kemenhub)
    for _, r in pyogrio.read_dataframe(k / "udara__RUTEPENERBANGAN_LN.geojson", read_geometry=False).iterrows():
        a, b = f"AIR:{str(r.dariiata).strip().upper()}", f"AIR:{str(r.keiata).strip().upper()}"
        if a in ENT["Airport"] and b in ENT["Airport"]:
            add_rel("AIR_ROUTE", "Airport", a, "Airport", b, route_id=clean(r.idrute),
                    service_type=clean(r.jns_pnb))

    # --- Rail freight services + commodities
    rf = pyogrio.read_dataframe(k / "kereta__ANGKUTANBARANG_LN.geojson", read_geometry=False)
    for _, r in rf.iterrows():
        rel = clean(r.relasi)
        if not rel or "-" not in rel:
            continue
        o, d = [x.strip().upper() for x in rel.split("-", 1)]
        key = f"RFS:{rel}"
        add_ent("RailFreightService", key, name=rel, commodities=clean(r.namobj),
                tons_per_year=num(r.ton),
                ton_km=num(r.ton_km))
        add_rel("ORIGIN", "RailFreightService", key, "RailStation", f"RAIL:{o}")
        add_rel("DESTINATION", "RailFreightService", key, "RailStation", f"RAIL:{d}")
        for c in re.split(r"[,/]", clean(r.namobj) or ""):
            c = c.strip().upper()
            if c:
                cn = COMMODITY.get(c, c.title())
                add_ent("Commodity", cn, name=cn)
                add_rel("CARRIES", "RailFreightService", key, "Commodity", cn)

    # --- PELNI shipping services: ports within 3 km of the route line
    pel = pyogrio.read_dataframe(k / "laut__ALURPELAYARANLAUT_LN.geojson")
    big = ports
    for i, r in pel.iterrows():
        if r.geometry is None:
            continue
        vessel = clean(r.km) or f"Route {i}"
        key = f"PELNI:{i}:{vessel}"
        add_ent("ShippingService", key, name=f"PELNI {vessel}", vessel=vessel,
                operator="PT PELNI (Persero)", route_name=clean(r.nmalur))
        add_rel("OPERATED_BY", "ShippingService", key, "Organization",
                org("PT PELNI (Persero)", "Shipping line"))
        coords = np.array([c for part in getattr(r.geometry, "geoms", [r.geometry]) for c in part.coords])
        seen = set()
        for lon, lat in coords[:: max(1, len(coords) // 400)]:
            pk, dkm = nearest(lat, lon, big, 3.0)
            if pk and pk not in seen:
                seen.add(pk)
                add_rel("CALLS_AT", "ShippingService", key, "SeaPort", pk, seq=len(seen))

    # --- Network terminals -> facilities, and costed CONNECTS_TO links
    terms = pyogrio.read_dataframe(gpkg, layer="terminals")
    terms["lon"], terms["lat"] = terms.geometry.x, terms.geometry.y
    tmap = {}
    for _, t in terms.iterrows():
        tid, mode = t.term_id, t["mode"]
        if mode == "SEA":
            fk, _ = nearest(t.lat, t.lon, ports, 5.0); ft = "SeaPort"
        elif mode == "FERRY":
            fk, _ = nearest(t.lat, t.lon, ferry, 5.0); ft = "FerryPort"
        elif mode == "RAIL":
            fk, ft = f"RAIL:{tid.split('_', 1)[1]}", "RailStation"
        elif mode == "AIR":
            fk, ft = f"AIR:{tid.split('_', 1)[1]}", "Airport"
        else:
            continue
        if fk and fk in ENT[ft]:
            tmap[tid] = (ft, fk)
            ENT[ft][fk]["net_term_id"] = tid
            ENT[ft][fk]["in_network"] = True
    edges = pyogrio.read_dataframe(gpkg, layer="edges_all", read_geometry=False,
                                   where="mode IN ('SEA','RAIL','AIR','FERRY')")
    for _, e in edges.iterrows():
        a, b = tmap.get(e.from_term), tmap.get(e.to_term)
        if a and b:
            add_rel("CONNECTS_TO", a[0], a[1], b[0], b[1], mode=e["mode"], name=clean(e["name"]),
                    km=round(e.length_km, 2), minutes=round(e.time_min, 1),
                    cost_rp_ton=round(e.cost_rp_ton), gencost_rp_ton=round(e.gencost_rp_ton),
                    one_way=clean(e.oneway_dir))

    # --- Intermodal transfer opportunities (proximity)
    def near_pairs(ta, da, tb, db, max_km, filt_a=None, filt_b=None):
        A = da if filt_a is None else da[filt_a(da)]
        B = db if filt_b is None else db[filt_b(db)]
        for ka, ra in A.iterrows():
            d = hav_km(ra.lat, ra.lon, B["lat"].values, B["lon"].values)
            for j in np.where(d <= max_km)[0]:
                add_rel("TRANSFER_NEAR", ta, ka, tb, B.index[j], distance_km=round(float(d[j]), 2),
                        transfer=f"{ta}->{tb}")
    main = lambda df: df["hirarki_p"].isin(["Pelabuhan Utama", "Pelabuhan Pengumpan"])
    active_rail = lambda df: df["stat_ops"].eq("Beroperasi")
    near_pairs("SeaPort", ports, "RailStation", st, 10, main, active_rail)
    near_pairs("SeaPort", ports, "Airport", ap, 25, main)
    near_pairs("FerryPort", ferry, "RailStation", st, 5, None, active_rail)
    near_pairs("SeaPort", ports, "FerryPort", ferry, 5, main)

    # --- Route scenarios (Lampung Tengah -> Denpasar)
    sj = sc / "outputs/scenarios_lampung_denpasar.json"
    if sj.exists():
        for s in json.load(open(sj, encoding="utf-8")):
            key = f"SCN:LampungTengah-Denpasar:{s['scenario'].split()[0]}"
            add_ent("RouteScenario", key, name=s["scenario"], origin="Lampung Tengah",
                    destination="Denpasar", tonnage=20, chain=s.get("chain"),
                    feasible=s.get("feasible"), km=s.get("km"), hours=s.get("hours"),
                    cost_rp_per_ton=s.get("cost_rp_per_ton"), cost_rp_total=s.get("cost_rp_total"),
                    note="Assumed tariffs (config/cost_parameters.csv), not calibrated")
            for n, hub in enumerate((s.get("hubs") or "").split(" > "), 1):
                tid = hub.split(" ")[0]
                if tid in tmap:
                    add_rel("USES_HUB", "RouteScenario", key, tmap[tid][0], tmap[tid][1], seq=n)

    # --- Optional: foreign ports (Malaysia, Singapore) + cross-border sea links
    foreign_ports(kg_raw)

    # --- Optional: IMF PortWatch enrichment
    pw = kg_raw / "portwatch_idn_ports.csv"
    if pw.exists():
        p = pd.read_csv(pw)
        for _, r in p.iterrows():
            pk, dkm = nearest(r.lat, r.lon, ports, 10.0)
            key = f"PW:{r.portid}"
            add_ent("PortWatchPort", key, name=r.portname, locode=clean(r.get("LOCODE")),
                    vessel_count_total=r.get("vessel_count_total"),
                    portcalls_2025=r.get("portcalls_2025"), import_t_2025=r.get("import_t_2025"),
                    export_t_2025=r.get("export_t_2025"),
                    share_import=r.get("share_country_maritime_import"),
                    share_export=r.get("share_country_maritime_export"),
                    top_industry=r.get("industry_top1"), lon=r.lon, lat=r.lat)
            if pk:
                add_rel("SAME_AS", "PortWatchPort", key, "SeaPort", pk, distance_km=round(dkm, 2))

    write(out)


# ----------------------------------------------------------------- foreign facilities (Malaysia, Singapore)
# Same rules as the network's SEA / RAIL edges (SupplyChain/config/cost_parameters.csv):
# 300 Rp/t-km; 22 km/h by sea, 45 km/h by rail; generalised cost = cost + 500 Rp/t per hour.
LINK_RULES = {"SEA": dict(rp_km=300, kmh=22, circuity=1.15),    # sea km ≈ great circle × circuity
              "RAIL": dict(rp_km=300, kmh=45, circuity=1.25)}   # when the links CSV gives no km
RP_PER_TON_HOUR = 500


def _foreign_links(path: Path, etype: str, mode: str):
    """links CSV (from_key, to_key, km, name) → CONNECTS_TO between two entities of etype."""
    if not path.exists():
        return 0
    rule, n, missing = LINK_RULES[mode], 0, set()
    for _, e in pd.read_csv(path).iterrows():
        a, b = ENT[etype].get(e.from_key), ENT[etype].get(e.to_key)
        if not a or not b:
            missing |= {k for k, v in ((e.from_key, a), (e.to_key, b)) if not v}
            continue
        km = num(e.km) if "km" in e else None
        km = km or float(hav_km(a["lat"], a["lon"], b["lat"], b["lon"])) * rule["circuity"]
        minutes = km / rule["kmh"] * 60
        cost = km * rule["rp_km"]
        add_rel("CONNECTS_TO", etype, e.from_key, etype, e.to_key, mode=mode,
                name=clean(e["name"]) or f"{a['name']} - {b['name']}", km=round(km, 2),
                minutes=round(minutes, 1), cost_rp_ton=round(cost),
                gencost_rp_ton=round(cost + minutes / 60 * RP_PER_TON_HOUR), one_way=None)
        n += 1
    if missing:
        print(f"  {path.name}: unknown keys {sorted(missing)}")
    return n


def foreign_ports(kg_raw: Path):
    """kg/raw/foreign_*.csv → SeaPort / RailStation / SpecialTerminal entities, CONNECTS_TO SEA and RAIL
    links, and TRANSFER_NEAR port→rail station (10 km). Uses only the existing properties of each type,
    so the loader needs no data model change (coord_source / locode columns are not loaded).
    net_term_id = 'X_<code>' marks them as network facilities (no drawn path: straight line on the map)."""
    pf = kg_raw / "foreign_ports.csv"
    rf = kg_raw / "foreign_rail_stations.csv"
    tf = kg_raw / "foreign_terminals.csv"
    fp = pd.read_csv(pf) if pf.exists() else pd.DataFrame()
    for _, r in fp.iterrows():
        add_ent("SeaPort", r.kg_key, name=r["name"], code=r.code, hierarchy=r.hierarchy, status="Active",
                operator=clean(r.operator), lon=float(r.lon), lat=float(r.lat),
                net_term_id=f"X_{r.code}", in_network=True)
        o = org(r.operator, "Port operator")
        if o:
            add_rel("OPERATED_BY", "SeaPort", r.kg_key, "Organization", o)
    fr = pd.read_csv(rf) if rf.exists() else pd.DataFrame()
    for _, r in fr.iterrows():
        linked = str(r.in_network) == "True"
        add_ent("RailStation", r.kg_key, name=r["name"], code=r.code, class_=r["class"],
                function=r.function, status=r.status, operating_area=r.operating_area,
                lon=float(r.lon), lat=float(r.lat),
                net_term_id=f"X_RAIL_{r.code}" if linked else None, in_network=linked)
        o = org(r.operating_area.split(" (")[0], "Rail operator")
        if o:
            add_rel("OPERATED_BY", "RailStation", r.kg_key, "Organization", o)
    ft = pd.read_csv(tf) if tf.exists() else pd.DataFrame()
    for _, r in ft.iterrows():
        add_ent("SpecialTerminal", r.kg_key, name=r["name"], category=r.category, owner=clean(r.owner),
                lon=float(r.lon), lat=float(r.lat))
    cf = kg_raw / "foreign_cold_storage.csv"
    fc = pd.read_csv(cf) if cf.exists() else pd.DataFrame()
    for _, r in fc.iterrows():   # capacity in tonnes, like the Indonesian cold stores (blank when unknown)
        cap = num(r.capacity)
        add_ent("ColdStorage", r.kg_key, name=r["name"], capacity=None if cap is None else str(int(cap)),
                storage_type=clean(r.storage_type), lon=float(r.lon), lat=float(r.lat))
    ns = _foreign_links(kg_raw / "foreign_sea_links.csv", "SeaPort", "SEA")
    nr = _foreign_links(kg_raw / "foreign_rail_links.csv", "RailStation", "RAIL")
    # port ↔ freight rail station transfers (same 10 km rule as Indonesian main/collector ports)
    nt = 0
    for _, p in fp.iterrows():
        for _, s in fr[fr.function == "Bongkar Muat Barang"].iterrows():
            d = float(hav_km(p.lat, p.lon, s.lat, s.lon))
            if d <= 10:
                add_rel("TRANSFER_NEAR", "SeaPort", p.kg_key, "RailStation", s.kg_key,
                        distance_km=round(d, 2), transfer="SeaPort->RailStation")
                nt += 1
    print(f"Foreign: {len(fp)} ports, {len(fr)} rail stations, {len(ft)} terminals, {len(fc)} cold stores, "
          f"{ns} sea links, {nr} rail links, {nt} port-rail transfers")


# ----------------------------------------------------------------- output
def write(out: Path):
    (out / "entities").mkdir(parents=True, exist_ok=True)
    (out / "relationships").mkdir(parents=True, exist_ok=True)
    keys = {(t, k) for t, d in ENT.items() for k in d}
    schema = {"entity_types": {}, "relationship_types": {}}
    for t, d in ENT.items():
        df = pd.DataFrame(d.values())
        df.columns = [c.rstrip("_") for c in df.columns]
        df.to_csv(out / "entities" / f"{t}.csv", index=False, encoding="utf-8")
        schema["entity_types"][t] = {"count": len(df), "spatial": "lat" in df, "properties": list(df.columns)}
    dropped = {}
    for t, rows in REL.items():
        df = pd.DataFrame(rows)
        ok = df.apply(lambda r: (r.from_type, r.from_key) in keys and (r.to_type, r.to_key) in keys, axis=1)
        dropped[t] = int((~ok).sum())
        df = df[ok].drop_duplicates()
        df.to_csv(out / "relationships" / f"{t}.csv", index=False, encoding="utf-8")
        schema["relationship_types"][t] = {"count": len(df), "properties": [c for c in df.columns if c not in
                                           ("from_type", "from_key", "to_type", "to_key")],
                                           "pairs": sorted({f"{a}->{b}" for a, b in zip(df.from_type, df.to_type)})}
    schema["dropped_dangling_relationships"] = dropped
    (out / "schema.json").write_text(json.dumps(schema, indent=2), encoding="utf-8")

    import networkx as nx
    G = nx.MultiDiGraph()
    for t, d in ENT.items():
        for kk, p in d.items():
            G.add_node(f"{t}|{kk}", etype=t, **{a.rstrip("_"): ("" if v is None else v) for a, v in p.items()
                                                 if not isinstance(v, (list, dict))})
    for t in schema["relationship_types"]:
        for _, r in pd.read_csv(out / "relationships" / f"{t}.csv").iterrows():
            props = {c: ("" if pd.isna(r[c]) else r[c]) for c in r.index if c not in
                     ("from_type", "from_key", "to_type", "to_key")}
            G.add_edge(f"{r.from_type}|{r.from_key}", f"{r.to_type}|{r.to_key}", rtype=t, **props)
    nx.write_graphml(G, out / "logistics_kg.graphml")

    lines = ["# Logistics KG build summary", "", "| Entity type | Count |", "|---|---|"]
    lines += [f"| {t} | {v['count']} |" for t, v in sorted(schema["entity_types"].items())]
    lines += ["", "| Relationship type | Count | Pairs |", "|---|---|---|"]
    lines += [f"| {t} | {v['count']} | {', '.join(v['pairs'][:6])} |"
              for t, v in sorted(schema["relationship_types"].items())]
    lines += ["", f"Dropped dangling relationships: {dropped}",
              f"Graph: {G.number_of_nodes()} nodes, {G.number_of_edges()} edges"]
    (out / "summary.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    ap_ = argparse.ArgumentParser()
    here = Path(__file__).resolve().parent
    ap_.add_argument("--supplychain", default=str(here.parent.parent / "SupplyChain"))
    ap_.add_argument("--out", default=str(here / "out"))
    a = ap_.parse_args()
    build(Path(a.supplychain), Path(a.out), here / "raw")
