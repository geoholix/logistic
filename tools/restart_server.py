# Restart the app server started by start_server.py in this Python session (re-reads .env).
import time
try:
    proc.terminate()
    proc.wait(timeout=10)
    print("stopped pid", proc.pid)
except NameError:
    print("no server started from this session")
except Exception as e:
    print("stop:", e)
time.sleep(1)
exec(open(r"D:\git\logistic\tools\start_server.py").read())
