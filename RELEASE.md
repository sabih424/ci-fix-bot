# Releasing CI Fix Bot

Release-ready code, not published, and the benchmark hasn't run. Each step below is public or costs money; run them yourself.

## 1. End-to-end check on the playground (Phases 1–3 done-when)

```bash
gh secret set ANTHROPIC_API_KEY -R sabih424/ci-fix-bot-playground   # paste the key when prompted
```

Then in `~/projects/ci-fix-bot-playground`, add the `ci-fix-bot` job from `examples/in-workflow.yml` with
`uses: sabih424/ci-fix-bot@main`, `provider: anthropic`, `model: claude-haiku-5-5`, `api-key: ${{ secrets.ANTHROPIC_API_KEY }}`,
push it to `main`, and open PRs from two of the existing `break/*` branches (e.g. `break/lint-unused-import-textstats`, `break/test-off-by-one-textstats`).
Expected: a sticky comment with the diagnosis, a ✅ verified suggestion, and green CI after "Commit suggestion".

## 2. Benchmark (Phase 4)

```bash
export ANTHROPIC_API_KEY=...
.venv/bin/python bench/run_bench.py --model claude-haiku-5-5 --runs 3 --log-mode both          # prints a cost bound
.venv/bin/python bench/run_bench.py --model claude-haiku-5-5 --runs 3 --log-mode both --yes
.venv/bin/python bench/report.py
```

Local model (optional): install Ollama, `ollama pull qwen2.5-coder:7b`, then `--model qwen2.5-coder-7b`.
Copy the numbers into METRICS.md and the README table.

## 3. Marketplace release (Phase 5)

```bash
npm run all                          # dist/ must be up to date
git tag -a v1.0.0 -m "v1.0.0" && git push origin v1.0.0
git tag -f v1 v1.0.0 && git push -f origin v1
gh release create v1.0.0 --title "v1.0.0" --generate-notes   # then tick "Publish to Marketplace" in the web UI
```

The action name "CI Fix Bot" must be unique on the Marketplace; check before publishing.

## Housekeeping

- The remote branch `phase-0` (from the first session) duplicates the `phase-0` tag. Delete it if you don't need it: `git push origin --delete phase-0`.
