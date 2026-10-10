# METRICS

Raw facts only. Every number comes from a real run; anything not yet measured is `TBD`.

## Benchmark (date: TBD, commit: TBD, models: TBD)

- Cases: TBD total (per class: TBD)
- Fix rate: overall TBD | lint TBD | format TBD | type TBD | import TBD | test TBD
- Verified precision: TBD
- Log reduction: raw avg TBD chars → reduced avg TBD chars (TBD)
- Ablation: fix rate reduced-log TBD vs raw-tail TBD
- Latency p50/p95: TBD / TBD
- Cost per case: TBD (model A), TBD (local model B)

## Adoption (date: TBD)

- Public repos using it (code search): TBD
- Stars: TBD

## Fixture corpus (Phase 0, 2026-10-10)

Captured by running the real tools on injected bugs (`fixtures/capture.py`) and from real GitHub Actions runs on the playground repo (`fixtures/fetch_gha_logs.py`). Tools: Python 3.12.15, ruff 0.16.10, black 26.5.1, mypy 2.4.0, pytest 9.1.1, pip 26.2.1.

- Local logs: 42 (lint 7, format 7, type 7, import_dep 7, test_assert 11, other 3; includes 2 mixed lint/type + test logs, labelled test_assert)
- Local determinism: 40/40 non-network logs identical on recapture (durations, object addresses and diff timestamps masked); 2 pip logs depend on PyPI and are excluded
- GitHub Actions logs: 21 failed-job logs from 12 playground branches (lint 2, format 2, type 4, import_dep 6, test_assert 3, other 4); failed jobs matched the local prediction on 12/12 branches
- Total fixture logs: 63
- Raw log size: local avg 776 chars (min 23, max 2,745); GitHub Actions avg 23,325 chars (min 18,269, max 29,313)
