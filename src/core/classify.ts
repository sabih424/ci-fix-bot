/**
 * Deterministic failure classifier. Reads tool output (raw or reduced) and
 * returns the failure class, how sure it is, and the repo locations the log
 * points at. The LLM may override the class later, but only with a reason.
 */
import { toRepoPath } from './paths.js';
import { plainLines } from './text.js';
import type { FailureClass, Location } from './types.js';

export type Tool =
  'ruff' | 'ruff-format' | 'flake8' | 'black' | 'mypy' | 'pytest' | 'pip' | 'python';

export interface Classification {
  failureClass: FailureClass;
  confidence: number;
  /** Other classes with signals in the same log (e.g. lint alongside a test failure). */
  secondary: FailureClass[];
  tools: Tool[];
  locations: Location[];
  /** pytest node ids of failing tests. */
  testNodeIds: string[];
  /** Missing modules / unsatisfiable requirements, for import_dep. */
  missing: string[];
  /** Rule names that fired, for debugging and the class-accuracy report. */
  signals: string[];
}

export interface ClassifyOptions {
  /** Extra absolute checkout roots to strip from printed paths. */
  roots?: readonly string[];
}

const PY = String.raw`[^\s:'"]+\.pyi?`;
const RE = {
  ruffArrow: /^\s*--> ([^\s:]+):(\d+):(\d+)\s*$/,
  ruffHeader: /^([A-Z]+[0-9]+|[a-z][a-z-]+)(?: \[\*\])? \S/,
  ruffConcise: new RegExp(String.raw`^(${PY}):(\d+):(\d+): ([A-Z]+\d+)\b`),
  ruffFormatHeader: /^unformatted: File would be reformatted/,
  mypy: new RegExp(String.raw`^(${PY}):(\d+)(?::(\d+))?: error: (.*?)(?:\s{2}\[([a-z-]+)\])?\s*$`),
  mypySummary: /^Found \d+ errors? in \d+ files? \(checked \d+ source files?\)/,
  blackWould: /^would reformat (\S+)/,
  blackCannot: /^error: cannot format (\S+?): Cannot parse[^:]*: (\d+):(\d+)/,
  blackSummary: /\bfiles? would be reformatted\b/,
  diffFrom: /^--- (\S+?)(?:\t.*)?$/,
  hunk: /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/,
  pytestFailed: /^FAILED (\S+::\S+?)(?: - .*)?$/,
  pytestError: /^ERROR (\S+)/,
  pytestSummary: /^=+ .*\b(?:failed|passed|errors?)\b.* in [\d.]+s/,
  pytestShortSummary: /\b\d+ (?:failed|passed|errors?)\b.* in [\d.]+s\s*$/,
  pytestNoTests: /\bno tests ran in\b|\bcollected 0 items\b/,
  pytestCrash: new RegExp(String.raw`^(${PY}):(\d+): (\w+)$`),
  pytestFrame: new RegExp(String.raw`^(${PY}):(\d+): in \S`),
  pyFrame: /^\s*File "([^"]+)", line (\d+)/,
  eLine: /^E\s+(.*)$/,
  assertion: /\bAssertionError\b|^E\s+assert\b/,
  runtimeTypeError: /^E\s+(?:TypeError|AttributeError)\b/,
  syntax:
    /\bSyntaxError\b|\bIndentationError\b|^invalid-syntax:|Cannot parse for target version|\[syntax\]\s*$/,
  moduleNotFound: /ModuleNotFoundError: No module named '([^']+)'/,
  importName: /ImportError: cannot import name '([^']+)' from '([^']+)'/,
  importError: /\bImportError\b/,
  noDistribution: /No matching distribution found for (\S+)/,
  resolution:
    /\bResolutionImpossible\b|Cannot install .* because these package versions have conflicting dependencies/,
  mypyImport:
    /\[import-not-found\]|\[import-untyped\]|Cannot find implementation or library stub for module named "([^"]+)"/,
  command: /^\$ (.+)$/,
};

const PRIORITY: FailureClass[] = ['test_assert', 'import_dep', 'type', 'lint', 'format'];

function addLoc(list: Location[], loc: Location | null): void {
  if (!loc) return;
  if (list.some((l) => l.file === loc.file && l.line === loc.line)) return;
  list.push(loc);
}

function loc(
  file: string,
  line: string,
  roots: readonly string[],
  col?: string,
  code?: string,
): Location | null {
  const p = toRepoPath(file, roots);
  if (p === null) return null;
  const out: Location = { file: p, line: Number(line) };
  if (col !== undefined) out.col = Number(col);
  if (code !== undefined) out.code = code;
  return out;
}

