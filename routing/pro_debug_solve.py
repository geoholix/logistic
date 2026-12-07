import arcpy, traceback
ND = r"D:\git\SupplyChain\data\network\multimodal.gdb\Network\Multimodal_ND"
stops = r"D:\git\logistic\routing\work\routing_work.gdb\Stops"
try:
    arcpy.CheckOutExtension("Network")
    tms = arcpy.nax.GetTravelModes(ND); print("modes:", list(tms))
    route = arcpy.nax.Route(ND); print("route ok")
    route.travelMode = tms["T5 Cheapest All Modes"]
    route.accumulateAttributeNames = ["Minutes", "Kilometers", "CostRp", "GenCost"]
    route.searchQuery = [["Edges", "mode = 'ROAD'"]]; print("searchQuery ok")
    route.searchTolerance = 25
    route.searchToleranceUnits = arcpy.nax.DistanceUnits.Kilometers
    route.returnRouteEdges = True; print("returnRouteEdges ok")
    route.routeShapeType = arcpy.nax.RouteShapeType.TrueShape
    route.load(arcpy.nax.RouteInputDataType.Stops, stops); print("loaded")
    r = route.solve(); print("solved:", r.solveSucceeded)
    for m in r.solverMessages(arcpy.nax.MessageSeverity.All): print(" msg:", m)
    r.export(arcpy.nax.RouteOutputDataType.RouteEdges, "memory/re"); print("edges fields:", [f.name for f in arcpy.ListFields("memory/re")])
except Exception:
    traceback.print_exc()
