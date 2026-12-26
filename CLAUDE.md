# Project rules
- SPEC.md is the source of truth. Follow its phases in order.
- One phase at a time: plan, build, then run all tests.
- Never invent results. Unmeasured numbers are TBD in METRICS.md.
- Explain key decisions in 2-4 sentences.
- End of phase: show test output, list commands a maintainer must run, update METRICS.md.
- Never push, publish, create releases, or change GitHub settings without approval.

## Repo
- Test repo for end-to-end runs: ci-fix-bot-playground (branches `break/*` hold injected bugs).

## Status
- Phase 0 done (tag phase-0).
- Phases 1–4 done with claude-haiku-5-5, including the playground PRs, the benchmark and the raw-tail ablation (METRICS.md). Still open: a local model end to end through the CLI and in the benchmark.
- Phase 5 (Marketplace release, GIF, ADOPTERS.md) not started. See RELEASE.md.

## Commands
- `npm run all` (format, lint, typecheck, tests, build), `npm run stats` (fixture reduction/classifier stats)
- Bench (Docker running): `.venv/bin/python bench/inject_bugs.py`, `bench/run_bench.py --model <name>`, `bench/report.py`
