import json
import os
import pathlib
import subprocess
import sys
import threading
import time

out = pathlib.Path(os.environ["REVIEW_OUT"])
fifo = out / "fixture.stdin"
stdout = out / "fixture.stdout"
stderr = out / "fixture.stderr"
os.mkfifo(fifo, 0o600)
fd = os.open(fifo, os.O_RDWR)
stdout.touch(mode=0o600)
stderr.touch(mode=0o600)

def forward():
    while data := os.read(0, 65536):
        while data:
            data = data[os.write(fd, data):]

threading.Thread(target=forward, daemon=True).start()
params = ["/usr/bin/open", "-n", "-W", "--stdin", str(fifo), "--stdout", str(stdout), "--stderr", str(stderr)]
for name in ("RUNNER_ENVIRONMENT", "RUNNER_OS", "REVIEW_OUT", "HOME", "CFFIXED_USER_HOME",
             "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "CMSPARK_DATA_DIR", "TMPDIR", "LLVM_PROFILE_FILE", "REVIEW_SWITCH"):
    params.extend(["--env", name + "=" + os.environ[name]])
proc = subprocess.Popen(params + [sys.argv[1]])
complete = False
deadline = time.monotonic() + 105
with stdout.open() as stream:
    while time.monotonic() < deadline:
        line = stream.readline()
        if line:
            print(line, end="", flush=True)
            if line.startswith("{") and json.loads(line).get("phase") == "complete":
                complete = True
        elif proc.poll() is not None:
            break
        else:
            time.sleep(0.03)
if proc.poll() is None:
    proc.terminate()
print(stderr.read_text(errors="replace")[-2600:], file=sys.stderr)
sys.exit(0 if complete and proc.wait(timeout=5) == 0 else 1)
