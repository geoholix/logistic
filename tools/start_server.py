# Start the Multimodal Logistics Explorer server in the background (Windows), logging to server.log.
# Run from ArcGIS Pro's notebook:  exec(open(r'D:\git\logistic\tools\start_server.py').read())
import subprocess, shutil, os, time, urllib.request
APP = r"D:\git\logistic"
node = shutil.which("node")
print("node:", node)
if not node:
    raise SystemExit("Node.js not found on PATH")
log = open(os.path.join(APP, "server.log"), "w", encoding="utf-8")
proc = subprocess.Popen([node, "server.mjs"], cwd=APP, stdout=log, stderr=subprocess.STDOUT,
                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
time.sleep(2)
print("pid:", proc.pid, "| alive:", proc.poll() is None)
try:
    print(urllib.request.urlopen("http://127.0.0.1:8082/api/auth-config", timeout=5).read().decode()[:300])
except Exception as e:
    print("probe failed:", e)
print(open(os.path.join(APP, "server.log"), encoding="utf-8").read())
