/**
 * Which command re-checks a failure of a given class. Commands are argv
 * arrays (never a shell string), and every argument taken from the log or
 * the model is validated first.
 */
import type { Classification } from '../core/classify.js';
import type { FailureClass } from '../core/types.js';

export interface CheckCommand {
  argv: string[];
  label: string;
}

export type CommandPlan = { kind: 'run'; command: CheckCommand } | { kind: 'skip'; reason: string };

const SAFE_PATH = /^(?!-)[A-Za-z0-9_./-]+$/;
// Read from the log, so it must also stay inside the checkout.
const SAFE_NODE = /^(?![-/])(?!(?:.*\/)?\.\.\/)[A-Za-z0-9_./-]+\.py::[A-Za-z0-9_[\]\-.:]+$/;

export function planCheck(
  cls: FailureClass,
  c: Classification,
  files: readonly string[],
): CommandPlan {
  const py = files.filter((f) => f.endsWith('.py') && SAFE_PATH.test(f));
  switch (cls) {
    case 'lint':
      if (py.length === 0) return { kind: 'skip', reason: 'no Python files to lint' };
      return c.tools.includes('flake8')
        ? { kind: 'run', command: { argv: ['flake8', ...py], label: 'flake8' } }
        : { kind: 'run', command: { argv: ['ruff', 'check', ...py], label: 'ruff check' } };
    case 'format':
      if (py.length === 0) return { kind: 'skip', reason: 'no Python files to format-check' };
      return c.tools.includes('ruff-format')
        ? {
            kind: 'run',
            command: { argv: ['ruff', 'format', '--check', ...py], label: 'ruff format --check' },
          }
        : { kind: 'run', command: { argv: ['black', '--check', ...py], label: 'black --check' } };
    case 'type':
      if (c.tools.includes('mypy') && py.length > 0)
        return { kind: 'run', command: { argv: ['mypy', ...py], label: 'mypy' } };
      return (
        testCommand(c) ?? { kind: 'skip', reason: 'no type checker or failing test to re-run' }
      );
    case 'test_assert':
      return testCommand(c) ?? { kind: 'skip', reason: 'no failing pytest node id in the log' };
    case 'import_dep':
      if (files.some((f) => /requirements|pyproject\.toml|setup\.cfg|Pipfile/.test(f))) {
        return {
          kind: 'skip',
          reason: 'dependency changes would need a network install, which verification never does',
        };
      }
      if (c.tools.includes('mypy') && py.length > 0)
        return { kind: 'run', command: { argv: ['mypy', ...py], label: 'mypy' } };
      if (c.tools.includes('pytest')) {
        const nodes = c.testNodeIds.filter((n) => SAFE_NODE.test(n));
        return {
          kind: 'run',
          command: {
            argv: ['python', '-m', 'pytest', '--collect-only', '-q', ...nodes],
            label: 'pytest --collect-only',
          },
        };
      }
      return { kind: 'skip', reason: 'no import check available for this failure' };
    case 'other':
      if (c.signals.includes('syntax') && py.length > 0) {
        return {
          kind: 'run',
          command: { argv: ['python', '-m', 'py_compile', ...py], label: 'py_compile' },
        };
      }
      return { kind: 'skip', reason: 'no re-check defined for this failure class' };
  }
}

function testCommand(c: Classification): CommandPlan | null {
  const nodes = c.testNodeIds.filter((n) => SAFE_NODE.test(n)).slice(0, 10);
  if (nodes.length === 0) return null;
  return {
    kind: 'run',
    command: {
      argv: ['python', '-m', 'pytest', ...nodes, '-x', '-q', '-p', 'no:cacheprovider'],
      label: 'pytest',
    },
  };
}

/** Environment for check commands: no secrets, no GitHub tokens. */
export function scrubbedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/i.test(k)) continue;
    if (/^(?:INPUT_|ACTIONS_|GITHUB_TOKEN)/.test(k)) continue;
    // Files a step uses to change later steps; code under test has no business there.
    if (/^GITHUB_(?:ENV|PATH|OUTPUT|STATE|STEP_SUMMARY)$/.test(k)) continue;
    out[k] = v;
  }
  // Patched and original files are written seconds apart, often with the same
  // size; cached bytecode would then hide the change. Never write .pyc here.
  out.PYTHONDONTWRITEBYTECODE = '1';
  return out;
}
