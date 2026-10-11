/**
 * Verification: apply the patch in the checked-out workspace, re-run the
 * class-specific check, restore the original files, assert they are back.
 *
 * A fix counts as verified only when the check fails before the patch and
 * passes after it, so a missing tool or a check that already passes can't
 * produce a false "verified".
 */
import { execFile } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Classification } from '../core/classify.js';
import { applyFixes } from '../core/patch.js';
import type { Fix } from '../core/schema.js';
import type { FailureClass } from '../core/types.js';
import { planCheck, scrubbedEnv, type CheckCommand } from './commands.js';

export interface RunResult {
  exitCode: number | null;
  timedOut: boolean;
  missingTool: boolean;
  output: string;
  durationMs: number;
}

export type Runner = (argv: string[], cwd: string, timeoutMs: number) => Promise<RunResult>;

export const execRunner: Runner = (argv, cwd, timeoutMs) =>
  new Promise((resolveRun) => {
    const started = Date.now();
    const [cmd, ...args] = argv;
    execFile(
      cmd ?? 'false',
      args,
      {
        cwd,
        timeout: timeoutMs,
        env: scrubbedEnv(process.env),
        maxBuffer: 4 * 1024 * 1024,
        killSignal: 'SIGKILL',
      },
      (err, stdout, stderr) => {
        const e = err as
          (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
        resolveRun({
          exitCode: e ? (typeof e.code === 'number' ? e.code : null) : 0,
          timedOut: Boolean(e?.killed),
          missingTool: e?.code === 'ENOENT',
          output: `${stdout}${stderr}`.slice(-4000),
          durationMs: Date.now() - started,
        });
      },
    );
  });

export type VerifyStatus = 'verified' | 'unverified' | 'failed_verification';

export interface VerifyOutcome {
  fix: Fix;
  status: VerifyStatus;
  note: string;
  durationMs: number;
}

export interface VerifyOptions {
  workspace: string;
  failureClass: FailureClass;
  classification: Classification;
  fixes: readonly Fix[];
  timeoutMs?: number;
  /** Total time for all runs; past it, remaining fixes stay unverified. */
  budgetMs?: number;
  runner?: Runner;
  /** Returns paths that differ from HEAD (for the clean-tree check); null when git is unavailable. */
  dirtyPaths?: (workspace: string, paths: string[]) => Promise<string[] | null>;
}

async function safePath(workspace: string, file: string): Promise<string> {
  const root = await realpath(workspace);
  const full = resolve(root, file);
  const rel = relative(root, full);
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new Error(`path escapes the workspace: ${file}`);
  // Refuse symlinks pointing outside the checkout.
  const real = await realpath(full);
  const relReal = relative(root, real);
  if (relReal.startsWith('..') || isAbsolute(relReal))
    throw new Error(`path resolves outside the workspace: ${file}`);
  return full;
}

export const gitDirtyPaths = async (
  workspace: string,
  paths: string[],
): Promise<string[] | null> => {
  const r = await execRunner(['git', 'status', '--porcelain', '--', ...paths], workspace, 30_000);
  if (r.exitCode !== 0) return null;
  return r.output
    .split('\n')
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
};

export async function verifyFixes(opts: VerifyOptions): Promise<VerifyOutcome[]> {
  const runner = opts.runner ?? execRunner;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const deadline = Date.now() + (opts.budgetMs ?? 300_000);
  const files = [...new Set(opts.fixes.map((f) => f.file))];
  const all = (status: VerifyStatus, note: string): VerifyOutcome[] =>
    opts.fixes.map((fix) => ({ fix, status, note, durationMs: 0 }));

  const plan = planCheck(opts.failureClass, opts.classification, files);
  if (plan.kind === 'skip') return all('unverified', plan.reason);
  const command: CheckCommand = plan.command;

  const originals = new Map<string, { full: string; content: string }>();
  for (const f of files) {
    const full = await safePath(opts.workspace, f);
    originals.set(f, { full, content: await readFile(full, 'utf8') });
  }
  const before = opts.dirtyPaths ? await opts.dirtyPaths(opts.workspace, files) : null;

  const restore = async (): Promise<void> => {
    for (const { full, content } of originals.values()) await writeFile(full, content, 'utf8');
  };
  const applySet = async (set: readonly Fix[]): Promise<void> => {
    await restore();
    for (const [file, { full, content }] of originals) {
      const mine = set.filter((x) => x.file === file);
      if (mine.length) await writeFile(full, applyFixes(content, mine), 'utf8');
    }
  };

  try {
    // Baseline: the check must fail on the unpatched code.
    const base = await runner(command.argv, opts.workspace, timeoutMs);
    if (base.missingTool) return all('unverified', `${command.label} is not installed in this job`);
    if (base.timedOut) return all('unverified', `${command.label} timed out on the original code`);
    if (base.exitCode === 0)
      return all(
        'unverified',
        `${command.label} already passes on the original code here, so the fix can't be checked`,
      );

    await applySet(opts.fixes);
    const together = await runner(command.argv, opts.workspace, timeoutMs);
    if (together.exitCode === 0) {
      return opts.fixes.map((fix) => ({
        fix,
        status: 'verified',
        note: `${command.label} passes with the fix`,
        durationMs: together.durationMs,
      }));
    }
    if (opts.fixes.length === 1) {
      return all('failed_verification', `${command.label} still fails with the fix`);
    }
    // The set fails together: try each fix alone.
    const out: VerifyOutcome[] = [];
    for (const fix of opts.fixes) {
      if (Date.now() > deadline) {
        out.push({
          fix,
          status: 'unverified',
          note: 'verification time budget used up',
          durationMs: 0,
        });
        continue;
      }
      await applySet([fix]);
      const r = await runner(command.argv, opts.workspace, timeoutMs);
      out.push(
        r.exitCode === 0
          ? {
              fix,
              status: 'verified',
              note: `${command.label} passes with this fix alone`,
              durationMs: r.durationMs,
            }
          : {
              fix,
              status: 'failed_verification',
              note: `${command.label} still fails with this fix`,
              durationMs: r.durationMs,
            },
      );
    }
    return out;
  } finally {
    await restore();
    if (opts.dirtyPaths) {
      const after = await opts.dirtyPaths(opts.workspace, files);
      if (before !== null && after !== null && after.join('\n') !== before.join('\n')) {
        // eslint-disable-next-line no-unsafe-finally
        throw new Error(`workspace not restored after verification: ${after.join(', ')}`);
      }
    }
  }
}
