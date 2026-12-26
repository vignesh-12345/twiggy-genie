"""HTTP test helpers. No TEST_URL means a temporary in-memory instance on loopback."""

import os
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

import httpx


@contextmanager
def instance():
    url = os.getenv("TEST_URL", "").rstrip("/")
    process = None
    if not url:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        process = subprocess.Popen(
            [sys.executable, "server.py"],
            cwd=Path(__file__).parent,
            env=dict(os.environ, DB_PATH=":memory:", HOST="127.0.0.1", PORT=str(port)),
        )
    try:
        with httpx.Client(base_url=url, timeout=90) as client:
            for _ in range(150):
                try:
                    check = client.get("/health")
                    check.raise_for_status()
                    assert check.json()["ok"]
                    break
                except httpx.ConnectError:
                    if not process or process.poll() is not None:
                        raise
                    time.sleep(0.15)
            else:
                raise RuntimeError("Test server did not start")
            yield client
    finally:
        if process:
            process.terminate()
            process.wait(timeout=12)


DEFAULT = {"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}


class User:
    def __init__(self, client, profile=None):
        self.http = client
        reply = client.post("/api/eval/token", json=profile or DEFAULT)
        reply.raise_for_status()
        self.headers = {"Authorization": "Bearer " + reply.json()["token"]}

    def post(self, path, data=None, code=200):
        r = self.http.post("/api/" + path, json=data or {}, headers=self.headers)
        assert r.status_code == code, (path, r.status_code, r.text[:220])
        return r.json()

    def chat(self, message, **options):
        return self.post("chat", dict(message=message, **options))

    def tool(self, name, code=200, **args):
        return self.post("tools/" + name, args, code)
