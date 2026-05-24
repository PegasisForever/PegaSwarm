"""Management HTTP API for git-daemon."""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

CLONE_TIMEOUT_SEC = 600
SSH_REF_RE = re.compile(
    r"^git@github\.com:(?P<owner>[^/]+)/(?P<repo>[^/]+?)(?:\.git)?/?$",
    re.IGNORECASE,
)
GITHUB_REF_RE = re.compile(
    r"^(?:https?://)?(?:www\.)?github\.com/(?P<owner>[^/]+)/(?P<repo>[^/]+?)(?:\.git)?/?$",
    re.IGNORECASE,
)
SHORTHAND_REF_RE = re.compile(
    r"^(?P<owner>[^/@:]+)/(?P<repo>[^/]+?)(?:\.git)?/?$"
)

BASE_DIR = os.environ.get("BASE_DIR", "/repos")
GIT_HTTP_PORT = int(os.environ.get("GIT_HTTP_PORT", "28740"))
MGMT_PORT = int(os.environ.get("MGMT_PORT", "28741"))
HEALTH_PROBE_TIMEOUT_SEC = 2

_create_lock = threading.Lock()


def _owner_repo(owner: str, repo: str) -> str | None:
    owner = owner.strip()
    repo = repo.strip().removesuffix(".git")
    if owner and repo:
        return f"{owner}/{repo}"
    return None


def normalize_github_ref(raw: str) -> str | None:
    """Return owner/repo, or None if the value is not a GitHub repository reference."""
    value = raw.strip()
    if not value:
        return None

    match = SSH_REF_RE.match(value)
    if match:
        return _owner_repo(match.group("owner"), match.group("repo"))

    match = GITHUB_REF_RE.match(value)
    if match:
        return _owner_repo(match.group("owner"), match.group("repo"))

    parsed = urlparse(value)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        host = parsed.netloc.lower().removeprefix("www.")
        if host == "github.com":
            parts = [p for p in parsed.path.strip("/").split("/") if p]
            if len(parts) >= 2:
                return _owner_repo(parts[0], parts[1])

    match = SHORTHAND_REF_RE.match(value)
    if match:
        return _owner_repo(match.group("owner"), match.group("repo"))

    return None


def github_token() -> str | None:
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if token:
        token = token.strip()
        if token:
            return token
    return None


def check_git_http() -> str | None:
    """Probe nginx + git-http-backend. None means healthy."""
    url = f"http://127.0.0.1:{GIT_HTTP_PORT}/_healthcheck.git/info/refs"
    try:
        request = Request(url, method="GET")
        with urlopen(request, timeout=HEALTH_PROBE_TIMEOUT_SEC) as response:
            if response.status in (200, 404):
                return None
            return f"unexpected status {response.status}"
    except HTTPError as exc:
        # Missing sentinel repo is expected (git-http-backend 404).
        if exc.code in (200, 404):
            return None
        return f"git http returned {exc.code}"
    except URLError as exc:
        return str(exc.reason or exc)


def resolve_head_sha(dest: str) -> str | None:
    """Return the HEAD commit SHA of a bare repo, or None if it can't be read."""
    result = subprocess.run(
        ["git", "--git-dir", dest, "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        return None
    sha = result.stdout.strip()
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        return None
    return sha


def clone_repo(github_ref: str, dest: str) -> subprocess.CompletedProcess[str]:
    """Clone a GitHub repo as a bare repository."""
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    run_kw: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "timeout": CLONE_TIMEOUT_SEC,
        "check": False,
        "env": env,
    }

    last_result: subprocess.CompletedProcess[str] | None = None
    token = github_token()
    if token:
        auth_url = f"https://x-access-token:{token}@github.com/{github_ref}.git"
        last_result = subprocess.run(
            ["git", "clone", "--bare", auth_url, dest],
            **run_kw,
        )
        if last_result.returncode == 0:
            return last_result

    last_result = subprocess.run(
        ["git", "clone", "--bare", f"https://github.com/{github_ref}.git", dest],
        **run_kw,
    )
    if last_result.returncode == 0:
        return last_result

    if token and last_result is not None:
        return last_result

    gh_result = subprocess.run(
        ["gh", "repo", "clone", github_ref, dest, "--", "--bare"],
        **run_kw,
    )
    if gh_result.returncode == 0:
        return gh_result
    if last_result is not None and (last_result.stderr or last_result.stdout):
        return last_result
    return gh_result


class ManagementHandler(BaseHTTPRequestHandler):
    server_version = "git-daemon-mgmt/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[mgmt] {self.address_string()} - {fmt % args}")

    def _send_json(self, status: HTTPStatus, body: dict[str, Any]) -> None:
        payload = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:
        if self.path == "/health":
            git_error = check_git_http()
            if git_error is None:
                self._send_json(
                    HTTPStatus.OK,
                    {"status": "ok", "git_http": "ok"},
                )
            else:
                self._send_json(
                    HTTPStatus.SERVICE_UNAVAILABLE,
                    {
                        "status": "unavailable",
                        "git_http": "unavailable",
                        "detail": git_error,
                    },
                )
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_POST(self) -> None:
        if self.path != "/repos":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})
            return

        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "invalid_request", "detail": "missing body"},
            )
            return

        try:
            body = json.loads(self.rfile.read(length))
        except json.JSONDecodeError:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "invalid_request", "detail": "invalid JSON"},
            )
            return

        raw_url = body.get("github_url")
        if not isinstance(raw_url, str):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "invalid_request", "detail": "github_url is required"},
            )
            return

        github_ref = normalize_github_ref(raw_url)
        if github_ref is None:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {
                    "error": "invalid_request",
                    "detail": "github_url must be a GitHub repo URL or owner/repo",
                },
            )
            return

        repo_id = str(uuid.uuid4())
        dest = os.path.join(BASE_DIR, f"{repo_id}.git")

        with _create_lock:
            if os.path.exists(dest):
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"error": "internal_error", "detail": "repo id collision"},
                )
                return

            result = clone_repo(github_ref, dest)

        if result.returncode != 0:
            if os.path.isdir(dest):
                subprocess.run(["rm", "-rf", dest], check=False)
            detail = (result.stderr or result.stdout or "gh repo clone failed").strip()
            self._send_json(
                HTTPStatus.BAD_GATEWAY,
                {"error": "clone_failed", "detail": detail[:2000]},
            )
            return

        subprocess.run(["chown", "-R", "www-data:www-data", dest], check=False)
        subprocess.run(
            ["git", "--git-dir", dest, "config", "http.receivepack", "true"],
            check=False,
        )

        head_sha = resolve_head_sha(dest)
        if head_sha is None:
            subprocess.run(["rm", "-rf", dest], check=False)
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {
                    "error": "internal_error",
                    "detail": "could not resolve HEAD of cloned repo",
                },
            )
            return

        self._send_json(
            HTTPStatus.CREATED,
            {
                "repo_id": repo_id,
                "path": f"/{repo_id}.git",
                "head_sha": head_sha,
            },
        )


def main() -> None:
    os.makedirs(BASE_DIR, exist_ok=True)
    server = ThreadingHTTPServer(("0.0.0.0", MGMT_PORT), ManagementHandler)
    print(f"[mgmt] listening on 0.0.0.0:{MGMT_PORT}, repos at {BASE_DIR}")
    server.serve_forever()


if __name__ == "__main__":
    main()
