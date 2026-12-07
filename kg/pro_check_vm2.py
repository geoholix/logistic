import json
from arcgis.gis import GIS
gis = GIS("pro")
SRV = "https://gis.esriindonesia.co.id/server"
c = gis._con
def get(path, **p):
    p.setdefault("f", "json")
    try:
        return c.get(SRV + path, p)
    except Exception as e:
        return {"error": str(e)[:200]}
lic = get("/admin/system/licenses")
txt = json.dumps(lic).lower()
print("licenses reachable:", "error" not in lic)
print("network analyst in licenses:", "network" in txt)
feats = [f.get("name") for f in lic.get("features", [])] if isinstance(lic, dict) else []
print("features:", feats[:40])
cfg = get("/admin/data/config")
print("data config:", {k: cfg.get(k) for k in ("blockDataCopy",)} if isinstance(cfg, dict) else cfg)
svc = get("/rest/services")
print("folders:", svc.get("folders"))
pt = get("/rest/services/System/PublishingTools/GPServer")
print("PublishingTools tasks:", pt.get("tasks"))
ks = get("/rest/services", f="json")
print("server info:", get("/rest/info").get("currentVersion"))
