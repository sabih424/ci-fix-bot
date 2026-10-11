"""Build bench/REPORT.md and plots from bench/results/*.jsonl.

Usage: .venv/bin/python bench/report.py

Every number in the report is computed here from the JSONL records. Oracle
runs are shown only as a harness check, never as a result.
"""

from __future__ import annotations

import json
import statistics
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

BENCH = Path(__file__).resolve().parent
RESULTS = BENCH / "results"
CLASSES = ["lint", "format", "type", "import_dep", "test_assert"]


def load() -> list[dict[str, Any]]:
    recs: list[dict[str, Any]] = []
    for p in sorted(RESULTS.glob("*.jsonl")):
        for line in p.read_text().splitlines():
            if line.strip():
                recs.append(json.loads(line))
    return recs


def pct(xs: list[bool]) -> float | None:
    return 100 * sum(xs) / len(xs) if xs else None


def fmt(v: float | None, suffix: str = "%") -> str:
    return "–" if v is None else f"{v:.1f}{suffix}"


def per_run_rate(recs: list[dict[str, Any]], key: str = "fixed") -> tuple[float | None, float | None]:
    """Mean and stdev across runs of the per-run rate (each run covers every case once)."""
    by_run: dict[int, list[bool]] = defaultdict(list)
    for r in recs:
        by_run[r["run"]].append(bool(r[key]))
    rates = [pct(v) for v in by_run.values() if v]
    vals = [x for x in rates if x is not None]
    if not vals:
        return None, None
    return statistics.mean(vals), (statistics.stdev(vals) if len(vals) > 1 else 0.0)


def pctile(xs: list[float], q: float) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    k = max(0, min(len(s) - 1, round(q * (len(s) - 1))))
    return s[k]


