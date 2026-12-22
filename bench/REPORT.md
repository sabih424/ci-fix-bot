# CI Fix Bot benchmark report

Generated 2026-10-12 from `bench/results/*.jsonl` by `bench/report.py`. Commits: 0db98f5-dirty, 155fce5.

Cases: 120 injected bugs (lint 24, format 24, type 24, import_dep 24, test_assert 24).

Harness check (oracle answers with the ground truth, not a result): fix rate 100.0% over 120 runs.

## Fix rate by class (reduced log)

Mean ± stdev across runs. A case is fixed when its failing check passes in Docker after applying the bot's fixes.

| Model | Runs | Overall | lint | format | type | import_dep | test_assert |
|---|---|---|---|---|---|---|---|
| claude-haiku-5-5 | 3 | 92.8% ± 0.5 | 100.0% ± 0.0 | 93.1% ± 2.4 | 100.0% ± 0.0 | 95.8% ± 0.0 | 75.0% ± 0.0 |

## Diagnosis and fix quality (reduced log)

| Model | Classifier accuracy | Final class accuracy | Verified precision | Localization (±5 lines) | Patch lines / truth | Regressions |
|---|---|---|---|---|---|---|
| claude-haiku-5-5 | 100.0% | 100.0% | 100.0% (n=334) | 100.0% | 1.0× | 0.0% |

## Ablation: reduced log vs raw log tail

| Model | Reduced | Raw tail | Avg chars sent (reduced → raw tail) |
|---|---|---|---|
| claude-haiku-5-5 | 92.8% | 94.2% | 792 → 796 |

## Cost and latency (reduced log)

| Model | Input tokens / case | Output tokens / case | Cost / case | Latency p50 | Latency p95 |
|---|---|---|---|---|---|
| claude-haiku-5-5 | 5654 | 471 | $0.0008 | 4.2 s | 6.8 s |

Log reduction on these cases: raw avg 796 chars → reduced avg 792 chars (-0.4%).

![fix rate by class](fix_rate_by_class.png)

![cost vs fix rate](cost_vs_fix_rate.png)

## Limitations

- Injected bugs in five small fixture repos written for this project. Real CI failures are messier; see the real-failure slice when it exists.
- The classifier and reducer were developed against the Phase 0 fixture logs, which come from the same three original repos.
- Bench logs are plain tool output, not full GitHub Actions job logs, so the reduction ablation understates the noise in real runner logs.
- Few runs per case and one prompt version. Temperature is 0 where the provider allows it, but providers are still not fully deterministic.
- "Fixed" means the failing check passes; regressions in other checks are reported separately and not subtracted.

