"""Download real failed-job logs from the playground's GitHub Actions runs.

Usage (from the repo root, after the playground branches have been pushed):
    .venv/bin/python fixtures/fetch_gha_logs.py --repo sabih424/ci-fix-bot-playground

Uses `gh api` (read-only) and the same endpoint the action will use:
GET /repos/{o}/{r}/actions/jobs/{job_id}/logs. Each failed job's raw log is
saved verbatim to fixtures/logs/gha/<mutation-id>--<job>.txt with a sidecar.
The set of failed jobs must match playground_expected.json; otherwise nothing
is written for that branch and the script exits non-zero.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, cast
from urllib.parse import quote

FIXTURES = Path(__file__).resolve().parent
EXPECTED = FIXTURES / "playground_expected.json"
OUT = FIXTURES / "logs" / "gha"


def gh(path: str) -> str:
    proc = subprocess.run(
        ["gh", "api", path], capture_output=True, text=True, check=False, timeout=120
    )
    if proc.returncode != 0:
        raise RuntimeError(f"gh api {path} failed: {proc.stderr.strip()}")
    return proc.stdout


def gh_json(path: str) -> dict[str, Any]:
    return cast(dict[str, Any], json.loads(gh(path)))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True, help="owner/name of the playground repo")
    args = parser.parse_args()
    repo: str = args.repo
    expected: dict[str, dict[str, Any]] = json.loads(EXPECTED.read_text(encoding="utf-8"))

    OUT.mkdir(parents=True, exist_ok=True)
    problems = 0
    saved = 0
    for mutation_id, exp in expected.items():
        branch: str = exp["branch"]
        runs = gh_json(
            f"repos/{repo}/actions/runs?branch={quote(branch, safe='')}&event=push&per_page=1"
        )["workflow_runs"]
        if not runs:
            print(f"MISSING {branch}: no workflow run found (was it pushed?)")
            problems += 1
            continue
        run = runs[0]
        if run["status"] != "completed":
            print(f"PENDING {branch}: run {run['id']} is {run['status']}")
            problems += 1
            continue

        jobs = gh_json(f"repos/{repo}/actions/runs/{run['id']}/jobs?per_page=100")["jobs"]
        failed = {j["name"]: j for j in jobs if j["conclusion"] == "failure"}
        want: dict[str, str] = exp["jobs"]
        if set(failed) != set(want):
            print(f"MISMATCH {branch}: failed {sorted(failed)}, expected {sorted(want)}")
            problems += 1
            continue

        for name, job in sorted(failed.items()):
            steps = [s for s in job["steps"] if s["conclusion"] == "failure"]
            log = gh(f"repos/{repo}/actions/jobs/{job['id']}/logs")
            fixture_id = f"{mutation_id}--{name}"
            meta = {
                "id": fixture_id,
                "source": "gha",
                "repo": repo,
                "mutation_id": mutation_id,
                "class": want[name],
                "run_id": run["id"],
                "job_id": job["id"],
                "job_name": name,
                "failed_step": steps[0]["name"] if steps else "",
                "head_sha": run["head_sha"],
                "fix_locations": exp["fix_locations"],
                "ground_truth_diff": exp["ground_truth_diff"],
            }
            (OUT / f"{fixture_id}.txt").write_text(log, encoding="utf-8")
            (OUT / f"{fixture_id}.json").write_text(
                json.dumps(meta, indent=2) + "\n", encoding="utf-8"
            )
            saved += 1
            print(
                f"saved {fixture_id} ({want[name]}, step '{meta['failed_step']}', {len(log)} chars)"
            )

    print(f"\n{saved} logs saved, {problems} branch problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