def main() -> int:
    recs = load()
    if not recs:
        print("no results yet")
        return 1
    real = [r for r in recs if r["model"] != "oracle"]
    oracle = [r for r in recs if r["model"] == "oracle"]
    models = sorted({r["model"] for r in real})
    lines: list[str] = ["# CI Fix Bot benchmark report", ""]
    commits = sorted({r["commit"] for r in recs})
    lines += [
        f"Generated {datetime.now(UTC).date()} from `bench/results/*.jsonl` by `bench/report.py`. Commits: {', '.join(commits)}.",
        "",
    ]
    cases = {r["case_id"]: r["true_class"] for r in recs}
    per_class = {c: sum(1 for v in cases.values() if v == c) for c in CLASSES}
    lines += [f"Cases: {len(cases)} injected bugs ({', '.join(f'{c} {n}' for c, n in per_class.items())}).", ""]

    if oracle:
        o = [r for r in oracle if r["log_mode"] == "reduced"]
        lines += [
            f"Harness check (oracle answers with the ground truth, not a result): fix rate {fmt(pct([r['fixed'] for r in o]))} over {len(o)} runs.",
            "",
        ]

    if not real:
        lines += ["No model runs yet. Every model number is TBD.", ""]
        (BENCH / "REPORT.md").write_text("\n".join(lines) + "\n")
        print("\n".join(lines))
        return 0

    # Fix rate by class (reduced log)
    lines += ["## Fix rate by class (reduced log)", "", "Mean ± stdev across runs. A case is fixed when its failing check passes in Docker after applying the bot's fixes.", ""]
    lines += ["| Model | Runs | Overall | " + " | ".join(CLASSES) + " |", "|---" * (3 + len(CLASSES)) + "|"]
    for m in models:
        rs = [r for r in real if r["model"] == m and r["log_mode"] == "reduced"]
        if not rs:
            continue
        mean, sd = per_run_rate(rs)
        cells = []
        for c in CLASSES:
            cm, csd = per_run_rate([r for r in rs if r["true_class"] == c])
            cells.append(f"{fmt(cm)} ± {fmt(csd, '')}")
        lines.append(f"| {m} | {len({r['run'] for r in rs})} | {fmt(mean)} ± {fmt(sd, '')} | " + " | ".join(cells) + " |")
    lines.append("")

    # Quality metrics
    lines += ["## Diagnosis and fix quality (reduced log)", ""]
    lines += ["| Model | Classifier accuracy | Final class accuracy | Verified precision | Localization (±5 lines) | Patch lines / truth | Regressions |", "|---|---|---|---|---|---|---|"]
    for m in models:
        rs = [r for r in real if r["model"] == m and r["log_mode"] == "reduced" and r["cli_ok"]]
        if not rs:
            continue
        verified = [r for r in rs if r["statuses"] and all(s == "verified" for s in r["statuses"])]
        with_fix = [r for r in rs if r["fixes"]]
        ratio = [r["patch_lines"] / r["truth_lines"] for r in with_fix if r["truth_lines"]]
        lines.append(
            f"| {m} | {fmt(pct([r['classifier_class'] == r['true_class'] for r in rs]))} "
            f"| {fmt(pct([r['final_class'] == r['true_class'] for r in rs]))} "
            f"| {fmt(pct([r['fixed'] for r in verified]))} (n={len(verified)}) "
            f"| {fmt(pct([r['localized'] for r in with_fix]))} "
            f"| {fmt(statistics.median(ratio) if ratio else None, '×')} "
            f"| {fmt(pct([bool(r['regressions']) for r in with_fix]))} |"
        )
    lines.append("")

    # Ablation
    if any(r["log_mode"] == "raw_tail" for r in real):
        lines += ["## Ablation: reduced log vs raw log tail", "", "| Model | Reduced | Raw tail | Avg chars sent (reduced → raw tail) |", "|---|---|---|---|"]
        for m in models:
            red = [r for r in real if r["model"] == m and r["log_mode"] == "reduced"]
            raw = [r for r in real if r["model"] == m and r["log_mode"] == "raw_tail"]
            if not red or not raw:
                continue
            a = statistics.mean(r["sent_log_chars"] for r in red if r["cli_ok"])
            b = statistics.mean(r["sent_log_chars"] for r in raw if r["cli_ok"])
            lines.append(f"| {m} | {fmt(per_run_rate(red)[0])} | {fmt(per_run_rate(raw)[0])} | {a:.0f} → {b:.0f} |")
        lines.append("")

    # Cost and latency
    lines += ["## Cost and latency (reduced log)", "", "| Model | Input tokens / case | Output tokens / case | Cost / case | Latency p50 | Latency p95 |", "|---|---|---|---|---|---|"]
    for m in models:
        rs = [r for r in real if r["model"] == m and r["log_mode"] == "reduced" and r["cli_ok"]]
        if not rs:
            continue
        costs = [r["cost_usd"] for r in rs if r["cost_usd"] is not None]
        lat = [r["latency_ms"] / 1000 for r in rs]
        cost = f"${statistics.mean(costs):.4f}" if costs else "unknown"
        lines.append(
            f"| {m} | {statistics.mean(r['input_tokens'] for r in rs):.0f} | {statistics.mean(r['output_tokens'] for r in rs):.0f} "
            f"| {cost} | {fmt(pctile(lat, 0.5), ' s')} | {fmt(pctile(lat, 0.95), ' s')} |"
        )
    lines.append("")

    red_all = [r for r in real if r["log_mode"] == "reduced" and r["cli_ok"]]
    if red_all:
        raw_avg = statistics.mean(r["raw_chars"] for r in red_all)
        red_avg = statistics.mean(r["reduced_chars"] for r in red_all)
        lines += [f"Log reduction on these cases: raw avg {raw_avg:.0f} chars → reduced avg {red_avg:.0f} chars ({100 * (red_avg - raw_avg) / raw_avg:+.1f}%).", ""]

    # Plots
    fig, ax = plt.subplots(figsize=(8, 4))
    width = 0.8 / max(1, len(models))
    for k, m in enumerate(models):
        rs = [r for r in real if r["model"] == m and r["log_mode"] == "reduced"]
        vals = [pct([r["fixed"] for r in rs if r["true_class"] == c]) or 0 for c in CLASSES]
        ax.bar([i + k * width for i in range(len(CLASSES))], vals, width, label=m)
    ax.set_xticks([i + width * (len(models) - 1) / 2 for i in range(len(CLASSES))], CLASSES)
    ax.set_ylabel("fix rate (%)")
    ax.set_ylim(0, 100)
    ax.legend()
    fig.tight_layout()
    fig.savefig(BENCH / "fix_rate_by_class.png", dpi=120)
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(6, 4))
    for m in models:
        rs = [r for r in real if r["model"] == m and r["log_mode"] == "reduced" and r["cli_ok"]]
        costs = [r["cost_usd"] for r in rs if r["cost_usd"] is not None]
        if not costs:
            continue
        ax.scatter(statistics.mean(costs), pct([r["fixed"] for r in rs]) or 0, s=60)
        ax.annotate(m, (statistics.mean(costs), pct([r["fixed"] for r in rs]) or 0))
    ax.set_xlabel("cost per case (USD)")
    ax.set_ylabel("fix rate (%)")
    fig.tight_layout()
    fig.savefig(BENCH / "cost_vs_fix_rate.png", dpi=120)
    plt.close(fig)
    lines += ["![fix rate by class](fix_rate_by_class.png)", "", "![cost vs fix rate](cost_vs_fix_rate.png)", ""]

    lines += [
        "## Limitations",
        "",
        "- Injected bugs in five small fixture repos written for this project. Real CI failures are messier; see the real-failure slice when it exists.",
        "- The classifier and reducer were developed against the Phase 0 fixture logs, which come from the same three original repos.",
        "- Bench logs are plain tool output, not full GitHub Actions job logs, so the reduction ablation understates the noise in real runner logs.",
        "- Few runs per case and one prompt version. Temperature is 0 where the provider allows it, but providers are still not fully deterministic.",
        "- \"Fixed\" means the failing check passes; regressions in other checks are reported separately and not subtracted.",
        "",
    ]
    (BENCH / "REPORT.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
