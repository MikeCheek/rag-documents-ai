"""The agent's Python sandbox: POST /run executes one script and returns
its output and any matplotlib figures.

Each run gets its own temporary folder: files sent with the request are
written to ./data, figures are saved from ./out. The script runs in a
separate process with limits on time, CPU, memory, file size and open
files, and its whole process group is killed when time runs out. The
container itself has no internet access (docker-compose.yml)."""

import base64
import json
import os
import re
import resource
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 25 * 1024 * 1024
MAX_STDOUT = 20_000
MAX_STDERR = 8_000
MAX_FIGURES = 4
MAX_FIGURE_BYTES = 1_500_000
DEFAULT_TIMEOUT = 30
MAX_TIMEOUT = 60
MEMORY_BYTES = 1536 * 1024 * 1024
CONCURRENT = threading.Semaphore(2)

# Wraps the user's code: a headless plot backend, and every open figure
# saved afterwards (so plt.show() isn't needed).
RUNNER = r'''
import os, sys, runpy, traceback
os.environ["MPLBACKEND"] = "Agg"
code = open("main.py", encoding="utf-8").read()
status = 0
try:
    exec(compile(code, "main.py", "exec"), {"__name__": "__main__"})
except SystemExit as e:
    status = e.code if isinstance(e.code, int) else 0
except BaseException:
    traceback.print_exc()
    status = 1
finally:
    if "matplotlib.pyplot" in sys.modules:
        plt = sys.modules["matplotlib.pyplot"]
        for i, num in enumerate(plt.get_fignums()[:%d]):
            try:
                plt.figure(num).savefig(f"out/figure_{i + 1}.png", dpi=100, bbox_inches="tight")
            except Exception:
                pass
sys.stdout.flush()
sys.exit(status)
''' % MAX_FIGURES


def limits(timeout):
    def apply():
        os.setsid()
        resource.setrlimit(resource.RLIMIT_CPU, (timeout + 1, timeout + 1))
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY_BYTES, MEMORY_BYTES))
        resource.setrlimit(resource.RLIMIT_FSIZE, (50 * 1024 * 1024, 50 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    return apply


def safe_name(name):
    base = os.path.basename(str(name)) or "file"
    base = re.sub(r"[^\w.\- ]+", "_", base).strip(" .") or "file"
    return base[:120]


def run(payload):
    code = payload.get("code")
    if not isinstance(code, str) or not code.strip():
        return 400, {"error": "code is required"}
    timeout = min(max(int(payload.get("timeout") or DEFAULT_TIMEOUT), 1), MAX_TIMEOUT)
    work = tempfile.mkdtemp(prefix="run-")
    try:
        os.makedirs(os.path.join(work, "data"))
        os.makedirs(os.path.join(work, "out"))
        names = []
        for f in payload.get("files") or []:
            name = safe_name(f.get("name"))
            data = base64.b64decode(f.get("base64") or "") if f.get("base64") else str(f.get("text") or "").encode("utf-8")
            with open(os.path.join(work, "data", name), "wb") as fh:
                fh.write(data)
            names.append(name)
        with open(os.path.join(work, "main.py"), "w", encoding="utf-8") as fh:
            fh.write(code)
        with open(os.path.join(work, "runner.py"), "w", encoding="utf-8") as fh:
            fh.write(RUNNER)
        env = {
            "PATH": "/usr/local/bin:/usr/bin:/bin",
            "HOME": work,
            "MPLBACKEND": "Agg",
            "MPLCONFIGDIR": os.path.join(work, ".mpl"),
            "PYTHONIOENCODING": "utf-8",
            "OPENBLAS_NUM_THREADS": "2",
            "OMP_NUM_THREADS": "2",
        }
        proc = subprocess.Popen(
            [sys.executable, "-I", "runner.py"],
            cwd=work, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            preexec_fn=limits(timeout),
        )
        timed_out = False
        try:
            out, err = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            out, err = proc.communicate()
        # Anything the script left running in the background goes too.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
        figures = []
        out_dir = os.path.join(work, "out")
        for fname in sorted(os.listdir(out_dir))[:MAX_FIGURES]:
            data = open(os.path.join(out_dir, fname), "rb").read()
            if len(data) <= MAX_FIGURE_BYTES:
                figures.append(base64.b64encode(data).decode("ascii"))
        stdout = out.decode("utf-8", "replace")
        stderr = err.decode("utf-8", "replace")
        return 200, {
            "exitCode": proc.returncode,
            "timedOut": timed_out,
            "stdout": stdout[:MAX_STDOUT] + ("\n... (output truncated)" if len(stdout) > MAX_STDOUT else ""),
            "stderr": stderr[-MAX_STDERR:],
            "figures": figures,
            "files": names,
        }
    finally:
        shutil.rmtree(work, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {"ok": True})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/run":
            return self._send(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self._send(413, {"error": "request too large"})
        try:
            payload = json.loads(self.rfile.read(length))
        except ValueError:
            return self._send(400, {"error": "invalid JSON"})
        if not CONCURRENT.acquire(timeout=90):
            return self._send(503, {"error": "sandbox busy"})
        try:
            status, body = run(payload)
        except Exception as e:  # noqa: BLE001
            status, body = 500, {"error": str(e)[:500]}
        finally:
            CONCURRENT.release()
        self._send(status, body)

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
