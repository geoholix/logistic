# Restore Multimodal_ND (attributes + T1-T6 travel modes) by running
# SupplyChain/scripts/11_arcgis_build_and_solve.py with REBUILD = True.
p = r"D:\git\SupplyChain\scripts\11_arcgis_build_and_solve.py"
src = open(p, encoding="utf-8").read().replace("REBUILD = False", "REBUILD = True", 1)
g = {"__name__": "__main__", "__file__": p}
try:
    exec(compile(src, p, "exec"), g)
except SystemExit as e:
    print("script exit code:", e.code)
