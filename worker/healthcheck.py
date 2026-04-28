import os
import sys

home = os.path.expanduser("~")
flag_file = os.path.join(home, ".healthcheck-started")
log_file = os.path.join(home, "vnc_startup.log")

if os.path.exists(flag_file):
    sys.exit(0)

try:
    with open(log_file) as f:
        if "Stream Connected:" in f.read():
            open(flag_file, "w").close()
            sys.exit(0)
except FileNotFoundError:
    pass

sys.exit(1)
