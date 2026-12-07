import sys, arcpy, arcgis
print("python", sys.version.split()[0], "| arcgis", arcgis.__version__, "| Pro", arcpy.GetInstallInfo()["Version"])
print("NA ext:", arcpy.CheckExtension("Network"))
print("active portal:", arcpy.GetActivePortalURL())
try:
    print("portals:", arcpy.ListPortalURLs())
except Exception as e:
    print("ListPortalURLs err", e)
for u in [arcpy.GetActivePortalURL()]:
    try:
        info = arcpy.GetSigninToken()
        print("signed in to active portal:", bool(info))
    except Exception as e:
        print("token err", e)
try:
    from arcgis.graph import KnowledgeGraph, Entity, EntityType  # noqa
    print("arcgis.graph classes OK")
except Exception as e:
    print("arcgis.graph import err:", e)
for m in ("pandas", "geopandas", "pyogrio", "networkx"):
    try:
        __import__(m); print(m, "ok")
    except Exception as e:
        print(m, "missing")
