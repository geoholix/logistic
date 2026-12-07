import json
from arcgis.gis import GIS
gis = GIS("pro")
me = gis.users.me
print("user:", me.username, "| role:", me.role, "| portal:", gis.url)
fed = gis.admin.federation.servers["servers"]
for s in fed:
    print("server:", s["url"], s.get("serverRole"), s.get("serverFunction"), s["id"])
for srv in gis.admin.servers.list():
    print("==", srv.url)
    try:
        lic = srv.system.licenses
        txt = json.dumps(lic).lower()
        feats = [f.get("name") for f in lic.get("features", [])] if isinstance(lic, dict) else []
        print("  network analyst licensed:", "network" in txt, "| features:", ", ".join(map(str, feats))[:300])
    except Exception as e:
        print("  licenses err:", e)
    try:
        cfg = srv.datastores.config
        print("  blockDataCopy:", cfg.get("blockDataCopy"))
    except Exception as e:
        print("  datastore config err:", e)
    try:
        print("  routing folders:", [f for f in srv.services.folders if "rout" in f.lower() or "logist" in f.lower()])
    except Exception as e:
        print("  folders err:", e)
print("helper route service:", gis.properties.get("helperServices", {}).get("route"))
