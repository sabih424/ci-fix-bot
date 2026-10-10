"""Capture real failing tool output for every mutation in mutations.py.

Usage (from the repo root, with the pinned tools in .venv):
    .venv/bin/python fixtures/capture.py            # (re)write fixtures/logs/local
    .venv/bin/python fixtures/capture.py --check    # recapture and compare
    .venv/bin/python fixtures/capture.py --only ID  # one mutation

For each mutation: copy the clean repo to a temp dir, apply the edits, run the
commands, and require every command to fail. Output is stored verbatim except
for machine-specific paths, which are rewritten to stable placeholders.
"""

from __future__ import annotations

import argparse
import difflib
import getpass
import json
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from dataclasses import asdict
from pathlib import Path

from mutations import MUTATIONS, Edit, Mutation

FIXTURES = Path(__file__).resolve().parent
ROOT = FIXTURES.parent
REPOS = FIXTURES / "repos"
OUT = FIXTURES / "logs" / "local"
VENV = ROOT / ".venv"
CLEAN_CHECKS = ("ruff check .", "black --check .", "mypy", "pytest -q")
IGNORE = shutil.ignore_patterns(
    "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", "*.pyc"
)
TIMEOUT_S = 180
# Values that legitimately differ between runs (durations, object addresses,
# diff file timestamps). Stored logs keep them; --check masks them to compare.
VOLATILE_RE = re.compile(
    r"\b\d+(\.\d+)?s\b|0x[0-9a-f]{6,}|\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+\+00:00"
)


class CaptureError(Exception):
    pass


def tool_env(home: Path, extra: dict[str, str]) -> dict[str, str]:
    """A minimal, explicit environment: nothing from the user's shell leaks in.

    USER/LOGNAME and the pytest temp root are set so pytest's tmp_path doesn't
    embed the real username (it uses /tmp/pytest-of-<user> by default).
    """
    temproot = home / "tmp"
    temproot.mkdir(parents=True, exist_ok=True)
    env = {
        "PATH": f"{VENV / 'bin'}:/usr/bin:/bin",
        "HOME": str(home),
        "LANG": "C.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PIP_DISABLE_PIP_VERSION_CHECK": "1",
        "PIP_NO_INPUT": "1",
        "USER": "ci",
        "LOGNAME": "ci",
        "PYTEST_DEBUG_TEMPROOT": str(temproot),
    }
    env.update(extra)
    return env


def run(cmd: str, cwd: Path, env: dict[str, str]) -> tuple[int, str]:
    proc = subprocess.run(
        shlex.split(cmd),
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=TIMEOUT_S,
        check=False,
    )
    return proc.returncode, proc.stdout


def normalizer(work: Path) -> list[tuple[str, str]]:
    """Machine-specific path prefixes and their stable replacements, longest first."""
    base_prefix = run("python -c 'import sys; print(sys.base_prefix)'", ROOT, tool_env(work, {}))[
        1
    ].strip()
    pairs = [
        (str(work), "/work"),
        (str(VENV), "/opt/venv"),
        (base_prefix, "/opt/python"),
    ]
    return sorted(pairs, key=lambda p: len(p[0]), reverse=True)


def normalize(text: str, pairs: list[tuple[str, str]]) -> str:
    for old, new in pairs:
        text = text.replace(old, new)
    if str(Path.home()) in text:
        raise CaptureError("home directory path survived normalization")
    if re.search(rf"\b{re.escape(getpass.getuser())}\b", text):
        raise CaptureError("local username appears in captured output")
    return text


def apply_edit(repo: Path, edit: Edit) -> int:
    """Apply one edit and return the 1-based line where the change starts."""
    path = repo / edit.file
    if edit.find is None:
        if path.exists():
            raise CaptureError(f"{edit.file} already exists")
        path.write_text(edit.replace, encoding="utf-8")
        return 1
    text = path.read_text(encoding="utf-8")
    count = text.count(edit.find)
    if count != 1:
        raise CaptureError(f"{edit.file}: find string occurs {count} times, expected 1")
    start = text.index(edit.find)
    # Point at the first line that actually differs, not the start of `find`.
    prefix = 0
    while prefix < min(len(edit.find), len(edit.replace)) and (
        edit.find[prefix] == edit.replace[prefix]
    ):
        prefix += 1
    path.write_text(text.replace(edit.find, edit.replace), encoding="utf-8")
    return text.count("\n", 0, start + prefix) + 1


