"""
app/data/chokepoints.json for the app: PortWatch chokepoints with their latest status, and the
chokepoints each sea leg passes (from kg/out_enrich/passes_through.csv, keys = sorted "termA|termB"
as in intl_network.json / network_paths.json).  Run after kg/compute_enrich.py and kg/build_enrich_kg.py.
"""
import csv, json
from collections import defaultdict
from pathlib import Path
R = Path(__file__).resolve().parent.parent
cps = [{"id": r["kg_key"], "name": r["name"], "x": round(float(r["lon"]), 4), "y": round(float(r["lat"]), 4),
        "status": r["status"] or "unknown", "change_pct": int(r["change_vs_2023_pct"]) if r["change_vs_2023_pct"] else None,
        "transits_nov_2026": int(r["transits_nov_2026"]) if r["transits_nov_2026"] else None,
        "transits_month_2023": int(r["transits_month_2023"]) if r["transits_month_2023"] else None}
       for r in csv.DictReader(open(R / "kg/out_enrich/kg/entities/Chokepoint.csv", encoding="utf-8"))]
name2id = {c["name"]: c["id"] for c in cps}
legs = defaultdict(set)
for r in csv.DictReader(open(R / "kg/out_enrich/passes_through.csv", encoding="utf-8")):
    k = "|".join(sorted((r["from_term"], r["to_term"])))
    legs[k].add(name2id[r["chokepoint"]])
out = {"source": "IMF PortWatch chokepoints (transits to 13 Dec 2026); legs from kg/compute_enrich.py", "updated": "2026-12-19",
       "chokepoints": cps, "legs": {k: sorted(v) for k, v in sorted(legs.items())}}
json.dump(out, open(R / "app/data/chokepoints.json", "w"), separators=(",", ":"))
print(len(cps), "chokepoints,", len(out["legs"]), "legs ->", R / "app/data/chokepoints.json")
