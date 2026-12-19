# -*- coding: utf-8 -*-
"""Multimodal routing web tool for Indonesia (road, ferry, sea, rail, air).

Solves a route on Multimodal_ND with one of the travel modes T1-T6 and returns
  - routes : route line with total km, hours, Rp/ton, Rp total, GenCost
  - legs   : the mode chain (ROAD > FERRY > ROAD ...) with km / minutes / cost per leg
Stops snap to ROAD edges in Indonesia and to CITY stubs at the 45 foreign gateways (terminals are reached
through connector / access edges).
"""
import arcpy

ND = r"D:\git\SupplyChain\data\network\multimodal.gdb\Network\Multimodal_ND"
EDGES = r"D:\git\SupplyChain\data\network\multimodal.gdb\Network\Edges"
MODES = ["T1 Truck and Ferry", "T2 Truck Rail and Ferry", "T3 Short Sea Shipping",
         "T4 Truck and Air", "T5 Cheapest All Modes", "T6 Fastest All Modes"]


class Toolbox(object):
    def __init__(self):
        self.label = "Multimodal Routing"
        self.alias = "multimodal"
        self.tools = [SolveMultimodalRoute]


class SolveMultimodalRoute(object):
    def __init__(self):
        self.label = "Solve Multimodal Route"
        self.description = "Door-to-door freight route on the Indonesia multimodal network."
        self.canRunInBackground = False

    def getParameterInfo(self):
        stops = arcpy.Parameter(displayName="Stops", name="stops", datatype="GPFeatureRecordSetLayer",
                                parameterType="Required", direction="Input")
        mode = arcpy.Parameter(displayName="Travel Mode", name="travel_mode", datatype="GPString",
                               parameterType="Required", direction="Input")
        mode.filter.type = "ValueList"
        mode.filter.list = MODES
        mode.value = "T5 Cheapest All Modes"
        tons = arcpy.Parameter(displayName="Cargo (tons)", name="tons", datatype="GPDouble",
                               parameterType="Optional", direction="Input")
        tons.value = 20
        routes = arcpy.Parameter(displayName="Routes", name="routes", datatype="DEFeatureClass",
                                 parameterType="Derived", direction="Output")
        legs = arcpy.Parameter(displayName="Legs", name="legs", datatype="DETable",
                               parameterType="Derived", direction="Output")
        return [stops, mode, tons, routes, legs]

    def isLicensed(self):
        return True

    def updateParameters(self, parameters):
        return

    def updateMessages(self, parameters):
        return

    def execute(self, parameters, messages):
        import traceback
        try:
            self._run(parameters, messages)
        except Exception:
            messages.addErrorMessage(traceback.format_exc())
            raise

    def _run(self, parameters, messages):
        arcpy.CheckOutExtension("Network")
        arcpy.env.overwriteOutput = True
        stops = parameters[0].value
        mode_name = parameters[1].valueAsText
        tons = float(parameters[2].value or 20)

        route = arcpy.nax.Route(ND)
        route.travelMode = arcpy.nax.GetTravelModes(ND)[mode_name]
        route.accumulateAttributeNames = ["Minutes", "Kilometers", "CostRp", "GenCost"]
        # Indonesian stops snap to ROAD; stops abroad snap to the zero-cost CITY stub of a foreign gateway
        # (SupplyChain Phase 3, scripts 16-18). 50 km so a city-centre point abroad reaches its gateway.
        route.searchQuery = [["Edges", "mode IN ('ROAD','CITY')"]]
        route.searchTolerance = 50
        route.searchToleranceUnits = arcpy.nax.DistanceUnits.Kilometers
        route.returnRouteEdges = True
        route.routeShapeType = arcpy.nax.RouteShapeType.TrueShape
        route.load(arcpy.nax.RouteInputDataType.Stops, stops)
        result = route.solve()
        for m in result.solverMessages(arcpy.nax.MessageSeverity.All):
            messages.addMessage(str(m[-1]))
        if not result.solveSucceeded:
            raise arcpy.ExecuteError("Route could not be solved for " + mode_name)

        ws = arcpy.env.scratchGDB
        out_routes = ws + "/routes"
        result.export(arcpy.nax.RouteOutputDataType.Routes, out_routes)
        arcpy.management.AddField(out_routes, "travel_mode", "TEXT", field_length=40)
        arcpy.management.AddField(out_routes, "tons", "DOUBLE")
        arcpy.management.AddField(out_routes, "hours", "DOUBLE")
        arcpy.management.AddField(out_routes, "cost_rp_total", "DOUBLE")
        arcpy.management.AddField(out_routes, "mode_chain", "TEXT", field_length=255)

        # ---- legs from route edges
        tmp_edges = "memory/route_edges"
        result.export(arcpy.nax.RouteOutputDataType.RouteEdges, tmp_edges)
        rows = sorted(arcpy.da.SearchCursor(
            tmp_edges, ["SourceOID", "Attr_Kilometers", "Attr_Minutes", "Attr_CostRp", "Cumul_Minutes"]),
            key=lambda r: r[4])
        oids = sorted({r[0] for r in rows})
        info = {}
        for i in range(0, len(oids), 900):
            chunk = ",".join(map(str, oids[i:i + 900]))
            with arcpy.da.SearchCursor(EDGES, ["OID@", "mode", "conn_mode", "name"],
                                       where_clause=f"OBJECTID IN ({chunk})") as cur:
                for oid, m, cm, nm in cur:
                    info[oid] = (m, cm, nm)
        legs = []
        for oid, km, mins, cost, _ in rows:
            m, cm, nm = info.get(oid, ("?", None, None))
            label = f"transfer@{cm}" if m == "CONNECTOR" else m
            if legs and legs[-1]["mode"] == label:
                lg = legs[-1]; lg["km"] += km or 0; lg["min"] += mins or 0; lg["cost"] += cost or 0
                if nm: lg["to"] = nm
            else:
                legs.append({"mode": label, "km": km or 0, "min": mins or 0, "cost": cost or 0,
                             "from": nm, "to": nm})
        out_legs = ws + "/legs"
        if arcpy.Exists(out_legs):
            arcpy.management.Delete(out_legs)
        arcpy.management.CreateTable(ws, "legs")
        for f, t in [("seq", "SHORT"), ("mode", "TEXT"), ("km", "DOUBLE"), ("minutes", "DOUBLE"),
                     ("cost_rp_ton", "DOUBLE"), ("cost_rp_total", "DOUBLE"), ("from_name", "TEXT"),
                     ("to_name", "TEXT")]:
            arcpy.management.AddField(out_legs, f, t)
        with arcpy.da.InsertCursor(out_legs, ["seq", "mode", "km", "minutes", "cost_rp_ton", "cost_rp_total",
                                              "from_name", "to_name"]) as cur:
            for i, lg in enumerate(legs, 1):
                cur.insertRow([i, lg["mode"], round(lg["km"], 2), round(lg["min"], 1), round(lg["cost"]),
                               round(lg["cost"] * tons), (lg["from"] or "")[:250], (lg["to"] or "")[:250]])
        chain = " > ".join(l["mode"] for l in legs if not l["mode"].startswith("transfer"))
        tot_km = sum(l["km"] for l in legs)
        tot_min = sum(l["min"] for l in legs)
        tot_cost = sum(l["cost"] for l in legs)
        for f in ("total_km", "total_minutes", "cost_rp_ton"):
            arcpy.management.AddField(out_routes, f, "DOUBLE")
        with arcpy.da.UpdateCursor(out_routes, ["travel_mode", "tons", "hours", "cost_rp_total", "mode_chain",
                                                "total_km", "total_minutes", "cost_rp_ton"]) as cur:
            for r in cur:
                cur.updateRow([mode_name, tons, round(tot_min / 60, 1), round(tot_cost * tons), chain[:255],
                               round(tot_km, 1), round(tot_min, 1), round(tot_cost)])
        parameters[3].value = out_routes
        parameters[4].value = out_legs
        messages.addMessage(f"{mode_name}: {chain}")
