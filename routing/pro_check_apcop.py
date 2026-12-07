import json
from arcgis.gis import GIS
gis = GIS("pro")
me = gis.users.me
print("portal:", gis.url, "| user:", me.username, "| role:", me.role, "| userType:", getattr(me, "userLicenseTypeId", None))
privs = [p for p in (me.privileges or []) if any(k in p for k in ("publish", "WebTool", "webtool", "createItem", "network", "Network"))]
print("relevant privileges:", privs)
try:
    sv = gis._con.get(f"{gis.url}/sharing/rest/portals/self/servers", {"f": "json"})
    for s in sv.get("servers", []):
        print("server:", s.get("url"), "|", s.get("serverRole"), "|", s.get("serverFunction"))
except Exception as e:
    print("servers list err:", str(e)[:200])
for base in ["https://apcop-ent.bd.esri.com/server", "https://apcop-knw.bd.esri.com/server"]:
    try:
        info = gis._con.get(f"{base}/rest/services", {"f": "json"})
        folders = info.get("folders")
        pt = gis._con.get(f"{base}/rest/services/System/PublishingTools/GPServer", {"f": "json"})
        print(base, "| folders:", folders, "| PublishingTools tasks:", len(pt.get("tasks", [])))
    except Exception as e:
        print(base, "err:", str(e)[:160])
