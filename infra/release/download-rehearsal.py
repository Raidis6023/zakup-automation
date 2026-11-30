#!/usr/bin/env python3
"""Download and verify a rehearsal artifact. Never load Docker or deploy."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import (
    HTTPRedirectHandler, ProxyHandler, Request, build_opener,
)

REPO = 'Raidis6023/zakup-automation'
REPO_ID = 1399083701
WORKFLOW_ID = 435109028
WORKFLOW_PATH = '.github/workflows/panda-offhost-build-rehearsal.yml'
BRANCH = 'infra/panda-offhost-build'
API = 'https://api.github.com/repos/' + REPO
MAX_ZIP = 2 * 1024**3
MAX_JSON = 1024**2
CHUNK = 1024**2

spec = importlib.util.spec_from_file_location('bundle', Path(__file__).with_name('verify-image-bundle.py'))
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)


def require(condition, message):
    if not condition:
        raise ValueError(message)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def signed_url_ok(url):
    p = urlsplit(url)
    host = p.hostname or ''
    return (
        p.scheme == 'https' and p.port in (None, 443)
        and not p.username and not p.password and not p.fragment
        and (host.endswith('.blob.core.windows.net')
             or host.endswith('.actions.githubusercontent.com'))
    )


def read_token(path):
    # A token must not be inherited from the invoking developer's environment.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        info = os.fstat(f.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and info.st_mode & 0o077 == 0, 'unsafe token file')
        token = f.read(1025).strip()
    require(bool(re.fullmatch(rb'[A-Za-z0-9_]{20,1024}', token)), 'invalid token file')
    return token.decode('ascii')


class GitHub:
    def __init__(self, token):
        self.headers = {'Authorization': 'Bearer ' + token,
                        'Accept': 'application/vnd.github+json',
                        'X-GitHub-Api-Version': '2022-11-28',
                        'User-Agent': 'panda-artifact-rehearsal'}
        self.opener = build_opener(ProxyHandler({}), NoRedirect())
        self.deadline = time.monotonic() + 300

    def request(self, url, authenticated=True):
        if authenticated:
            require(url.startswith(API + '/'), 'unexpected API URL')
        else:
            require(signed_url_ok(url), 'unexpected artifact host')
        require(time.monotonic() < self.deadline, 'download deadline')
        return self.opener.open(Request(url, headers=self.headers if authenticated else {}),
                                timeout=20)

    def json(self, suffix):
        with self.request(API + suffix) as response:
            data = response.read(MAX_JSON + 1)
        require(len(data) <= MAX_JSON, 'oversize API response')
        return json.loads(data)

    def download(self, artifact_id, size, expected_digest, destination):
        try:
            with self.request(API + f'/actions/artifacts/{artifact_id}/zip'):
                raise ValueError('expected GitHub download redirect')
        except HTTPError as exc:
            with exc:
                require(exc.code == 302, 'artifact redirect rejected')
                url = exc.headers.get('Location', '')
        require(signed_url_ok(url), 'unexpected artifact host')
        total = 0
        digest = hashlib.sha256()
        with self.request(url, authenticated=False) as response, destination.open('xb') as out:
            require(response.status == 200, 'artifact download failed')
            while chunk := response.read(CHUNK):
                total += len(chunk)
                require(total <= size and total <= MAX_ZIP
                        and time.monotonic() < self.deadline, 'download limit exceeded')
                digest.update(chunk)
                out.write(chunk)
        require(total == size and 'sha256:' + digest.hexdigest() == expected_digest,
                'download size or digest mismatch')


def select(api, sha, run_id, workflow_blob):
    require(bool(re.fullmatch(r'[0-9a-f]{40}', sha)), 'invalid source SHA')
    require(bool(re.fullmatch(r'[0-9a-f]{40}', workflow_blob)), 'invalid approved workflow blob')
    require(type(run_id) is int and run_id > 0, 'invalid run ID')
    run = api.json(f'/actions/runs/{run_id}')
    require(run.get('id') == run_id and run.get('workflow_id') == WORKFLOW_ID
            and run.get('path') == WORKFLOW_PATH
            and run.get('head_sha') == sha and run.get('head_branch') == BRANCH
            and run.get('event') == 'push' and run.get('run_attempt') == 1
            and run.get('status') == 'completed' and run.get('conclusion') == 'success'
            and run.get('repository', {}).get('id') == REPO_ID
            and run.get('head_repository', {}).get('id') == REPO_ID,
            'run provenance or status mismatch')
    workflow = api.json(f'/contents/{WORKFLOW_PATH}?ref={sha}')
    require(workflow.get('type') == 'file' and workflow.get('path') == WORKFLOW_PATH
            and workflow.get('sha') == workflow_blob, 'workflow not approved')
    listing = api.json(f'/actions/runs/{run_id}/artifacts?per_page=100')
    artifacts = listing.get('artifacts')
    require(isinstance(artifacts, list) and listing.get('total_count') == len(artifacts)
            and len(artifacts) == 1, 'unexpected artifact list')
    a = artifacts[0]
    wr = a.get('workflow_run', {})
    require(a.get('name') == 'panda-rehearsal-' + sha
            and a.get('expired') is False
            and wr.get('id') == run_id and wr.get('head_sha') == sha
            and wr.get('head_branch') == BRANCH and wr.get('repository_id') == REPO_ID
            and wr.get('head_repository_id') == REPO_ID,
            'artifact provenance mismatch')
    aid, size, digest = a.get('id'), a.get('size_in_bytes'), a.get('digest')
    require(type(aid) is int and aid > 0 and type(size) is int and 0 < size <= MAX_ZIP
            and isinstance(digest, str) and re.fullmatch(r'sha256:[0-9a-f]{64}', digest),
            'artifact size or digest rejected')
    return aid, size, digest


def receive(api, sha, run_id, workflow_blob, output):
    aid, size, digest = select(api, sha, run_id, workflow_blob)
    parent = output.parent
    require(parent.resolve() == parent.absolute(), 'staging parent must not traverse symlinks')
    info = parent.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_mode & 0o077 == 0, 'staging parent must be private')
    # ZIP and verified compressed image coexist during verification.
    require(shutil.disk_usage(parent).free >= 2 * size + 10 * 1024**3, 'insufficient free disk')
    output.mkdir(mode=0o700)
    try:
        archive = output / 'bundle.zip'
        api.download(aid, size, digest, archive)
        bundle.verify(archive, sha, digest, output / 'verified')
        archive.unlink()
    except BaseException:
        shutil.rmtree(output)
        raise
    print(f'PASS: rehearsal run {run_id}, artifact {aid}, source {sha}; Docker untouched')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source_sha')
    parser.add_argument('run_id', type=int)
    parser.add_argument('approved_workflow_blob')
    parser.add_argument('token_file', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    try:
        receive(GitHub(read_token(args.token_file)), args.source_sha, args.run_id,
                args.approved_workflow_blob, args.output)
    except Exception as exc:
        # Never log HTTP exceptions, signed URLs, or response bodies.
        parser.exit(1, f'ARTIFACT REJECTED: {type(exc).__name__}\n')


if __name__ == '__main__':
    main()