def reverse_diff(clean: Path, broken: Path, files: list[str]) -> str:
    """Unified diff that turns the broken repo back into the clean one."""
    chunks: list[str] = []
    for rel in files:
        before = (broken / rel).read_text(encoding="utf-8").splitlines(keepends=True)
        after_path = clean / rel
        after = (
            after_path.read_text(encoding="utf-8").splitlines(keepends=True)
            if after_path.exists()
            else []
        )
        to_name = f"b/{rel}" if after_path.exists() else "/dev/null"
        chunks.extend(difflib.unified_diff(before, after, f"a/{rel}", to_name))
    return "".join(chunks)


def tool_versions() -> dict[str, str]:
    env = tool_env(ROOT, {})
    versions = {}
    for name, cmd in {
        "python": "python --version",
        "ruff": "ruff --version",
        "black": "black --version",
        "mypy": "mypy --version",
        "pytest": "pytest --version",
        "pip": "python -m pip --version",
    }.items():
        out = run(cmd, ROOT, env)[1].strip().splitlines()[0]
        versions[name] = out.split(" from ")[0]
    return versions


def verify_clean(repo: str) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp) / repo
        shutil.copytree(REPOS / repo, work, ignore=IGNORE)
        for cmd in CLEAN_CHECKS:
            code, out = run(cmd, work, tool_env(Path(tmp), {}))
            if code != 0:
                raise CaptureError(f"clean {repo} fails `{cmd}`:\n{out}")


def capture(m: Mutation, versions: dict[str, str]) -> tuple[str, dict[str, object]]:
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp) / "home"
        home.mkdir()
        work = Path(tmp) / m.repo
        shutil.copytree(REPOS / m.repo, work, ignore=IGNORE)
        locations = [{"file": e.file, "line": apply_edit(work, e)} for e in m.edits]
        env = tool_env(home, m.env)
        pairs = normalizer(Path(tmp))
        outputs: list[str] = []
        codes: list[int] = []
        for cmd in m.commands:
            code, out = run(cmd, work, env)
            if code == 0:
                raise CaptureError(f"{m.id}: `{cmd}` passed; the mutation broke nothing")
            codes.append(code)
            outputs.append(out)
        log = normalize("".join(outputs), pairs)
        files = sorted({e.file for e in m.edits})
        meta: dict[str, object] = {
            "id": m.id,
            "source": "local",
            "repo": m.repo,
            "class": m.failure_class,
            "secondary_classes": list(m.secondary_classes),
            "description": m.description,
            "commands": list(m.commands),
            "exit_codes": codes,
            "network": m.network,
            "fix_locations": locations,
            "ground_truth_diff": reverse_diff(REPOS / m.repo, work, files),
            "edits": [asdict(e) for e in m.edits],
            "tool_versions": versions,
        }
        return log, meta


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="compare, don't write")
    parser.add_argument("--only", help="capture a single mutation id")
    args = parser.parse_args()

    ids = [m.id for m in MUTATIONS]
    if len(ids) != len(set(ids)):
        raise CaptureError("duplicate mutation ids")
    selected = [m for m in MUTATIONS if args.only in (None, m.id)]
    if not selected:
        raise CaptureError(f"unknown mutation {args.only}")

    for repo in sorted({m.repo for m in selected}):
        verify_clean(repo)
        print(f"clean: {repo} passes {', '.join(CLEAN_CHECKS)}")

    versions = tool_versions()
    OUT.mkdir(parents=True, exist_ok=True)
    mismatches = 0
    for m in selected:
        log, meta = capture(m, versions)
        log_path, meta_path = OUT / f"{m.id}.txt", OUT / f"{m.id}.json"
        if args.check:
            if m.network:
                print(f"skip  {m.id} (network-dependent output)")
                continue
            stored = log_path.read_text(encoding="utf-8") if log_path.exists() else ""
            same = VOLATILE_RE.sub("<v>", stored) == VOLATILE_RE.sub("<v>", log)
            mismatches += not same
            print(f"{'same ' if same else 'DIFF '} {m.id}")
            continue
        log_path.write_text(log, encoding="utf-8")
        meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
        print(f"wrote {m.id} ({m.failure_class}, exit {meta['exit_codes']}, {len(log)} chars)")
    return 1 if mismatches else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except CaptureError as exc:
        print(f"capture failed: {exc}", file=sys.stderr)
        sys.exit(2)
