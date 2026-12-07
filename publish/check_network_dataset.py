"""
Pre-publish check, run in ArcGIS Pro's Python (Python window or propy.bat):

    "C:\\Program Files\\ArcGIS\\Pro\\bin\\Python\\scripts\\propy.bat" check_network_dataset.py

Confirms the network dataset has directions configured and travel modes,
both required by Publish Routing Services (errors 30055 / 30253).
"""
import sys
import arcpy

ND = sys.argv[1] if len(sys.argv) > 1 else r"D:\git\SupplyChain\data\network\multimodal.gdb\Network\Multimodal_ND"

desc = arcpy.Describe(ND)
print("Network dataset:", ND)
print("Supports directions:", getattr(desc, "supportsDirections", "unknown"))
modes = arcpy.na.GetTravelModes(ND)
print("Travel modes:", ", ".join(modes.keys()) or "NONE")
print("Cost attributes:", ", ".join(a.name for a in desc.attributes if a.usageType == "Cost"))

if not getattr(desc, "supportsDirections", False):
    print("\nFIX: Network Dataset Properties > Directions > configure (street name field "
          "e.g. 'name'), save, then Build Network, then re-zip the gdb.")
if not modes:
    print("\nFIX: add at least one travel mode (scripts/14_add_travel_modes_to_template.py).")
