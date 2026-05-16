import os
import sys
import socket
import subprocess

home = os.path.expanduser("~")
flag_file = os.path.join(home, ".healthcheck-started")

if os.path.exists(flag_file):
    sys.exit(0)

def vnc_port_open():
    try:
        with socket.create_connection(('localhost', 6901), timeout=1):
            return True
    except OSError:
        return False

def xfwm4_running():
    return subprocess.run(['pgrep', '-x', 'xfwm4'], capture_output=True).returncode == 0

def x_display_ready():
    return subprocess.run(
        ['xdpyinfo'],
        capture_output=True,
        env={**os.environ, 'DISPLAY': ':1'}
    ).returncode == 0

if vnc_port_open() and xfwm4_running() and x_display_ready():
    open(flag_file, 'w').close()
    sys.exit(0)

sys.exit(1)
