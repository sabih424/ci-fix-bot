"""Run the benchmark: the offline CLI on every case, then re-check its fix in Docker.

Usage (repo root, after `npm run build` and inject_bugs.py):
    .venv/bin/python bench/run_bench.py --model gpt-4o-mini --runs 3 --log-mode both
    .venv/bin/python bench/run_bench.py --model oracle      # harness self-test, not a result

Models are defined in bench/models.json. API keys are read from the env var
named there and never written anywhere. Paid models print a cost estimate
and need --yes to start.

For each (case, log mode, run): copy the broken repo, run
`node dist/cli/index.js` (which diagnoses, fixes and verifies with the host's
pinned tools), apply the accepted fixes to a fresh copy, re-run the failing
command in the bench container (the fix-rate check), and run the other
checks to catch regressions. One JSON line per run goes to
bench/results/<model>.jsonl.
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent
BENCH = ROOT / "bench"
sys.path[:0] = [str(BENCH), str(ROOT / "fixtures")]

from capture import IGNORE  # noqa: E402
from docker_env import CheckContainer  # noqa: E402
from oracle import OracleState, make_server  # noqa: E402

CASES = BENCH / "cases"
RESULTS = BENCH / "results"
WORK = BENCH / ".work"
CLI = ROOT / "dist" / "cli" / "index.js"
ALL_CHECKS = {
    "lint": ["ruff", "check", "."],
    "format": ["black", "--check", "."],
    "type": ["mypy"],
    "test": ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider"],
}


class ModelSpec(BaseModel):
    provider: str
    model: str
    base_url: str
    api_key_env: str | None = None
    # USD per 1M tokens, for the pre-run estimate only (the CLI reports real usage).
    price_in: float | None = None
    price_out: float | None = None
    local: bool = False


class Record(BaseModel):
    case_id: str
    true_class: str
    operator: str
    repo: str
    model: str
    log_mode: str
    run: int
    started_at: str
    commit: str
    cli_ok: bool
    cli_error: str | None
    classifier_class: str | None
    final_class: str | None
    diagnosis_ok: bool
    fixes: int
    rejected: int
    reject_reasons: list[str]
    statuses: list[str]
    fixed: bool
    regressions: list[str]
    localized: bool
    patch_lines: int
    truth_lines: int
    raw_chars: int
    reduced_chars: int
    sent_log_chars: int
    input_tokens: int
    output_tokens: int
    cost_usd: float | None
    latency_ms: int
    check_output_tail: str


def git_commit() -> str:
    r = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=False)
    dirty = subprocess.run(["git", "status", "--porcelain", "--", "src"], cwd=ROOT, capture_output=True, text=True, check=False)
    return r.stdout.strip() + ("-dirty" if dirty.stdout.strip() else "")


def apply_fixes(text: str, fixes: list[dict[str, Any]]) -> str:
    """Same semantics as src/core/patch.ts applyFixes."""
    trailing = text.endswith("\n")
    lines = (text[:-1] if trailing else text).split("\n") if text else []
    for f in sorted(fixes, key=lambda x: -int(x["start_line"])):
        rep = str(f["replacement"])
        rep_lines = [] if rep == "" else (rep[:-1] if rep.endswith("\n") else rep).split("\n")
        lines[int(f["start_line"]) - 1 : int(f["end_line"])] = rep_lines
    return "\n".join(lines) + ("\n" if trailing and lines else "")


def truth_size(diff: str) -> int:
    minus = sum(1 for l in diff.split("\n") if l.startswith("-") and not l.startswith("---"))
    plus = sum(1 for l in diff.split("\n") if l.startswith("+") and not l.startswith("+++"))
    return max(minus, plus)


def patch_size(fixes: list[dict[str, Any]]) -> int:
    n = 0
    for f in fixes:
        rep = str(f["replacement"])
        added = 0 if rep == "" else len(rep.rstrip("\n").split("\n"))
        n += max(int(f["end_line"]) - int(f["start_line"]) + 1, added)
    return n


def localized(fixes: list[dict[str, Any]], truth: list[dict[str, Any]]) -> bool:
    return any(
        f["file"] == t["file"] and int(f["start_line"]) - 5 <= int(t["line"]) <= int(f["end_line"]) + 5
        for f in fixes
        for t in truth
    )


def run_one(
    box: CheckContainer,
    case: dict[str, Any],
    spec: ModelSpec,
    model_name: str,
    mode: str,
    run: int,
    verify: bool,
    commit: str,
    oracle: OracleState | None,
    oracle_lock: threading.Lock,
) -> Record:
    cdir = CASES / case["id"]
    wdir = WORK / model_name / case["id"] / f"{mode}-{run}"
    if wdir.exists():
        shutil.rmtree(wdir)
    shutil.copytree(cdir / "repo", wdir / "repo", ignore=IGNORE)
    out_json = wdir / "result.json"
    argv = [
        "node", str(CLI), "--log", str(cdir / "raw.txt"), "--repo", str(wdir / "repo"), "--root", case["root"],
        "--changed-files", ",".join(case["changed_files"]),
        "--provider", spec.provider, "--model", spec.model, "--base-url", spec.base_url, "--out", str(out_json),
    ]
    if spec.api_key_env:
        argv += ["--api-key-env", spec.api_key_env]
    if mode == "raw_tail":
        argv.append("--raw-tail")
    if verify:
        argv.append("--verify")
    env = {**os.environ, "PATH": f"{ROOT / '.venv' / 'bin'}:{os.environ.get('PATH', '')}", "PYTHONDONTWRITEBYTECODE": "1"}

    started = datetime.now(UTC).isoformat(timespec="seconds")
    t0 = time.monotonic()
    if oracle is not None:
        oracle_lock.acquire()
        oracle.case = case
        oracle.broken = {f: (cdir / "repo" / f).read_text().split("\n") for f in case["changed_files"]}
    try:
        proc = subprocess.run(argv, cwd=ROOT, env=env, capture_output=True, text=True, timeout=600, check=False)
    finally:
        if oracle is not None:
            oracle_lock.release()
    latency = int((time.monotonic() - t0) * 1000)

    base: dict[str, Any] = {
        "case_id": case["id"], "true_class": case["class"], "operator": case["operator"], "repo": case["repo"],
        "model": model_name, "log_mode": mode, "run": run, "started_at": started, "commit": commit,
        "truth_lines": truth_size(case["ground_truth_diff"]), "latency_ms": latency,
    }
    if proc.returncode != 0 or not out_json.exists():
        return Record(
            **base, cli_ok=False, cli_error=(proc.stderr or proc.stdout)[-500:], classifier_class=None, final_class=None,
            diagnosis_ok=False, fixes=0, rejected=0, reject_reasons=[], statuses=[], fixed=False, regressions=[], localized=False, patch_lines=0,
            raw_chars=0, reduced_chars=0, sent_log_chars=0, input_tokens=0, output_tokens=0, cost_usd=None, check_output_tail="",
        )
    res = json.loads(out_json.read_text())
    fixes: list[dict[str, Any]] = res["fixes"]
    statuses = [s["status"] for s in res["fix_status"]]
    # Fixes the CLI's own verification marked as failing would not be suggested.
    posted = [f for f, s in zip(fixes, statuses, strict=True) if s != "failed_verification"]

    fixed = False
    regressions: list[str] = []
    tail = ""
    if posted:
        check_dir = wdir / "check"
        shutil.copytree(cdir / "repo", check_dir, ignore=IGNORE)
        by_file: dict[str, list[dict[str, Any]]] = {}
        for f in posted:
            by_file.setdefault(f["file"], []).append(f)
        for file, fs in by_file.items():
            p = check_dir / file
            p.write_text(apply_fixes(p.read_text(), fs))
        code, out = box.run(case["failing_cmd"], check_dir)
        fixed = code == 0
        tail = out[-800:]
        for name, cmd in ALL_CHECKS.items():
            if cmd == case["failing_cmd"]:
                continue
            if box.run(cmd, check_dir)[0] != 0:
                regressions.append(name)

    diag = res.get("diagnosis")
    return Record(
        **base,
        cli_ok=True,
        cli_error=res.get("diagnosis_error"),
        classifier_class=res["classification"]["failureClass"],
        final_class=(diag or {}).get("failure_class") or res["classification"]["failureClass"],
        diagnosis_ok=diag is not None,
        fixes=len(posted),
        rejected=len(res["rejected"]),
        reject_reasons=[r["reason"] for r in res["rejected"]],
        statuses=statuses,
        fixed=fixed,
        regressions=regressions,
        localized=localized(posted, case["fix_locations"]),
        patch_lines=patch_size(posted),
        raw_chars=res["reduce_stats"]["rawChars"],
        reduced_chars=res["reduce_stats"]["reducedChars"],
        sent_log_chars=res["sent_log_chars"],
        input_tokens=res["usage"]["input_tokens"],
        output_tokens=res["usage"]["output_tokens"],
        cost_usd=res["usage"]["cost_usd"],
        check_output_tail=tail,
    )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="name in bench/models.json, or 'oracle'")
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--log-mode", choices=["reduced", "raw_tail", "both"], default="reduced")
    ap.add_argument("--cases", default="*", help="glob over case ids")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--no-verify", action="store_true", help="skip the CLI's own verification step")
    ap.add_argument("--yes", action="store_true", help="start a paid run without asking")
    args = ap.parse_args()

    if not CLI.exists():
        print("dist/cli/index.js missing: run `npm run build` first", file=sys.stderr)
        return 2
    index = json.loads((CASES / "index.json").read_text())
    ids = [c["id"] for c in index["cases"] if fnmatch.fnmatch(c["id"], args.cases)]
    if args.limit:
        ids = ids[: args.limit]
    cases = [json.loads((CASES / i / "case.json").read_text()) for i in ids]
    modes = ["reduced", "raw_tail"] if args.log_mode == "both" else [args.log_mode]

    oracle: OracleState | None = None
    server = None
    if args.model == "oracle":
        oracle = OracleState()
        server = make_server(oracle)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        spec = ModelSpec(provider="openai-compatible", model="oracle", base_url=f"http://127.0.0.1:{server.server_address[1]}/v1", local=True)
        args.concurrency = 1
    else:
        models = json.loads((BENCH / "models.json").read_text())
        if args.model not in models:
            print(f"unknown model {args.model}; add it to bench/models.json", file=sys.stderr)
            return 2
        spec = ModelSpec.model_validate(models[args.model])
        if spec.api_key_env and not os.environ.get(spec.api_key_env):
            print(f"set {spec.api_key_env} first", file=sys.stderr)
            return 2

    total = len(cases) * len(modes) * args.runs
    if not spec.local and spec.price_in is not None and spec.price_out is not None:
        # Rough upper bound: two calls per run, ~9k input and ~1k output tokens each.
        est = total * 2 * (9000 * spec.price_in + 1000 * spec.price_out) / 1_000_000
        print(f"{total} runs; rough cost upper bound ${est:.2f} at the configured prices")
        if not args.yes:
            print("re-run with --yes to start", file=sys.stderr)
            return 3
    elif not spec.local and not args.yes:
        print(f"{total} runs on a paid endpoint with no price configured; re-run with --yes", file=sys.stderr)
        return 3

    RESULTS.mkdir(parents=True, exist_ok=True)
    out_path = RESULTS / f"{args.model}.jsonl"
    commit = git_commit()
    lock = threading.Lock()
    oracle_lock = threading.Lock()
    done = 0
    jobs = [(c, m, r) for c in cases for m in modes for r in range(1, args.runs + 1)]

    with CheckContainer(BENCH, mount="/bench") as box, out_path.open("a", encoding="utf-8") as out:

        def work(job: tuple[dict[str, Any], str, int]) -> None:
            nonlocal done
            case, mode, run = job
            rec = run_one(box, case, spec, args.model, mode, run, not args.no_verify, commit, oracle, oracle_lock)
            with lock:
                out.write(rec.model_dump_json() + "\n")
                out.flush()
                done += 1
                print(f"[{done}/{total}] {case['id']} {mode} r{run}: {'FIXED' if rec.fixed else 'not fixed'}"
                      f"{' (cli error)' if not rec.cli_ok else ''}", flush=True)

        with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
            list(pool.map(work, jobs))
    if server:
        server.shutdown()
    shutil.rmtree(WORK / args.model, ignore_errors=True)
    print(f"appended {total} records to {out_path.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
