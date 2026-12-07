"""
Fetch IMF PortWatch data for Indonesian ports (public ArcGIS feature services)
into kg/raw/portwatch_idn_ports.csv, then re-run build_kg.py to add
PortWatchPort entities linked SAME_AS to Kemenhub SeaPorts.

Run anywhere with internet (e.g. ArcGIS Pro's Python):  python fetch_portwatch.py --year 2025
"""
import argparse
import json
from pathlib import Path

import pandas as pd
import requests

BASE = "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/"
OUT = Path(__file__).resolve().parent / "raw"


def query(service, **params):
    params.setdefault("f", "json")
    r = requests.get(f"{BASE}{service}/FeatureServer/0/query", params=params, timeout=120)
    r.raise_for_status()
    j = r.json()
    if "error" in j:
        raise RuntimeError(j["error"])
    return [f["attributes"] for f in j.get("features", [])]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--year", type=int, default=2025)
    a = ap.parse_args()
    OUT.mkdir(exist_ok=True)

    ports = pd.DataFrame(query("PortWatch_ports_database", where="ISO3='IDN'", outFields="*",
                               returnGeometry="false"))
    stats = [{"statisticType": "sum", "onStatisticField": f, "outStatisticFieldName": o}
             for f, o in [("portcalls", "portcalls"), ("portcalls_container", "portcalls_container"),
                          ("import", "import_t"), ("export", "export_t")]]
    s = pd.DataFrame(query("Daily_Ports_Data", where=f"ISO3='IDN' AND year={a.year}",
                           groupByFieldsForStatistics="portid", outStatistics=json.dumps(stats)))
    s = s.rename(columns={c: f"{c}_{a.year}" for c in s.columns if c != "portid"})
    df = ports.merge(s, on="portid", how="left")
    # build_kg.py expects *_2025 column names
    df = df.rename(columns={f"portcalls_{a.year}": "portcalls_2025", f"import_t_{a.year}": "import_t_2025",
                            f"export_t_{a.year}": "export_t_2025"})
    path = OUT / "portwatch_idn_ports.csv"
    df.to_csv(path, index=False)
    print(f"{len(df)} Indonesian ports -> {path}")
    print("Source: IMF PortWatch (portwatch.imf.org), UN Global Platform AIS. Attribute IMF PortWatch.")


if __name__ == "__main__":
    main()
