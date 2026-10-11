"""Generate the injected-bug benchmark cases (SPEC section 8.2).

Usage (repo root, Docker running):
    .venv/bin/python bench/inject_bugs.py [--per-class 24] [--seed 7]

Seeded mutation operators per failure class run over every fixture repo in
fixtures/repos/. Each candidate is applied to a clean copy and checked in the
bench container: the class's command must fail the expected way, and checks
of other classes must still pass where that keeps the class unambiguous.
From the valid candidates, --per-class are sampled with the seed, spread
round-robin across (repo, operator).

Writes bench/cases/<id>/{case.json, raw.txt, repo/} and bench/cases/index.json.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import shutil
import sys
from collections import defaultdict
from collections.abc import Callable, Iterator
from dataclasses import asdict, dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "fixtures"))

from capture import IGNORE, apply_edit, reverse_diff  # noqa: E402
from docker_env import CheckContainer  # noqa: E402
from mutations import Edit, FailureClass  # noqa: E402

REPOS = ROOT / "fixtures" / "repos"
CASES = ROOT / "bench" / "cases"
STAGE = CASES / ".stage"

COMMAND: dict[FailureClass, list[str]] = {
    "lint": ["ruff", "check", "."],
    "format": ["black", "--check", "."],
    "type": ["mypy"],
    "import_dep": ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider"],
    "test_assert": ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider"],
}
CLASSES: tuple[FailureClass, ...] = ("lint", "format", "type", "import_dep", "test_assert")


@dataclass(frozen=True)
class Candidate:
    id: str
    repo: str
    failure_class: FailureClass
    operator: str
    description: str
    edits: tuple[Edit, ...]


# ---------------------------------------------------------------- edit helpers


def line_edit(text: str, idx: int, new: str) -> Edit | None:
    """Replace line `idx` (0-based) with `new` (may contain several lines). Context is
    widened until the `find` string is unique in the file."""
    lines = text.split("\n")
    for before in range(0, 4):
        lo = idx - before
        if lo < 0:
            break
        find = "\n".join(lines[lo : idx + 1]) + "\n"
        if text.count(find) == 1:
            prefix = "\n".join(lines[lo:idx])
            replace = (prefix + "\n" if before else "") + new + "\n"
            return None if find == replace else Edit(file="", find=find, replace=replace)
    return None


def with_file(edit: Edit | None, file: str) -> Edit | None:
    return None if edit is None else Edit(file=file, find=edit.find, replace=edit.replace)


def code_lines(text: str) -> Iterator[tuple[int, str]]:
    """Lines outside docstrings and comments."""
    in_doc = False
    for i, line in enumerate(text.split("\n")):
        s = line.strip()
        quotes = s.count('"""')
        if in_doc:
            if quotes:
                in_doc = False
            continue
        if s.startswith('"""'):
            if quotes == 1:
                in_doc = True
            continue
        if not s or s.startswith("#"):
            continue
        yield i, line


Operator = Callable[[str, str, str], Iterator[tuple[str, str, Edit | None]]]
# (file, text, package) -> (operator name, description, edit)

# ---------------------------------------------------------------- lint

STD_MODULES = ["json", "math", "os", "sys", "itertools", "functools", "string", "shutil"]


