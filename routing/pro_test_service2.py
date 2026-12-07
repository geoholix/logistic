import json
from arcgis.gis import GIS
from arcgis.geoprocessing import import_toolbox
gis = GIS("pro")
SVC = "https://gis.esriindonesia.co.id/server/rest/services/Logistics/MultimodalRoute/GPServer"
info = gis._con.get(SVC, {"f": "json"})
print("tasks:", info.get("tasks"), "| exec:", info.get("executionType"))
task = info["tasks"][0]
tp = gis._con.get(f"{SVC}/{task}", {"f": "json"})
print("params:", [(p["name"], p["dataType"]) for p in tp.get("parameters", [])])
stops = {"geometryType": "esriGeometryPoint", "spatialReference": {"wkid": 4326},
         "fields": [{"name": "Name", "type": "esriFieldTypeString", "alias": "Name", "length": 100}],
         "features": [{"geometry": {"x": 105.21, "y": -4.87}, "attributes": {"Name": "Lampung Tengah"}},
                      {"geometry": {"x": 115.2167, "y": -8.65}, "attributes": {"Name": "Denpasar"}}]}
for mode in ["T1 Truck and Ferry", "T4 Truck and Air"]:
    r = gis._con.post(f"{SVC}/{task}/execute",
                      {"stops": json.dumps(stops), "travel_mode": mode, "tons": 20, "f": "json"})
    res = {p["paramName"]: p["value"] for p in r.get("results", [])}
    a = res["routes"]["features"][0]["attributes"]
    print(f"{mode}: {a['mode_chain']} | {a['total_km']} km | {a['hours']} h | Rp {a['cost_rp_ton']:,.0f}/t | Rp {a['cost_rp_total']:,.0f} total")
    for f in res["legs"]["features"]:
        l = f["attributes"]
        print("   ", l["seq"], l["mode"], l["km"], "km", l["minutes"], "min |", l["from_name"], "->", l["to_name"])
