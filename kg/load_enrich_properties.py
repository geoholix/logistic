"""
Add network-centrality properties to terminals already in the knowledge graph (ArcGIS Pro Python):
    propy.bat load_enrich_properties.py --use-pro [--dry-run]
Reads kg/out_enrich/centrality.csv (from compute_enrich.py). For SeaPort, Airport, FerryPort, RailStation
and GatewayPort it adds the properties
    centrality_layer, betweenness, betweenness_rank, single_point_of_failure, terminals_cut_off
(if missing) and updates each terminal by its deterministic id. Existing values are overwritten; nothing is deleted.
"""
import argparse, csv
from pathlib import Path
from arcgis.gis import GIS
from arcgis.graph import GraphProperty, KnowledgeGraph
from load_to_arcgis_knowledge import eid, batched, type_names

HERE = Path(__file__).resolve().parent
PROPS = [("centrality_layer", "esriFieldTypeString"), ("betweenness", "esriFieldTypeDouble"),
         ("betweenness_rank", "esriFieldTypeDouble"), ("single_point_of_failure", "esriFieldTypeString"),
         ("terminals_cut_off", "esriFieldTypeDouble")]
TYPES = {"SeaPort", "Airport", "FerryPort", "RailStation", "GatewayPort"}

def existing_props(kg, t):
    dm = kg.query_data_model(as_dict=True)
    for et in dm.get("entity_types", []) if isinstance(dm.get("entity_types"), list) else dm.get("entity_types", {}).values():
        if et.get("name") == t:
            p = et.get("properties", {})
            return set(p.keys()) if isinstance(p, dict) else {x.get("name") for x in p}
    return set()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--use-pro", action="store_true"); ap.add_argument("--portal", default="https://gis.esriindonesia.co.id/portal")
    ap.add_argument("--url", default="https://apcop-knw.bd.esri.com/server/rest/services/Hosted/Indonesia_Logistics_KG/KnowledgeGraphServer")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    gis = GIS("pro") if a.use_pro else GIS(a.portal)
    print("Signed in as", gis.users.me.username, "on", gis.url)
    kg = KnowledgeGraph(a.url, gis=gis)
    have_types, _ = type_names(kg)
    gw = {r["kg_key"] for r in csv.DictReader(open(HERE / "out_enrich/kg/entities/GatewayPort.csv", encoding="utf-8"))}
    rows = []
    for r in csv.DictReader(open(HERE / "out_enrich/centrality.csv", encoding="utf-8")):
        if r["type"] == "ForeignSea":          # foreign sea gateways are GatewayPort entities (build_enrich_kg.py)
            r["type"], r["kg_key"] = "GatewayPort", "GW:" + r["kg_key"]
        if r["type"] in TYPES and (r["type"] != "GatewayPort" or r["kg_key"] in gw): rows.append(r)
    # a terminal can sit in two layers (e.g. SEA and SEA_INTL share the SEA layer); keep its highest betweenness
    best = {}
    for r in rows:
        k = (r["type"], r["kg_key"])
        if k not in best or float(r["betweenness"]) > float(best[k]["betweenness"]): best[k] = r
    by_type = {}
    for (t, _), r in best.items(): by_type.setdefault(t, []).append(r)
    for t, rs in by_type.items():
        if t not in have_types:
            print(f"{t}: not in the graph yet, skipped"); continue
        missing = [p for p in PROPS if p[0] not in existing_props(kg, t)]
        print(f"{t}: {len(rs)} terminals; properties to add: {[p[0] for p in missing]}")
        if a.dry_run: continue
        if missing:
            kg.graph_property_adds(type_name=t, graph_properties=[GraphProperty(name=n, field_type=ft) for n, ft in missing])
        ups = [{"_objectType": "entity", "_typeName": t, "_id": eid(t, r["kg_key"]),
                "_properties": {"centrality_layer": r["layer"], "betweenness": float(r["betweenness"]),
                                "betweenness_rank": float(r["rank_in_layer"]),
                                "single_point_of_failure": "True" if r["articulation_point"] == "True" else "False",
                                "terminals_cut_off": float(r["terminals_cut_off"])}} for r in rs]
        for i, b in enumerate(batched(ups)):
            res = kg.apply_edits(updates=b)
            if i == 0: print("  first response:", str(res)[:300])
        print(f"  updated {len(ups)}")

if __name__ == "__main__":
    main()
