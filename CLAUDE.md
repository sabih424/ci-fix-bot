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
- Phases 1–4 code complete and tested offline. Remaining done-when checks need a model run:
  - Phase 1/2: a broken PR on the playground repo gets a diagnosis comment and a clickable suggestion.
  - Phase 3: a local model end to end through the CLI.
  - Phase 4: `bench/run_bench.py` with an API model and a local model, plus the raw-tail ablation.
- Phase 5 (Marketplace release, GIF, ADOPTERS.md) not started. See RELEASE.md.

## Commands
- `npm run all` (format, lint, typecheck, tests, build), `npm run stats` (fixture reduction/classifier stats)
- Bench (Docker running): `.venv/bin/python bench/inject_bugs.py`, `bench/run_bench.py --model <name>`, `bench/report.py`
