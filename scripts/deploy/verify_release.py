#!/usr/bin/python3
"""Root-owned server release gate. Install a reviewed copy, never run from checkout."""
import http.client
import json
import os
import re
import stat
import sys
from urllib.parse import urlencode

REPO = "/repos/Raidis6023/zakup-automation"
TOKEN_PATH = "/etc/panda/deploy-control/github-token"
WORKFLOWS = {
    "panda-deployment.yml": {"docker-release", "windows-launcher"},
    "main-typecheck.yml": {"typecheck"},
}
SHA = re.compile(r"[0-9a-f]{40}")
MAX_RESPONSE = 2 * 1024 * 1024


class GateError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise GateError(message)


def read_token():
    fd = os.open(TOKEN_PATH, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as file:
        meta = os.fstat(file.fileno())
        require(stat.S_ISREG(meta.st_mode) and meta.st_uid == meta.st_gid == 0
                and stat.S_IMODE(meta.st_mode) == 0o600 and meta.st_nlink == 1,
                "Invalid token file permissions")
        token = file.read(4097).strip().decode("ascii")
    require(len(token) <= 4096 and re.fullmatch(r"[A-Za-z0-9_]+", token),
            "Invalid token format")
    return token


def github_get(path, token):
    # Fixed TLS host; never follow redirects or use proxy environment variables.
    connection = http.client.HTTPSConnection("api.github.com", timeout=15)
    try:
        connection.request("GET", REPO + path, headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "panda-release-gate",
        })
        response = connection.getresponse()
        require(response.status == 200, f"GitHub API HTTP {response.status}")
        body = response.read(MAX_RESPONSE + 1)
        require(len(body) <= MAX_RESPONSE, "GitHub response exceeds limit")
        return json.loads(body)
    finally:
        connection.close()


def verify_release(sha, get):
    require(isinstance(sha, str) and SHA.fullmatch(sha), "Invalid release SHA")
    protection = get("/branches/main/protection")
    required = protection.get("required_status_checks") or {}
    contexts = {entry.get("context") for entry in required.get("checks", [])
                if entry.get("app_id") == 15368}
    require(isinstance(protection.get("required_pull_request_reviews"), dict)
            and protection.get("enforce_admins", {}).get("enabled") is True
            and required.get("strict") is True
            and protection.get("allow_force_pushes", {}).get("enabled") is False
            and protection.get("allow_deletions", {}).get("enabled") is False
            and set().union(*WORKFLOWS.values()) <= contexts,
            "Branch protection does not meet deployment policy")
    query = urlencode({"branch": "main", "event": "push", "head_sha": sha, "per_page": 1})
    for workflow, required_jobs in WORKFLOWS.items():
        result = get(f"/actions/workflows/{workflow}/runs?{query}")
        runs = result.get("workflow_runs", [])
        require(len(runs) == 1, f"No latest push run: {workflow}")
        run = runs[0]
        require(run.get("head_sha") == sha and run.get("head_branch") == "main"
                and run.get("event") == "push" and run.get("status") == "completed"
                and run.get("conclusion") == "success",
                f"Unsuccessful or mismatched push run: {workflow}")
        run_id, attempt = run.get("id"), run.get("run_attempt")
        require(type(run_id) is int and run_id > 0 and type(attempt) is int and attempt > 0,
                "Invalid run identifier")
        jobs = get(f"/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100")
        rows = jobs.get("jobs", [])
        require(type(jobs.get("total_count")) is int and jobs["total_count"] == len(rows),
                "Incomplete job listing")
        for name in sorted(required_jobs):
            matches = [job for job in rows if job.get("name") == name]
            require(len(matches) == 1 and matches[0].get("status") == "completed"
                    and matches[0].get("conclusion") == "success",
                    f"Required job did not succeed: {name}")
    return True


def main():
    try:
        require(os.geteuid() == 0, "Root required")
        require(len(sys.argv) == 2 and SHA.fullmatch(sys.argv[1]), "One exact SHA required")
        token = read_token()
        verify_release(sys.argv[1], lambda path: github_get(path, token))
    except GateError as exc:
        print("Release gate denied: " + str(exc), file=sys.stderr)
        return 1
    except Exception:
        # Never print exception details containing headers, response data or token.
        print("Release gate denied: GitHub or local configuration unavailable", file=sys.stderr)
        return 1
    print("PASS: server verified required push CI for " + sys.argv[1])
    return 0


if __name__ == "__main__":
    sys.exit(main())
