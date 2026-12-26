import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classify } from '../src/core/classify.js';
import type { Fix } from '../src/core/schema.js';
import { planCheck, scrubbedEnv } from '../src/verify/commands.js';
import { verifyFixes, type Runner } from '../src/verify/verify.js';

describe('planCheck', () => {
  const c = (log: string) => classify(log);

  it('picks the class-specific command', () => {
    expect(planCheck('lint', c('a.py:1:1: F401 x\n'), ['a.py'])).toEqual({
      kind: 'run',
      command: { argv: ['ruff', 'check', 'a.py'], label: 'ruff check' },
    });
    expect(planCheck('format', c('would reformat a.py\n'), ['a.py'])).toMatchObject({
      command: { argv: ['black', '--check', 'a.py'] },
    });
    expect(
      planCheck('type', c('$ mypy\na.py:1: error: bad  [arg-type]\n'), ['a.py']),
    ).toMatchObject({ command: { argv: ['mypy', 'a.py'] } });
    expect(
      planCheck('test_assert', c('FAILED tests/t.py::test_x - assert 1\nE   assert 1\n'), ['a.py']),
    ).toMatchObject({
      command: {
        argv: [
          'python',
          '-m',
          'pytest',
          'tests/t.py::test_x',
          '-x',
          '-q',
          '-p',
          'no:cacheprovider',
        ],
      },
    });
  });

  it('uses flake8 and ruff format when the log shows them', () => {
    expect(planCheck('lint', c('$ flake8 .\na.py:1:1: F401 x\n'), ['a.py'])).toMatchObject({
      command: { label: 'flake8' },
    });
    expect(
      planCheck('format', c('$ ruff format --check .\nwould reformat a.py\n'), ['a.py']),
    ).toMatchObject({ command: { label: 'ruff format --check' } });
  });

  it('never installs packages for dependency fixes', () => {
    expect(
      planCheck('import_dep', c('ERROR: ResolutionImpossible\n'), ['requirements.txt']).kind,
    ).toBe('skip');
  });

  it('drops unsafe arguments from the log', () => {
    const plan = planCheck('lint', c('a.py:1:1: F401 x\n'), ['-rf', 'a.py', '$(id).py']);
    expect(plan).toMatchObject({ command: { argv: ['ruff', 'check', 'a.py'] } });
  });

  it('never runs a test from outside the checkout', () => {
    const cls = { ...c('1 failed\n'), testNodeIds: ['../t.py::test_a', '/tmp/t.py::test_a'] };
    expect(planCheck('test_assert', cls, []).kind).toBe('skip');
  });

  it('scrubs secrets from the environment', () => {
    const env = scrubbedEnv({
      PATH: '/bin',
      OPENAI_API_KEY: 'x',
      GITHUB_TOKEN: 'y',
      'INPUT_API-KEY': 'z',
      ACTIONS_RUNTIME_TOKEN: 'w',
      GITHUB_ENV: '/r/env',
      GITHUB_PATH: '/r/path',
      GITHUB_OUTPUT: '/r/out',
      HOME: '/h',
    });
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', PYTHONDONTWRITEBYTECODE: '1' });
  });
});

