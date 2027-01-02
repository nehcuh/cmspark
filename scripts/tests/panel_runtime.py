"""Isolated macOS runtime for production-extension checks. Never use the installed profile."""
import json
import os
import shutil
import signal
import socket
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path

HOST = "127.0.0.1"
PORT = 23401


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def app_resources(app):
    app = app.resolve(strict=True)
    resources = app / "Contents/Resources"
    check(
        (resources / "chrome-extension/manifest.json").is_file() and not (resources / "config.json").exists(),
        "expected a clean application",
    )
    subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", app], check=True)
    return resources


def private_extension(ext, root):
    """Route just this disposable copy to a separate user-owned loopback listener."""
    with socket.socket() as probe:
        probe.bind((HOST, 0))
        port = probe.getsockname()[1]
    check(port != PORT, "refusing to reuse the normal desktop port")
    extension = shutil.copytree(ext, root / "extension")
    script = extension / "static/background/index.js"
    source = script.read_text()
    default = f"ws://{HOST}:{PORT}"
    check(source.count(default) == 1, "unexpected service endpoint shape")
    script.write_text(source.replace(default, f"ws://{HOST}:{port}"))
    return extension, port


@contextmanager
def companion(root, data, port, node, entry, resources):
    # The listener must belong to this specific child, even after a port race.
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((HOST, port))
    path = json.dumps(str(root))
    allowed = " ".join(f"(subpath {json.dumps(str(directory))})" for directory in resources)
    profile = f"""(version 1)(allow default)
(deny file-read* (subpath {json.dumps(str(Path.home()))}))
(allow file-read* {allowed})
(deny file-write*)(allow file-write* (subpath {path})(literal "/dev/null"))
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*") (local unix-socket (subpath {path})))
(allow network-outbound (remote ip "localhost:*") (remote unix-socket (subpath {path})))"""
    env = {
        "HOME": str(root),
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "CMSPARK_DATA_DIR": str(data),
        "CMSPARK_SKIP_LOGIN_ENV": "1",
        "TMPDIR": str(root),
        "LANG": "en_US.UTF-8",
        "USER": "paneltest",
    }
    proc = subprocess.Popen(
        ["/usr/bin/sandbox-exec", "-p", profile, node, entry, "start"],
        cwd=root,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    try:
        secret = data / "ws_secret"
        for _ in range(220):
            check(proc.poll() is None, "isolated Companion exited")
            if (
                secret.is_file()
                and subprocess.run(
                    ["/usr/sbin/lsof", "-a", "-p", str(proc.pid), "-nP", f"-iTCP:{port}", "-sTCP:LISTEN"],
                    capture_output=True,
                    check=False,
                ).returncode
                == 0
            ):
                yield secret.read_text().strip()
                return
            time.sleep(0.08)
        raise TimeoutError("could not confirm ownership of the private listener")
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(4)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(2)
