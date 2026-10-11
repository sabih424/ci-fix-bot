/**
 * Offline entrypoint: runs the same core + llm pipeline as the action on a
 * saved log and a local repo, without GitHub. Used by the benchmark.
 *
 *   node dist/cli/index.js --log raw.txt --repo ./path --changed-files a.py,b.py \
 *     --provider openai-compatible --model qwen2.5-coder:7b --base-url http://localhost:11434/v1 --out result.json
 *
 * The API key is read from an environment variable (--api-key-env), never from argv.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { rawTail } from './core/reduce.js';
import { workspaceReader } from './files.js';
import { DEFAULT_PRICES, parsePriceOverrides } from './llm/costs.js';
import { createClient, Meter, OPENAI_DEFAULT_BASE } from './llm/index.js';
import { runPipeline } from './pipeline.js';
import { VERSION } from './version.js';
import { verifyFixes } from './verify/verify.js';

const USAGE = `ci-fix-bot ${VERSION} offline CLI
  --log FILE              raw failed log (required)
  --repo DIR              repo checkout the log came from (required)
  --model NAME            model name (required)
  --provider P            openai-compatible (default) | anthropic
  --base-url URL          endpoint (default ${OPENAI_DEFAULT_BASE})
  --api-key-env NAME      env var holding the key (default OPENAI_API_KEY / ANTHROPIC_API_KEY)
  --changed-files A,B     files changed in the PR (optional)
  --root DIR              absolute path the tools printed for the repo root (repeatable)
  --mode M                suggest (default) | diagnose
  --max-log-chars N       default 24000
  --max-context-chars N   default 24000
  --max-fixes N           default 3
  --raw-tail              ablation: send the raw log tail instead of the reduced log
  --verify                re-run the check in --repo with the fix applied (restores files after)
  --out FILE              write JSON result here (default stdout)`;

function int(v: string | undefined, def: number): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`expected a positive integer, got '${v}'`);
  return n;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      log: { type: 'string' },
      repo: { type: 'string' },
      model: { type: 'string' },
      provider: { type: 'string', default: 'openai-compatible' },
      'base-url': { type: 'string', default: OPENAI_DEFAULT_BASE },
      'api-key-env': { type: 'string' },
      'changed-files': { type: 'string', default: '' },
      root: { type: 'string', multiple: true, default: [] },
      mode: { type: 'string', default: 'suggest' },
      'max-log-chars': { type: 'string' },
      'max-context-chars': { type: 'string' },
      'max-fixes': { type: 'string' },
      'raw-tail': { type: 'boolean', default: false },
      verify: { type: 'boolean', default: false },
      out: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || !values.log || !values.repo || !values.model) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  const provider = values.provider === 'anthropic' ? 'anthropic' : 'openai-compatible';
  const mode = values.mode === 'diagnose' ? 'diagnose' : 'suggest';
  const keyEnv =
    values['api-key-env'] ?? (provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY');
  const apiKey = process.env[keyEnv] ?? '';
  const baseUrl = values['base-url'];
  const maxLogChars = int(values['max-log-chars'], 24000);

  const rawLog = readFileSync(values.log, 'utf8');
  const repo = values.repo;
  const readFile = workspaceReader(repo);
  const prices = { ...DEFAULT_PRICES, ...parsePriceOverrides(process.env.CI_FIX_BOT_PRICES) };
  const meter = new Meter(
    createClient({ provider, model: values.model, apiKey, baseUrl }),
    baseUrl,
    { prices },
  );
  const changed = values['changed-files']
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((path) => ({ path, hunks: [] }));

  const started = Date.now();
  const result = await runPipeline({
    rawLog,
    roots: values.root,
    readFile,
    changed,
    meter,
    mode,
    maxLogChars,
    maxContextChars: int(values['max-context-chars'], 24000),
    maxFixes: int(values['max-fixes'], 3),
    knownSecrets: apiKey ? [apiKey] : [],
    ...(values['raw-tail'] ? { logOverride: rawTail(rawLog, maxLogChars) } : {}),
    ...(values.verify
      ? {
          verify: (cls, c, fixes) =>
            verifyFixes({ workspace: repo, failureClass: cls, classification: c, fixes }),
        }
      : {}),
    log: (m) => {
      process.stderr.write(`${m}\n`);
    },
  });

  const out = {
    version: VERSION,
    model: values.model,
    provider,
    log_mode: values['raw-tail'] ? 'raw_tail' : 'reduced',
    classification: result.classification,
    class_override: result.classOverride,
    diagnosis: result.diagnosis,
    diagnosis_error: result.diagnosisError,
    fixes: result.acceptedFixes,
    fix_status: result.fixes.map((f) => ({
      file: f.file,
      start_line: f.startLine,
      end_line: f.endLine,
      status: f.status,
      note: f.verifyNote ?? null,
    })),
    rejected: result.rejected.map((r) => ({
      file: r.fix.file,
      start_line: r.fix.start_line,
      end_line: r.fix.end_line,
      reason: r.reason,
    })),
    cannot_fix_reason: result.cannotFixReason,
    reduce_stats: result.reduceStats,
    sent_log_chars: result.sentLog.length,
    context_chars: result.contextChars,
    redactions: result.redactions,
    usage: {
      input_tokens: meter.inputTokens,
      output_tokens: meter.outputTokens,
      calls: meter.calls,
      cost_usd: meter.costUsd,
    },
    latency_ms: { llm: meter.latencyMs, total: Date.now() - started, ...result.timings },
  };
  const json = JSON.stringify(out, null, 2);
  if (values.out) writeFileSync(values.out, json);
  else process.stdout.write(`${json}\n`);
}

main().catch((err: unknown) => {
  process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
