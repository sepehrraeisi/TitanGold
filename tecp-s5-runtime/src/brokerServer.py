#!/usr/bin/env python3
"""S5 broker front-end. Authenticates callers with SO_PEERCRED, then serializes
coordinator mutations. Agents cannot open the Task Manager store directly.
"""
import fcntl
import grp
import json
import os
import re
import socket
import struct
import subprocess
import sys
import threading
import time

SO_PEERCRED = 17
REDACT_PATTERNS = (
    re.compile(r"(?i)(api[_-]?key|authorization|bearer|private[_-]?key)\s*[:=]\s*\S+"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S),
    re.compile(r"\b[A-Za-z0-9_\-]{32,}\b"),
)


def peercred(conn):
    raw = conn.getsockopt(socket.SOL_SOCKET, SO_PEERCRED, struct.calcsize("3i"))
    pid, uid, gid = struct.unpack("3i", raw)
    return {"pid": pid, "uid": uid, "gid": gid}


def coordinator_env():
    env = os.environ.copy()
    return env


def node_bin():
    configured = os.environ.get("TECP_S5_NODE")
    if configured:
        return configured
    installed = "/usr/local/lib/tecp-s5/node/bin/node"
    if os.path.exists(installed):
        return installed
    # Offline successor QA runs before S5 runtime installation.
    return "node"


def lock_path():
    return os.environ.get("TECP_S5_BROKER_LOCK", "/var/lib/tecp-s5-control/broker.lock")


def diagnostics_path():
    return os.environ.get(
        "TECP_S5_BROKER_DIAGNOSTICS",
        "/var/lib/tecp-s5-control/broker-diagnostics.jsonl",
    )


def redact(text):
    if not text:
        return ""
    out = str(text)
    for pattern in REDACT_PATTERNS:
        out = pattern.sub("[REDACTED]", out)
    return out[-2000:]


def append_diagnostic(record):
    path = diagnostics_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(record) + "\n")


def with_broker_lock(fn):
    path = lock_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a+", encoding="utf-8") as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            return fn()
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def run_coordinator(coordinator, request, peer):
    def invoke():
        proc = subprocess.run(
            [node_bin(), coordinator],
            input=json.dumps({"request": request, "peer": peer}).encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
            env=coordinator_env(),
        )
        stdout = proc.stdout.decode("utf-8", errors="replace")
        stderr = proc.stderr.decode("utf-8", errors="replace")
        parsed = None
        if stdout.strip():
            try:
                parsed = json.loads(stdout)
            except json.JSONDecodeError:
                parsed = None
        if proc.returncode != 0:
            diagnostic = {
                "kind": "S5_BROKER_COORDINATOR_DIAGNOSTIC",
                "atMs": int(time.time() * 1000),
                "op": request.get("op") if isinstance(request, dict) else None,
                "returncode": proc.returncode,
                "stdout": redact(stdout),
                "stderr": redact(stderr),
                "parsedCode": parsed.get("code") if isinstance(parsed, dict) else None,
            }
            try:
                append_diagnostic(diagnostic)
            except Exception:
                pass
            if isinstance(parsed, dict):
                parsed = dict(parsed)
                parsed["brokerDiagnosticPreserved"] = True
                parsed["brokerReturncode"] = proc.returncode
                return parsed
            return {
                "ok": False,
                "code": "BROKER_COORDINATOR_FAILED",
                "stderr": redact(stderr),
                "stdout": redact(stdout),
                "brokerDiagnosticPreserved": True,
            }
        if isinstance(parsed, dict):
            return parsed
        return {
            "ok": False,
            "code": "BROKER_COORDINATOR_FAILED",
            "stderr": redact(stderr),
            "stdout": redact(stdout),
            "brokerDiagnosticPreserved": True,
        }

    return with_broker_lock(invoke)


def sweep_loop(coordinator, interval_s):
    while True:
        time.sleep(interval_s)
        try:
            run_coordinator(
                coordinator,
                {"op": "sweepExpired"},
                {"uid": 0, "gid": 0, "pid": os.getpid(), "role": "PROVISIONING"},
            )
        except Exception:
            pass


def main():
    socket_path = os.environ.get("TECP_S5_SOCKET", "/var/lib/tecp-s5/broker.sock")
    coordinator = os.environ.get(
        "TECP_S5_COORDINATOR",
        "/usr/local/lib/tecp-s5/srcroot/tecp-s5-runtime/src/coordinatorCli.js",
    )
    if os.path.exists(socket_path):
        os.unlink(socket_path)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(socket_path)
    # PEERCRED remains the authorization boundary. The socket must be reachable
    # by signed session principals and declared provisioning UIDs. The parent
    # directory stays non-writable so callers cannot replace the socket.
    os.chmod(socket_path, 0o666)
    if os.geteuid() == 0:
        try:
            gid = grp.getgrnam("tecp-s5").gr_gid
            os.chown(socket_path, 0, gid)
        except KeyError:
            pass
    server.listen(16)
    provisioning_uids = {
        int(x) for x in os.environ.get("TECP_S5_PROVISIONING_UIDS", "0,1000").split(",") if x
    }
    sweep_interval = float(os.environ.get("TECP_S5_SWEEP_INTERVAL_S", "5"))
    if sweep_interval > 0:
        threading.Thread(
            target=sweep_loop,
            args=(coordinator, sweep_interval),
            daemon=True,
        ).start()
    while True:
        conn, _ = server.accept()
        try:
            creds = peercred(conn)
            data = b""
            while not data.endswith(b"\n"):
                chunk = conn.recv(65536)
                if not chunk:
                    break
                data += chunk
            request = json.loads(data.decode("utf-8") or "{}")
            peer = {
                "uid": creds["uid"],
                "gid": creds["gid"],
                "pid": creds["pid"],
                "role": "PROVISIONING" if creds["uid"] in provisioning_uids else "SESSION",
            }
            payload = run_coordinator(coordinator, request, peer)
            conn.sendall((json.dumps(payload) + "\n").encode("utf-8"))
        except Exception as exc:  # fail closed
            try:
                conn.sendall((json.dumps({"ok": False, "code": "BROKER_FAIL_CLOSED", "message": str(exc)}) + "\n").encode("utf-8"))
            except Exception:
                pass
        finally:
            conn.close()


if __name__ == "__main__":
    sys.exit(main())
