#!/usr/bin/env python3
"""Check that publish workflows can use npm Trusted Publishing (OIDC).

Fails when a job that runs `npm publish` / `npm stage publish`:
  * does not have `permissions: id-token: write` (job or workflow level), or
  * uses actions/setup-node with `registry-url` without passing a real
    NODE_AUTH_TOKEN. setup-node then writes `//registry.npmjs.org/:_authToken=
    ${NODE_AUTH_TOKEN}` into the runner .npmrc, and with the variable unset npm
    keeps the literal placeholder as the auth token, so the publish is sent
    with a bogus token and npm answers 404.

Usage: scripts/check-publish-workflow.py [workflow.yml ...]
Default: every file in .github/workflows/.
"""

import glob
import re
import sys

import yaml

PUBLISH_RE = re.compile(r"\bnpm\s+(stage\s+)?publish\b")
REGISTRY_PUBLISH_RE = re.compile(r"\bmcp-publisher\s+publish\b")
NPM_VIEW_RE = re.compile(r"\bnpm\s+view\b")
LOOP_RE = re.compile(r"^\s*(until|while)\b", re.MULTILINE)
TOKEN_ENV = ("NODE_AUTH_TOKEN", "NPM_TOKEN")


def effective_permissions(workflow, job):
    perms = job.get("permissions", workflow.get("permissions"))
    return perms


def has_id_token_write(perms):
    if isinstance(perms, str):
        return perms == "write-all"
    if isinstance(perms, dict):
        return perms.get("id-token") == "write"
    return False


def env_has_token(env):
    return isinstance(env, dict) and any(k in env and env[k] not in (None, "") for k in TOKEN_ENV)


def check_workflow(path):
    errors = []
    with open(path, encoding="utf-8") as fh:
        workflow = yaml.safe_load(fh) or {}
    jobs = workflow.get("jobs") or {}
    for job_name, job in jobs.items():
        if not isinstance(job, dict):
            continue
        steps = job.get("steps") or []
        publishes = any(PUBLISH_RE.search(str(step.get("run", ""))) for step in steps if isinstance(step, dict))
        if not publishes:
            continue

        if not has_id_token_write(effective_permissions(workflow, job)):
            errors.append(
                f"{path}: job '{job_name}' runs npm publish without 'permissions: id-token: write' "
                "(required for npm Trusted Publishing via OIDC)."
            )

        job_env = job.get("env")
        wf_env = workflow.get("env")
        for step in steps:
            if not isinstance(step, dict):
                continue
            uses = str(step.get("uses", ""))
            if not uses.startswith("actions/setup-node@"):
                continue
            with_ = step.get("with") or {}
            if "registry-url" not in with_:
                continue
            # npm expands ${NODE_AUTH_TOKEN} in .npmrc when `npm publish` runs, so a
            # token set on the setup-node step, on any later step, on the job, or on
            # the workflow counts.
            token_supplied = (
                env_has_token(job_env)
                or env_has_token(wf_env)
                or any(env_has_token(s.get("env")) for s in steps if isinstance(s, dict))
            )
            if not token_supplied:
                errors.append(
                    f"{path}: job '{job_name}' runs npm publish and uses actions/setup-node with "
                    "'registry-url' but no NODE_AUTH_TOKEN. setup-node writes an _authToken placeholder "
                    "into .npmrc that blocks npm Trusted Publishing (OIDC). Remove 'registry-url'."
                )
    for job_name, job in jobs.items():
        if isinstance(job, dict):
            errors.extend(check_registry_wait(path, job_name, job.get("steps") or []))
    return errors


def check_registry_wait(path, job_name, steps):
    """A job that publishes to the MCP Registry must first wait until the npm
    version is available, because npm can take a few minutes to serve a freshly
    published version and the registry rejects unknown npm versions (HTTP 400)."""
    runs = [str(step.get("run", "")) if isinstance(step, dict) else "" for step in steps]
    registry_idx = [i for i, run in enumerate(runs) if REGISTRY_PUBLISH_RE.search(run)]
    if not registry_idx:
        return []
    first_registry = registry_idx[0]
    for run in runs[:first_registry]:
        if NPM_VIEW_RE.search(run) and LOOP_RE.search(run):
            return []
    return [
        f"{path}: job '{job_name}' publishes to the MCP Registry without waiting for the npm "
        "version. Add a step before 'mcp-publisher publish' that polls 'npm view <package>@<version>' "
        "in an until/while loop."
    ]


def main(argv):
    paths = argv[1:] or sorted(glob.glob(".github/workflows/*.yml") + glob.glob(".github/workflows/*.yaml"))
    if not paths:
        print("error: no workflow files found", file=sys.stderr)
        return 1
    errors = []
    for path in paths:
        errors.extend(check_workflow(path))
    if errors:
        for err in errors:
            print(f"error: {err}", file=sys.stderr)
        return 1
    print(f"ok: npm publish jobs are set up for Trusted Publishing ({len(paths)} workflow file(s) checked)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
