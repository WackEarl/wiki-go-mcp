#!/usr/bin/env python3
"""Regression tests for scripts/check-publish-workflow.py."""

import os
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHECK = os.path.join(ROOT, "scripts", "check-publish-workflow.py")

SETUP_NODE = "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce"


def workflow(job_permissions="      id-token: write\n      contents: read", setup_with="", publish_env=""):
    perms = f"    permissions:\n{job_permissions}\n" if job_permissions else ""
    setup = f"        with:\n{setup_with}" if setup_with else ""
    penv = f"        env:\n{publish_env}" if publish_env else ""
    return f"""name: Publish
on:
  push:
    tags: ["v*"]
permissions:
  contents: read
jobs:
  publish-npm:
    runs-on: ubuntu-latest
{perms}    steps:
      - uses: {SETUP_NODE}
{setup}      - name: Publish to npm
        run: npm publish --access public
{penv}"""


CASES = [
    (
        "repository publish.yml is accepted",
        None,
        0,
        None,
    ),
    (
        "OIDC publish without registry-url is accepted",
        workflow(),
        0,
        None,
    ),
    (
        "registry-url without token is rejected (v0.2.0 failure)",
        workflow(setup_with="          registry-url: https://registry.npmjs.org\n"),
        1,
        "registry-url",
    ),
    (
        "registry-url with an explicit NODE_AUTH_TOKEN is accepted",
        workflow(
            setup_with="          registry-url: https://registry.npmjs.org\n",
            publish_env="          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n",
        ),
        0,
        None,
    ),
    (
        "missing id-token permission is rejected",
        workflow(job_permissions="      contents: read"),
        1,
        "id-token: write",
    ),
    (
        "workflow-level id-token permission is accepted",
        workflow(job_permissions="").replace("permissions:\n  contents: read\n", "permissions:\n  contents: read\n  id-token: write\n"),
        0,
        None,
    ),
]

passed = failed = 0
for name, content, expected_code, fragment in CASES:
    if content is None:
        path = os.path.join(ROOT, ".github", "workflows", "publish.yml")
        result = subprocess.run([sys.executable, CHECK, path], capture_output=True, text=True)
    else:
        with tempfile.NamedTemporaryFile("w", suffix=".yml", delete=False) as fh:
            fh.write(content)
            path = fh.name
        result = subprocess.run([sys.executable, CHECK, path], capture_output=True, text=True)
        os.unlink(path)
    output = result.stdout + result.stderr
    ok = result.returncode == expected_code and (fragment is None or fragment in output)
    if ok:
        passed += 1
        print(f"  ok   {name}")
    else:
        failed += 1
        print(f"  FAIL {name}: exit {result.returncode}, output: {output.strip()}")

def registry_workflow(wait=True, wait_after=False):
    wait_step = """      - name: Wait until the npm version is available
        run: |
          version="$(node -p "require('./package.json').version")"
          until npm view "wiki-go-mcp@${version}" version >/dev/null 2>&1; do
            sleep 15
          done
"""
    publish_step = """      - name: Publish to the MCP Registry
        run: ./mcp-publisher publish server.json
"""
    if wait and not wait_after:
        body = wait_step + publish_step
    elif wait and wait_after:
        body = publish_step + wait_step
    else:
        body = publish_step
    return f"""name: Publish
on:
  push:
    tags: ["v*"]
jobs:
  publish-mcp-registry:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
    steps:
{body}"""


REGISTRY_CASES = [
    ("registry job with npm wait loop before publish is accepted", registry_workflow(wait=True), 0, None),
    ("registry job without npm wait is rejected (v0.2.1 race)", registry_workflow(wait=False), 1, "without waiting for the npm version"),
    ("npm wait loop after registry publish is rejected", registry_workflow(wait=True, wait_after=True), 1, "without waiting for the npm version"),
]

for name, content, expected_code, fragment in REGISTRY_CASES:
    with tempfile.NamedTemporaryFile("w", suffix=".yml", delete=False) as fh:
        fh.write(content)
        path = fh.name
    result = subprocess.run([sys.executable, CHECK, path], capture_output=True, text=True)
    os.unlink(path)
    output = result.stdout + result.stderr
    if result.returncode == expected_code and (fragment is None or fragment in output):
        passed += 1
        print(f"  ok   {name}")
    else:
        failed += 1
        print(f"  FAIL {name}: exit {result.returncode}, output: {output.strip()}")

print(f"\nResult: {passed} ok, {failed} failed")
sys.exit(0 if failed == 0 else 1)