function toolsFromCommands(lines: readonly string[]): Tool[] {
  const tools: Tool[] = [];
  for (const l of lines) {
    const m = RE.command.exec(l);
    if (!m) continue;
    const cmd = m[1] ?? '';
    if (/\bruff\s+format\b/.test(cmd)) tools.push('ruff-format');
    else if (/\bruff\b/.test(cmd)) tools.push('ruff');
    if (/\bflake8\b/.test(cmd)) tools.push('flake8');
    if (/\bblack\b/.test(cmd)) tools.push('black');
    if (/\bmypy\b/.test(cmd)) tools.push('mypy');
    if (/\bpytest\b/.test(cmd)) tools.push('pytest');
    if (/\bpip\b.*\binstall\b|\buv\s+(?:sync|pip)\b/.test(cmd)) tools.push('pip');
  }
  return tools;
}

export function classify(log: string, options: ClassifyOptions = {}): Classification {
  const roots = options.roots ?? [];
  const lines = plainLines(log);
  const signals = new Set<string>();
  const tools = new Set<Tool>(toolsFromCommands(lines));
  const locs: Record<FailureClass, Location[]> = {
    lint: [],
    format: [],
    type: [],
    import_dep: [],
    test_assert: [],
    other: [],
  };
  const testNodeIds: string[] = [];
  const missing: string[] = [];
  let syntax = false;
  let assertion = false;
  let runtimeType = false;
  let pytestFailures = 0;
  let traceback = false;
  let diffFile: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    let m: RegExpExecArray | null;

    if (RE.syntax.test(line)) {
      syntax = true;
      signals.add('syntax');
    }

    if ((m = RE.ruffArrow.exec(line))) {
      // Look back for the rule header: `F401 [*] ...` (lint) or `unformatted: ...` (ruff format).
      const back = lines.slice(Math.max(0, i - 3), i).reverse();
      const fmt = back.find((l) => RE.ruffFormatHeader.test(l));
      const header = back.find((l) => RE.ruffHeader.test(l));
      if (fmt) {
        tools.add('ruff-format');
        signals.add('ruff_format');
        addLoc(locs.format, loc(m[1] ?? '', m[2] ?? '0', roots, m[3]));
      } else if (header && !header.startsWith('invalid-syntax')) {
        tools.add('ruff');
        signals.add('ruff_full');
        const code = /^(\S+)/.exec(header)?.[1];
        addLoc(locs.lint, loc(m[1] ?? '', m[2] ?? '0', roots, m[3], code));
      } else if (header) {
        tools.add('ruff');
        addLoc(locs.other, loc(m[1] ?? '', m[2] ?? '0', roots, m[3], 'invalid-syntax'));
      }
      continue;
    }
    if ((m = RE.ruffConcise.exec(line))) {
      signals.add('lint_concise');
      addLoc(locs.lint, loc(m[1] ?? '', m[2] ?? '0', roots, m[3], m[4]));
      continue;
    }
    if ((m = RE.mypy.exec(line))) {
      tools.add('mypy');
      const code = m[5];
      const l = loc(m[1] ?? '', m[2] ?? '0', roots, m[3], code);
      if (code === 'syntax') {
        addLoc(locs.other, l);
      } else if (
        code === 'import-not-found' ||
        code === 'import-untyped' ||
        RE.mypyImport.test(line)
      ) {
        signals.add('mypy_import');
        const mod = /module named "([^"]+)"/.exec(line)?.[1];
        if (mod) missing.push(mod);
        addLoc(locs.import_dep, l);
      } else {
        signals.add('mypy');
        addLoc(locs.type, l);
      }
      continue;
    }
    if ((m = RE.blackCannot.exec(line))) {
      tools.add('black');
      addLoc(locs.other, loc(m[1] ?? '', m[2] ?? '0', roots, m[3]));
      continue;
    }
    if ((m = RE.blackWould.exec(line))) {
      tools.add('black');
      signals.add('black');
      const p = toRepoPath(m[1] ?? '', roots);
      // No line number in plain `black --check`; line 1 marks the file.
      if (p && !locs.format.some((x) => x.file === p)) locs.format.push({ file: p, line: 1 });
      continue;
    }
    if ((m = RE.diffFrom.exec(line)) && /^\+\+\+ /.test(lines[i + 1] ?? '')) {
      diffFile = toRepoPath(m[1] ?? '', roots);
      continue;
    }
    if ((m = RE.hunk.exec(line)) && diffFile) {
      // First changed line = hunk start + leading context lines.
      let n = Number(m[1]);
      for (let k = i + 1; k < lines.length; k++) {
        const l = lines[k] ?? '';
        if (l.startsWith('-') || l.startsWith('+')) break;
        n++;
      }
      signals.add('format_diff');
      const existing = locs.format.findIndex((x) => x.file === diffFile && x.line === 1);
      if (existing >= 0) locs.format.splice(existing, 1);
      addLoc(locs.format, { file: diffFile, line: n });
      continue;
    }

    if ((m = RE.pytestFailed.exec(line))) {
      tools.add('pytest');
      pytestFailures++;
      testNodeIds.push(m[1] ?? '');
      continue;
    }
    if (RE.pytestShortSummary.test(line) || RE.pytestNoTests.test(line)) tools.add('pytest');
    if (RE.pytestNoTests.test(line)) signals.add('no_tests');
    if (RE.assertion.test(line)) assertion = true;
    if (RE.runtimeTypeError.test(line)) runtimeType = true;

    if ((m = RE.moduleNotFound.exec(line))) {
      signals.add('module_not_found');
      missing.push(m[1] ?? '');
    } else if ((m = RE.importName.exec(line))) {
      signals.add('import_name');
      missing.push(`${m[2] ?? ''}.${m[1] ?? ''}`);
    } else if (RE.importError.test(line) && !/ImportError while importing test module/.test(line)) {
      signals.add('import_error');
    }
    if ((m = RE.noDistribution.exec(line))) {
      tools.add('pip');
      signals.add('no_distribution');
      missing.push(m[1] ?? '');
    }
    if (RE.resolution.test(line)) {
      tools.add('pip');
      signals.add('resolution_impossible');
    }
    if (/Traceback \(most recent call last\)/.test(line)) traceback = true;

    if ((m = RE.pytestCrash.exec(line))) {
      const target = m[3] === 'AssertionError' ? locs.test_assert : locs.other;
      addLoc(target, loc(m[1] ?? '', m[2] ?? '0', roots));
      continue;
    }
    if ((m = RE.pytestFrame.exec(line)) ?? (m = RE.pyFrame.exec(line))) {
      addLoc(locs.other, loc(m[1] ?? '', m[2] ?? '0', roots));
    }
  }

  const has: Record<FailureClass, boolean> = {
    test_assert: pytestFailures > 0 && assertion,
    import_dep:
      signals.has('module_not_found') ||
      signals.has('import_name') ||
      signals.has('import_error') ||
      signals.has('no_distribution') ||
      signals.has('resolution_impossible') ||
      signals.has('mypy_import'),
    type: locs.type.length > 0 || (pytestFailures > 0 && runtimeType && !assertion),
    lint: locs.lint.length > 0,
    format: locs.format.length > 0 || signals.has('black') || signals.has('ruff_format'),
    other: false,
  };

  // Frames from tracebacks support whichever class wins.
  const frames = locs.other;
  const result = (failureClass: FailureClass, confidence: number, rule: string): Classification => {
    signals.add(rule);
    const secondary = PRIORITY.filter((c) => c !== failureClass && has[c]);
    const primary = failureClass === 'other' ? [] : locs[failureClass];
    const locations: Location[] = [];
    for (const l of [...primary, ...frames, ...secondary.flatMap((c) => locs[c])])
      addLoc(locations, l);
    return {
      failureClass,
      confidence,
      secondary,
      tools: [...tools],
      locations,
      testNodeIds: [...new Set(testNodeIds)],
      missing: [...new Set(missing.filter((s) => s.length > 0))],
      signals: [...signals],
    };
  };

  if (syntax) return result('other', 0.8, 'rule:syntax_error');
  if (has.test_assert)
    return result(
      'test_assert',
      PRIORITY.some((c) => c !== 'test_assert' && has[c]) ? 0.8 : 0.95,
      'rule:pytest_assertion',
    );
  if (has.import_dep) return result('import_dep', 0.9, 'rule:import');
  if (locs.type.length > 0) return result('type', has.lint || has.format ? 0.8 : 0.95, 'rule:mypy');
  if (has.type) return result('type', 0.6, 'rule:pytest_runtime_type_error');
  if (has.lint) return result('lint', has.format ? 0.8 : 0.95, 'rule:lint');
  if (has.format) return result('format', 0.95, 'rule:format');
  if (pytestFailures > 0) return result('test_assert', 0.6, 'rule:pytest_failed_other_exception');
  if (signals.has('no_tests')) return result('other', 0.7, 'rule:no_tests');
  if (traceback) return result('other', 0.5, 'rule:uncaught_exception');
  return result('other', 0.3, 'rule:fallback');
}
