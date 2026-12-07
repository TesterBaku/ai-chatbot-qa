"""Starts the TypeScript chatbot (app/server.ts) for a test session, or uses one
that is already running when CHATBOT_URL is set."""

import os
import signal
import socket
import subprocess
import time
from collections.abc import Iterator
from contextlib import contextmanager

import httpx

from .paths import REPO_ROOT, RESULTS_DIR


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@contextmanager
def chatbot_server(timeout_s: float = 30.0) -> Iterator[str]:
    if os.environ.get("CHATBOT_URL"):
        yield os.environ["CHATBOT_URL"].rstrip("/")
        return

    port = int(os.environ.get("PORT") or _free_port())
    base_url = f"http://127.0.0.1:{port}"
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    log = open(RESULTS_DIR / "server.log", "w", encoding="utf8")
    proc = subprocess.Popen(
        ["npx", "tsx", "app/server.ts"],
        cwd=REPO_ROOT,
        env={**os.environ, "PORT": str(port)},
        stdout=log,
        stderr=subprocess.STDOUT,
        start_new_session=True,  # its own process group, so npx and node stop together
    )
    try:
        deadline = time.monotonic() + timeout_s
        while True:
            if proc.poll() is not None:
                raise RuntimeError(f"Chatbot server exited early; see {RESULTS_DIR / 'server.log'}")
            try:
                if httpx.get(f"{base_url}/api/health", timeout=2).status_code == 200:
                    break
            except httpx.HTTPError:
                pass
            if time.monotonic() > deadline:
                raise RuntimeError(f"Chatbot server not healthy after {timeout_s}s")
            time.sleep(0.3)
        yield base_url
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(timeout=10)
        except (ProcessLookupError, subprocess.TimeoutExpired):
            os.killpg(proc.pid, signal.SIGKILL)
        log.close()
