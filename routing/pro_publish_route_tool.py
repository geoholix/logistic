# Run inside ArcGIS Pro (active portal = gis.esriindonesia.co.id).
# 1) test-solves the tool (Lampung Tengah -> Denpasar), 2) publishes it as a web tool
#    to the federated server with the network data copied to the server.
import os, arcpy
PYT = r"D:\git\logistic\routing\MultimodalRouting.pyt"
WORK = r"D:\git\logistic\routing\work"
SERVER = globals().get("SERVER", "https://gis.esriindonesia.co.id/server")
SERVICE = globals().get("SERVICE", "MultimodalRoute")
FOLDER = globals().get("FOLDER", "Logistics")
PUBLISH = globals().get("PUBLISH", False)

os.makedirs(WORK, exist_ok=True)
gdb = os.path.join(WORK, "routing_work.gdb")
if not arcpy.Exists(gdb):
    arcpy.management.CreateFileGDB(WORK, "routing_work.gdb")
stops = os.path.join(gdb, "Stops")
if arcpy.Exists(stops):
    arcpy.management.Delete(stops)
arcpy.management.CreateFeatureclass(gdb, "Stops", "POINT", spatial_reference=arcpy.SpatialReference(4326))
arcpy.management.AddField(stops, "Name", "TEXT", field_length=100)
with arcpy.da.InsertCursor(stops, ["Name", "SHAPE@XY"]) as cur:
    cur.insertRow(["Lampung Tengah", (105.21, -4.87)])
    cur.insertRow(["Denpasar", (115.2167, -8.65)])

arcpy.ImportToolbox(PYT)
print("tool imported; solving test route ...")
try:
    res = arcpy.multimodal.SolveMultimodalRoute(stops, "T5 Cheapest All Modes", 20)
except Exception:
    print("TOOL MESSAGES:\n" + arcpy.GetMessages())
    raise SystemExit("tool failed")
print(res.getMessages(0)[-400:])
r = res.getOutput(0)
with arcpy.da.SearchCursor(r, ["mode_chain", "total_km", "hours", "cost_rp_ton", "cost_rp_total"]) as c:
    for row in c:
        print("ROUTE:", row)
with arcpy.da.SearchCursor(res.getOutput(1), ["seq", "mode", "km", "minutes", "cost_rp_ton", "from_name", "to_name"]) as c:
    for row in c:
        print("  LEG:", row)

if PUBLISH:
    sddraft = os.path.join(WORK, SERVICE + ".sddraft")
    sd = os.path.join(WORK, SERVICE + ".sd")
    for p in (sddraft, sd):
        if os.path.exists(p):
            os.remove(p)
    print("creating sddraft ...")
    msgs = arcpy.CreateGPSDDraft(res, sddraft, SERVICE, server_type="FEDERATED_SERVER",
                                 connection_file_path=SERVER, copy_data_to_server=True,
                                 folder_name=FOLDER,
                                 summary="Multimodal freight routing (road, ferry, sea, rail, air) for Indonesia; travel modes T1-T6; returns route + mode legs.",
                                 tags="logistics,multimodal,routing,Indonesia",
                                 executionType="Synchronous", maximumRecords=5000,
                                 minInstances=1, maxInstances=2)
    print("analyzer:", msgs)
    if msgs.get("errors"):
        raise SystemExit("sddraft has errors - see above")
    print("staging (copies the network data) ...")
    arcpy.server.StageService(sddraft, sd)
    print("uploading to", SERVER, "...")
    arcpy.server.UploadServiceDefinition(sd, SERVER)
    print("PUBLISHED:", f"{SERVER}/rest/services/{FOLDER + '/' if FOLDER else ''}{SERVICE}/GPServer")
