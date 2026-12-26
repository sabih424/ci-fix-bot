# CI Fix Bot

**When Python CI fails on a pull request, CI Fix Bot reads the log, finds the cause, and posts a one-click suggested fix that it has already re-run.**

A free GitHub Action. Bring your own key (OpenAI, Anthropic, any OpenAI-compatible endpoint) or run a local model. It never pushes code: you click **Commit suggestion**.

<!-- GIF: broken PR → red CI → bot comment → Commit suggestion → green CI (TBD) -->

|                                         |                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------- |
| Fix rate, 120 injected bugs × 3 runs    | **92.8%** with claude-haiku-5-5 ([bench/REPORT.md](bench/REPORT.md))      |
| Precision of fixes labelled ✅ verified | **100%** (334/334 passed an independent re-check)                         |
| Log reduction before the LLM            | **−96%** on real GitHub Actions job logs (23.3k → 0.9k chars avg, n=21)   |
| Cost per failure                        | **$0.0008** (claude-haiku-5-5), p50 latency 4.2 s · $0 with a local model |

Weakest spot: logic bugs that only show up as a failing test assertion (75%). Full numbers in [METRICS.md](METRICS.md).

## What it does

1. Finds the failed job and step in the run.
2. Cuts the log down to what matters: the failing step, windows around error lines, the tail. Deterministic, no LLM.
3. Redacts secrets.
4. Classifies the failure: `lint`, `format`, `type`, `import_dep`, `test_assert` or `other`.
5. Picks the code to show: lines the log points at, the PR's changed hunks, the failing test, signatures of imported modules.
6. Asks the model for a diagnosis, then a minimal fix, both as schema-checked JSON.
7. Validates the fix (only lines the model saw, ≤ 30 lines, no workflow edits, no `subprocess`/network/`eval`, no secrets).
8. **Verifies** it: applies the patch, re-runs the failing check (ruff, black, mypy or the failing pytest node), restores the files.
9. Posts one sticky PR comment and a review with GitHub suggested changes, each marked ✅ verified or ⚠️ unverified. Fixes outside the PR diff are shown as a diff in the comment.

## Quick start (Mode A, recommended)

Add a job to your existing CI workflow. It runs only when an earlier job failed on a PR:

```yaml
ci-fix-bot:
  needs: [test]
  if: failure() && github.event_name == 'pull_request'
  runs-on: ubuntu-latest
  permissions: { contents: read, pull-requests: write, actions: read }
  steps:
    - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      with: { ref: '${{ github.event.pull_request.head.sha }}' }
    - uses: actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97 # v7.0.0
      with: { python-version: '3.12' }
    - run: pip install -r requirements-dev.txt # your tools, used to verify fixes
    - uses: sabih424/ci-fix-bot@main
      with:
        model: gpt-4o-mini
        api-key: ${{ secrets.OPENAI_API_KEY }}
```

Check out the PR **head** commit (`ref:` above), not the default merge commit, so line numbers match the suggestions. Without it the bot still diagnoses and suggests, but marks fixes unverified.

There is no tagged release yet, so the examples use `@main`. To stop it changing under you, pin a commit SHA instead.

Full examples: [`examples/in-workflow.yml`](examples/in-workflow.yml), [`examples/workflow-run.yml`](examples/workflow-run.yml), [`examples/self-hosted-ollama.yml`](examples/self-hosted-ollama.yml).

## Which mode?

|                         | Mode A: job in your CI workflow    | Mode B: separate `workflow_run` workflow               |
| ----------------------- | ---------------------------------- | ------------------------------------------------------ |
| Changes to your CI file | one extra job                      | none                                                   |
| Verifies fixes          | yes, same-repo PRs                 | no, never runs PR code                                 |
| Fork PRs                | skipped (GitHub withholds secrets) | diagnose + suggest with `allow-fork-prs: true`         |
| Privileges              | unprivileged PR context            | secrets + write token, so PR code is only read as data |

## Local models

Point `base-url` at any OpenAI-compatible server. With Ollama on a self-hosted runner:

```yaml
- uses: sabih424/ci-fix-bot@main
  with:
    provider: openai-compatible
    base-url: http://localhost:11434/v1
    model: qwen2.5-coder:7b
```

No key is needed for local endpoints, and cost is reported as $0. Don't run fork PRs on self-hosted runners.

## Inputs

| Input               | Default                     | Notes                                                           |
| ------------------- | --------------------------- | --------------------------------------------------------------- |
| `model`             | required                    | e.g. `gpt-4o-mini`, `claude-haiku-5-5`, `qwen2.5-coder:7b`      |
| `provider`          | `openai-compatible`         | or `anthropic`                                                  |
| `api-key`           | `''`                        | from your repo secrets; optional for local endpoints            |
| `base-url`          | `https://api.openai.com/v1` | Ollama, vLLM, llama.cpp server, LM Studio…                      |
| `mode`              | `suggest`                   | `diagnose` posts only the comment                               |
| `verify`            | `true`                      | only ever runs for same-repo PRs with a head checkout           |
| `max-log-chars`     | `24000`                     | budget for the reduced log                                      |
| `max-context-chars` | `24000`                     | budget for code context                                         |
| `max-fixes`         | `3`                         |                                                                 |
| `allow-fork-prs`    | `false`                     | diagnose/suggest on forks (Mode B); never verifies              |
| `github-token`      | `${{ github.token }}`       | needs `contents: read`, `pull-requests: write`, `actions: read` |

Outputs: `failure-class`, `verified-count`, `comment-url`.

Cost is computed from a built-in price table for Anthropic models (checked 2026-10-06). For other models set `CI_FIX_BOT_PRICES='{"model": [usd_per_1M_in, usd_per_1M_out]}'` in the job env; unknown models show "cost unknown" rather than a guess.

## Security

The model gets no tools, logs and code are framed as untrusted data, secrets are redacted before anything is sent, fixes are validated before they are verified or posted, rendered markdown can't ping or link, and fork code is never executed. A test suite feeds prompt-injection logs to a model that obeys them and checks nothing dangerous gets through. Details and residual risks: [SECURITY.md](SECURITY.md).

## How it compares

|                       | CI Fix Bot                  | GitHub Copilot "Fix with Copilot" | CodeRabbit CI analysis | Diagnosis-only Marketplace actions |
| --------------------- | --------------------------- | --------------------------------- | ---------------------- | ---------------------------------- |
| Price                 | free, BYO key or local      | paid seat                         | paid SaaS              | mostly free                        |
| Output                | suggested changes you click | commits / PR                      | comments               | comments                           |
| Re-runs the fix first | yes (Mode A)                | —                                 | —                      | no                                 |
| Local model           | yes                         | no                                | no                     | varies                             |
| Published benchmark   | [yes](bench/REPORT.md)      | no                                | no                     | rarely                             |

## Limitations

- Python only (ruff, flake8, black, mypy, pytest, pip).
- Verification needs the job to have your tools installed and the PR head checked out.
- Dependency fixes (`requirements*.txt`, `pyproject.toml`) are never verified: that would need a network install.
- One failing job is analysed (a second only if the first gives nothing usable).
- GitHub only allows suggestions on lines inside the PR diff; other fixes appear as a diff in the comment.

## Development

```bash
npm ci
npm run all          # prettier, eslint, tsc, vitest, ncc build
```

`src/core/` is pure (no network, filesystem or GitHub; enforced by eslint) so the benchmark can run it offline through `node dist/cli/index.js`. The benchmark lives in [`bench/`](bench/): `inject_bugs.py` builds the cases, `run_bench.py` runs a model over them, `report.py` writes `REPORT.md`.

MIT licensed.