def op_unused_import(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    lines = text.split("\n")
    first = next((i for i, l in enumerate(lines) if re.match(r"(import |from )(?!__future__)", l)), None)
    if first is None:
        return
    for mod in STD_MODULES:
        if re.search(rf"^import {mod}$|^from {mod}\b", text, re.M):
            continue
        yield "unused_import", f"unused `import {mod}`", line_edit(text, first, f"import {mod}\n{lines[first]}")


def op_undefined_name(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(r"^(\s+)return (\w+)$", line)
        if m and m.group(2) not in {"True", "False", "None", "self"}:
            yield "undefined_name", f"misspelled `{m.group(2)}`", line_edit(text, i, f"{m.group(1)}return {m.group(2)}_")


def op_bare_except(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(r"^(\s+)except \w+:$", line)
        if m:
            yield "bare_except", "bare except", line_edit(text, i, f"{m.group(1)}except:")


def op_unused_variable(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    lines = text.split("\n")
    for i, line in code_lines(text):
        if not re.match(r"^\s*def .*:$", line):
            continue
        j = i + 1
        if j < len(lines) and lines[j].strip().startswith('"""') and lines[j].strip().count('"""') == 2:
            j += 1
        if j >= len(lines):
            continue
        indent = re.match(r"^(\s*)", lines[j]).group(1)  # type: ignore[union-attr]
        if len(indent) <= len(re.match(r"^(\s*)", line).group(1)):  # type: ignore[union-attr]
            continue
        yield "unused_variable", "unused local variable", line_edit(text, j, f"{indent}unused_total = 0\n{lines[j]}")


def op_none_comparison(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if " is not None" in line:
            yield "none_comparison", "`!= None`", line_edit(text, i, line.replace(" is not None", " != None", 1))
        elif " is None" in line:
            yield "none_comparison", "`== None`", line_edit(text, i, line.replace(" is None", " == None", 1))


# ---------------------------------------------------------------- format


def op_single_quotes(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.search(r'(?<![\w"])"([^"\'\\{}]*)"', line)
        if m and not re.search(r'[fbr]"', line[max(0, m.start() - 1) : m.start() + 1]):
            new = line[: m.start()] + f"'{m.group(1)}'" + line[m.end() :]
            yield "single_quotes", "single-quoted string", line_edit(text, i, new)


def op_no_space_assign(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(r"^(\s+)([\w.]+) = (.+)$", line)
        if m:
            yield "no_space_assign", "missing spaces around `=`", line_edit(text, i, f"{m.group(1)}{m.group(2)}={m.group(3)}")


def op_trailing_whitespace(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if re.match(r"^\s+(return|if|for) ", line):
            yield "trailing_whitespace", "trailing whitespace", line_edit(text, i, line + "   ")


def op_extra_blank_lines(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    lines = text.split("\n")
    for i, line in code_lines(text):
        nxt = lines[i + 1] if i + 1 < len(lines) else ""
        ind = len(line) - len(line.lstrip())
        if ind >= 8 and nxt.strip() and len(nxt) - len(nxt.lstrip()) == ind and not line.rstrip().endswith((",", "(", "[")):
            yield "extra_blank_lines", "blank lines inside a block", line_edit(text, i, line + "\n\n")


def op_missing_blank_lines(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for m in re.finditer(r"\n\n\n((?:def|class) [^\n]*)\n", text):
        if text.count(m.group(0)) == 1:
            yield "missing_blank_lines", "one blank line before a top-level def", Edit(file="", find=m.group(0), replace=f"\n\n{m.group(1)}\n")


def op_comma_space(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if "(" in line and ", " in line and '"' not in line and "'" not in line:
            yield "comma_space", "missing space after comma", line_edit(text, i, line.replace(", ", ",", 1))


# ---------------------------------------------------------------- type

RETURN_SWAP = {"int": "str", "str": "int", "float": "str", "bool": "str"}


def op_return_swap(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(r"^(\s*def .*\) -> )(int|str|float|bool|list\[.+\]|dict\[.+\])(:)$", line)
        if m:
            new_t = RETURN_SWAP.get(m.group(2), "str")
            yield "return_swap", f"return type {m.group(2)} -> {new_t}", line_edit(text, i, f"{m.group(1)}{new_t}{m.group(3)}")


def op_param_swap(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if not re.match(r"^\s*def ", line):
            continue
        for m in re.finditer(r"\b(\w+): (str|int|float)\b", line):
            if m.group(1) == "self":
                continue
            new_t = {"str": "int", "int": "str", "float": "str"}[m.group(2)]
            new = line[: m.start(2)] + new_t + line[m.end(2) :]
            yield "param_swap", f"param {m.group(1)}: {m.group(2)} -> {new_t}", line_edit(text, i, new)


def op_drop_return_annotation(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(r"^(\s*def \w+\(.*\)) -> .+:$", line)
        if m and "self" not in line and "__" not in line:
            yield "drop_return_annotation", "missing return annotation", line_edit(text, i, f"{m.group(1)}:")


def op_optional_drop(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(r"^(\s*def .*\) -> )([\w\[\], ]+) \| None(:)$", line)
        if m:
            yield "optional_drop", "Optional return declared non-optional", line_edit(text, i, f"{m.group(1)}{m.group(2)}{m.group(3)}")


# ---------------------------------------------------------------- import_dep

STD_TYPO = {"collections": "collection", "dataclasses": "dataclass", "datetime": "datetim", "pathlib": "pathli", "argparse": "argparser"}


def op_local_module_typo(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(rf"^from ({pkg}\.)(\w+)( import .+)$", line)
        if m:
            yield "local_module_typo", f"misspelled module {pkg}.{m.group(2)}", line_edit(text, i, f"from {m.group(1)}{m.group(2)[:-1]}{m.group(3)}")


def op_local_name_typo(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(rf"^(from {pkg}[\w.]* import )(\w+)(.*)$", line)
        if m:
            yield "local_name_typo", f"importing missing name {m.group(2)}_v2", line_edit(text, i, f"{m.group(1)}{m.group(2)}_v2 as {m.group(2)}{m.group(3)}")


def op_stdlib_typo(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        m = re.match(r"^(from |import )([\w.]+)(.*)$", line)
        if m and m.group(2) in STD_TYPO:
            yield "stdlib_typo", f"misspelled stdlib module {m.group(2)}", line_edit(text, i, f"{m.group(1)}{STD_TYPO[m.group(2)]}{m.group(3)}")


# ---------------------------------------------------------------- test_assert

FLIP = {" < ": " <= ", " <= ": " < ", " > ": " >= ", " >= ": " > "}


def _plain(line: str) -> bool:
    return '"' not in line and "'" not in line and "->" not in line and not line.lstrip().startswith(("def ", "class "))


def op_compare_flip(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if not _plain(line):
            continue
        for op, new in FLIP.items():
            if op in line:
                yield "compare_flip", f"`{op.strip()}` -> `{new.strip()}`", line_edit(text, i, line.replace(op, new, 1))
                break


def op_arith_swap(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if not _plain(line):
            continue
        if " + " in line:
            yield "arith_swap", "`+` -> `-`", line_edit(text, i, line.replace(" + ", " - ", 1))
        elif " - " in line:
            yield "arith_swap", "`-` -> `+`", line_edit(text, i, line.replace(" - ", " + ", 1))


def op_off_by_one(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if not _plain(line) or not re.search(r"\breturn\b|=", line):
            continue
        m = re.search(r"(?<![\w.])(\d+)(?![\w.])", line)
        if m:
            n = int(m.group(1))
            yield "off_by_one", f"constant {n} -> {n + 1}", line_edit(text, i, line[: m.start()] + str(n + 1) + line[m.end() :])


def op_bool_swap(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if re.match(r"^\s+return (True|False)$", line):
            yield "bool_swap", "flipped boolean result", line_edit(text, i, line.replace("True", "False") if "True" in line else line.replace("False", "True"))


def op_minmax_swap(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if "min(" in line:
            yield "minmax_swap", "`min` -> `max`", line_edit(text, i, line.replace("min(", "max(", 1))
        elif "max(" in line:
            yield "minmax_swap", "`max` -> `min`", line_edit(text, i, line.replace("max(", "min(", 1))


def op_logic_swap(file: str, text: str, pkg: str) -> Iterator[tuple[str, str, Edit | None]]:
    for i, line in code_lines(text):
        if " and " in line and _plain(line):
            yield "logic_swap", "`and` -> `or`", line_edit(text, i, line.replace(" and ", " or ", 1))
        elif " or " in line and _plain(line):
            yield "logic_swap", "`or` -> `and`", line_edit(text, i, line.replace(" or ", " and ", 1))


OPERATORS: dict[FailureClass, list[Operator]] = {
    "lint": [op_unused_import, op_undefined_name, op_bare_except, op_unused_variable, op_none_comparison],
    "format": [op_single_quotes, op_no_space_assign, op_trailing_whitespace, op_extra_blank_lines, op_missing_blank_lines, op_comma_space],
    "type": [op_return_swap, op_param_swap, op_drop_return_annotation, op_optional_drop],
    "import_dep": [op_local_module_typo, op_local_name_typo, op_stdlib_typo],
    "test_assert": [op_compare_flip, op_arith_swap, op_off_by_one, op_bool_swap, op_minmax_swap, op_logic_swap],
}

# ---------------------------------------------------------------- validation


def expected_failure(cls: FailureClass, code: int, out: str) -> bool:
    if code == 0:
        return False
    if cls == "lint":
        return bool(re.search(r"^[A-Z]+\d+ ", out, re.M)) and "invalid-syntax" not in out
    if cls == "format":
        return "would reformat" in out and "cannot format" not in out
    if cls == "type":
        return ": error:" in out and "[syntax]" not in out
    if cls == "import_dep":
        return bool(re.search(r"ModuleNotFoundError|ImportError", out)) and "SyntaxError" not in out
    return bool(re.search(r"^FAILED ", out, re.M)) and "AssertionError" in out and "ERROR collecting" not in out


# Checks that must still pass so each case has one clear class.
MUST_PASS: dict[FailureClass, list[list[str]]] = {
    "lint": [],
    "format": [["ruff", "check", "--select", "F,E9", "."]],
    "type": [COMMAND["test_assert"]],
    "import_dep": [],
    "test_assert": [COMMAND["type"], ["ruff", "check", "."]],
}


def package_of(repo: Path) -> str:
    return next(p.name for p in (repo / "src").iterdir() if p.is_dir() and not p.name.startswith("."))


def candidates() -> list[Candidate]:
    out: list[Candidate] = []
    for repo in sorted(p for p in REPOS.iterdir() if p.is_dir()):
        pkg = package_of(repo)
        for path in sorted((repo / "src").rglob("*.py")):
            rel = path.relative_to(repo).as_posix()
            text = path.read_text(encoding="utf-8")
            for cls, ops in OPERATORS.items():
                for op in ops:
                    for n, (name, desc, edit) in enumerate(op(rel, text, pkg)):
                        e = with_file(edit, rel)
                        if e is None:
                            continue
                        cid = f"{cls}-{name}-{repo.name}-{Path(rel).stem}-{n}"
                        out.append(Candidate(cid, repo.name, cls, name, f"{desc} in {rel}", (e,)))
    return out


def validate(box: CheckContainer, c: Candidate, work: Path) -> bool:
    if work.exists():
        shutil.rmtree(work)
    shutil.copytree(REPOS / c.repo, work, ignore=IGNORE)
    try:
        for e in c.edits:
            apply_edit(work, e)
    except Exception:
        return False
    code, out = box.run(COMMAND[c.failure_class], work)
    if not expected_failure(c.failure_class, code, out):
        return False
    for cmd in MUST_PASS[c.failure_class]:
        if box.run(cmd, work)[0] != 0:
            return False
    if c.failure_class == "format":
        # The ground truth must be exactly what black produces.
        probe = work.parent / (work.name + "-black")
        if probe.exists():
            shutil.rmtree(probe)
        shutil.copytree(work, probe)
        box.run(["black", "-q", "."], probe)
        same = all((probe / e.file).read_text() == (REPOS / c.repo / e.file).read_text() for e in c.edits)
        shutil.rmtree(probe)
        if not same:
            return False
    return True


def sample(valid: list[Candidate], per_class: int, rng: random.Random) -> list[Candidate]:
    chosen: list[Candidate] = []
    for cls in CLASSES:
        buckets: dict[tuple[str, str], list[Candidate]] = defaultdict(list)
        for c in valid:
            if c.failure_class == cls:
                buckets[(c.repo, c.operator)].append(c)
        for b in buckets.values():
            rng.shuffle(b)
        keys = sorted(buckets)
        rng.shuffle(keys)
        picked: list[Candidate] = []
        while len(picked) < per_class and any(buckets[k] for k in keys):
            for k in keys:
                if buckets[k] and len(picked) < per_class:
                    picked.append(buckets[k].pop())
        chosen.extend(sorted(picked, key=lambda c: c.id))
    return chosen


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-class", type=int, default=24)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--max-per-operator", type=int, default=8)
    args = ap.parse_args()
    rng = random.Random(args.seed)

    if CASES.exists():
        shutil.rmtree(CASES)
    STAGE.mkdir(parents=True)
    # Cap candidates per (repo, operator) before the slow container checks.
    groups: dict[tuple[str, str], list[Candidate]] = defaultdict(list)
    for c in candidates():
        groups[(c.repo, c.operator)].append(c)
    all_c = []
    for key in sorted(groups):
        g = groups[key]
        rng.shuffle(g)
        all_c.extend(g[: args.max_per_operator])
    print(f"{len(all_c)} candidates after capping at {args.max_per_operator} per (repo, operator)")
    valid: list[Candidate] = []
    with CheckContainer(CASES) as box:
        for i, c in enumerate(all_c):
            ok = validate(box, c, STAGE / "repo")
            if ok:
                valid.append(c)
            if (i + 1) % 25 == 0:
                print(f"  checked {i + 1}/{len(all_c)}, valid {len(valid)}")
        by_class = {cls: sum(c.failure_class == cls for c in valid) for cls in CLASSES}
        print(f"valid per class: {by_class}")

        chosen = sample(valid, args.per_class, rng)
        index = []
        for c in chosen:
            case_dir = CASES / c.id
            repo = case_dir / "repo"
            shutil.copytree(REPOS / c.repo, repo, ignore=IGNORE)
            locations = [{"file": e.file, "line": apply_edit(repo, e)} for e in c.edits]
            code, log = box.run(COMMAND[c.failure_class], repo)
            files = sorted({e.file for e in c.edits})
            meta = {
                "id": c.id,
                "class": c.failure_class,
                "operator": c.operator,
                "repo": c.repo,
                "description": c.description,
                "failing_cmd": COMMAND[c.failure_class],
                "exit_code": code,
                "root": box.container_path(repo),
                "changed_files": files,
                "fix_locations": locations,
                "ground_truth_diff": reverse_diff(REPOS / c.repo, repo, files),
                "edits": [asdict(e) for e in c.edits],
                "seed": args.seed,
            }
            (case_dir / "raw.txt").write_text(log, encoding="utf-8")
            (case_dir / "case.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
            index.append({"id": c.id, "class": c.failure_class, "operator": c.operator, "repo": c.repo})
    shutil.rmtree(STAGE)
    (CASES / "index.json").write_text(
        json.dumps({"seed": args.seed, "per_class": args.per_class, "valid_per_class": by_class, "cases": index}, indent=2) + "\n",
        encoding="utf-8",
    )
    counts = {cls: sum(1 for c in chosen if c.failure_class == cls) for cls in CLASSES}
    print(f"wrote {len(chosen)} cases: {counts}")
    return 0 if all(n >= 20 for n in counts.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
