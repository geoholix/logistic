import json, requests, time
from arcgis.gis import GIS
gis = GIS("pro")
tok = gis._con.token
URL = "https://gis.esriindonesia.co.id/server/rest/services/Logistics/MultimodalRoute/GPServer/SolveMultimodalRoute"
stops = {"geometryType": "esriGeometryPoint", "spatialReference": {"wkid": 4326},
         "fields": [{"name": "Name", "type": "esriFieldTypeString", "alias": "Name", "length": 100}],
         "features": [{"geometry": {"x": 105.21, "y": -4.87}, "attributes": {"Name": "Lampung Tengah"}},
                      {"geometry": {"x": 115.2167, "y": -8.65}, "attributes": {"Name": "Denpasar"}}]}
for mode in ["T1 Truck and Ferry", "T4 Truck and Air"]:
    t = time.time()
    r = gis._con.post(URL + "/execute", {"stops": json.dumps(stops), "travel_mode": mode, "tons": 20, "f": "json"})
    if "error" in r:
        print(mode, "ERROR", r["error"]); continue
    res = {p["paramName"]: p["value"] for p in r.get("results", [])}
    a = res["routes"]["features"][0]["attributes"]
    print(f"{mode}: {a['mode_chain']} | {a['total_km']} km | {a['hours']} h | Rp {a['cost_rp_ton']:,.0f}/t | Rp {a['cost_rp_total']:,.0f} total | {time.time()-t:.1f}s")
    for f in res["legs"]["features"]:
        l = f["attributes"]
        print("   ", l["seq"], l["mode"], l["km"], "km", l["minutes"], "min", l["from_name"], "->", l["to_name"])