describe('verifyFixes with a scripted runner', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cfb-'));
    writeFileSync(join(dir, 'a.py'), 'import os\nx = 1\n');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const lint = classify('a.py:1:8: F401 `os` imported but unused\n');
  const fix: Fix = { file: 'a.py', start_line: 1, end_line: 1, replacement: '', rationale: 'r' };
  const runner =
    (codes: (number | 'enoent')[], seen: string[] = []): Runner =>
    (argv, cwd) => {
      seen.push(readFileSync(join(cwd, 'a.py'), 'utf8'));
      const c = codes.shift() ?? 1;
      return Promise.resolve({
        exitCode: c === 'enoent' ? null : c,
        timedOut: false,
        missingTool: c === 'enoent',
        output: argv.join(' '),
        durationMs: 1,
      });
    };

  it('verified = fails before, passes after; files restored', async () => {
    const seen: string[] = [];
    const out = await verifyFixes({
      workspace: dir,
      failureClass: 'lint',
      classification: lint,
      fixes: [fix],
      runner: runner([1, 0], seen),
    });
    expect(out[0]?.status).toBe('verified');
    expect(seen).toEqual(['import os\nx = 1\n', 'x = 1\n']);
    expect(readFileSync(join(dir, 'a.py'), 'utf8')).toBe('import os\nx = 1\n');
  });

  it('failed_verification when the check still fails', async () => {
    const out = await verifyFixes({
      workspace: dir,
      failureClass: 'lint',
      classification: lint,
      fixes: [fix],
      runner: runner([1, 1]),
    });
    expect(out[0]?.status).toBe('failed_verification');
  });

  it('unverified when the check already passes before the fix', async () => {
    const out = await verifyFixes({
      workspace: dir,
      failureClass: 'lint',
      classification: lint,
      fixes: [fix],
      runner: runner([0]),
    });
    expect(out[0]?.status).toBe('unverified');
    expect(out[0]?.note).toMatch(/already passes/);
  });

  it('unverified when the tool is missing', async () => {
    const out = await verifyFixes({
      workspace: dir,
      failureClass: 'lint',
      classification: lint,
      fixes: [fix],
      runner: runner(['enoent']),
    });
    expect(out[0]?.status).toBe('unverified');
    expect(out[0]?.note).toMatch(/not installed/);
  });

  it('tries fixes one by one when the set fails together', async () => {
    writeFileSync(join(dir, 'a.py'), 'import os\nimport sys\nx = 1\n');
    const two: Fix[] = [fix, { ...fix, start_line: 2, end_line: 2 }];
    const out = await verifyFixes({
      workspace: dir,
      failureClass: 'lint',
      classification: lint,
      fixes: two,
      runner: runner([1, 1, 0, 1]),
    });
    expect(out.map((o) => o.status)).toEqual(['verified', 'failed_verification']);
  });

  it('refuses paths outside the workspace', async () => {
    await expect(
      verifyFixes({
        workspace: dir,
        failureClass: 'lint',
        classification: lint,
        fixes: [{ ...fix, file: '../x.py' }],
        runner: runner([1, 0]),
      }),
    ).rejects.toThrow(/escapes/);
  });
});

// Real tools from the repo's .venv (created in Phase 0). Skipped when it is absent.
const VENV_BIN = resolve('.venv/bin');
describe.skipIf(!existsSync(join(VENV_BIN, 'ruff')))(
  'verifyFixes with real ruff and pytest',
  () => {
    let dir: string;
    let oldPath: string | undefined;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'cfb-real-'));
      cpSync('fixtures/repos/textstats', dir, {
        recursive: true,
        filter: (s) => !/\.(?:mypy|ruff|pytest)_cache|__pycache__/.test(s),
      });
      oldPath = process.env.PATH;
      process.env.PATH = `${VENV_BIN}:${oldPath ?? ''}`;
    });
    afterEach(() => {
      process.env.PATH = oldPath;
      rmSync(dir, { recursive: true, force: true });
    });

    it('verifies a real lint fix and restores the file', async () => {
      const file = join(dir, 'src/textstats/stats.py');
      const original = readFileSync(file, 'utf8');
      writeFileSync(file, original.replace('import re\n', 'import os\nimport re\n'));
      const broken = readFileSync(file, 'utf8');
      const c = classify('src/textstats/stats.py:5:8: F401 [*] `os` imported but unused\n');
      const good: Fix = {
        file: 'src/textstats/stats.py',
        start_line: 5,
        end_line: 5,
        replacement: '',
        rationale: 'remove',
      };
      const bad: Fix = { ...good, start_line: 6, end_line: 6, replacement: 'import re  ' };
      expect(
        (
          await verifyFixes({
            workspace: dir,
            failureClass: 'lint',
            classification: c,
            fixes: [good],
          })
        )[0]?.status,
      ).toBe('verified');
      expect(
        (
          await verifyFixes({
            workspace: dir,
            failureClass: 'lint',
            classification: c,
            fixes: [bad],
          })
        )[0]?.status,
      ).toBe('failed_verification');
      expect(readFileSync(file, 'utf8')).toBe(broken);
    }, 60_000);

    it('verifies a real test fix with the failing node id', async () => {
      const file = join(dir, 'src/textstats/stats.py');
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(
          '(0 if text.endswith("\\n") else 1)',
          '(0 if text.endswith("\\n") else 0)',
        ),
      );
      const c = classify(
        'FAILED tests/test_stats.py::test_count_lines_handles_trailing_newline - assert 0 == 1\nE   assert 0 == 1\n',
      );
      const fix: Fix = {
        file: 'src/textstats/stats.py',
        start_line: 30,
        end_line: 30,
        replacement: '    return text.count("\\n") + (0 if text.endswith("\\n") else 1)',
        rationale: 'r',
      };
      const out = await verifyFixes({
        workspace: dir,
        failureClass: 'test_assert',
        classification: c,
        fixes: [fix],
      });
      expect(out[0]?.status).toBe('verified');
    }, 60_000);
  },
);
