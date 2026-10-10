"""Build the local playground repo used to capture real GitHub Actions logs.

Usage (from the repo root):
    .venv/bin/python fixtures/make_playground.py [--dest ~/projects/ci-fix-bot-playground]

Creates a git repo with a clean `main` (a copy of fixtures/repos/textstats plus
a CI workflow with one job per tool) and one `break/<mutation-id>` branch per
selected mutation. Before committing each branch it runs the CI commands
locally and records which jobs fail, so fetch_gha_logs.py can check that the
real runs failed the same way. It never pushes; that is a manual step.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

from capture import IGNORE, REPOS, CaptureError, apply_edit, reverse_diff, run, tool_env
from mutations import MUTATIONS, Edit, FailureClass, Mutation

FIXTURES = Path(__file__).resolve().parent
EXPECTED = FIXTURES / "playground_expected.json"
REPO = "textstats"
TRAILER = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
_CACHE = ("__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", "*.pyc")

# Pinned to full commit SHAs (supply-chain hygiene); tags shown for readability.
CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1"
SETUP_PYTHON = "actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97 # v7.0.0"

# One job per tool, so each failed job's log belongs to one failing step, as
# the action will see it in a real repo.
JOBS: dict[str, tuple[str, str]] = {
    "lint": ("Ruff", "ruff check ."),
    "format": ("Black", "black --check ."),
    "type": ("Mypy", "mypy"),
    "test": ("Pytest", "pytest -q"),
}
JOB_FOR_CLASS: dict[FailureClass, str] = {
    "lint": "lint",
    "format": "format",
    "type": "type",
    "test_assert": "test",
    "import_dep": "test",
    "other": "test",
}

PINS = (FIXTURES / "requirements-tools.txt").read_text(encoding="utf-8")
REQUIREMENTS = "".join(
    line + "\n"
    for line in PINS.splitlines()
    if line and not line.startswith("#") and not line.startswith("pip==")
)

# Playground-only mutation: breaks the install step rather than a tool step.
PIP_BREAK = Mutation(
    "playground-pip-no-matching-dist",
    REPO,
    "import_dep",
    "Tool requirement pinned to a version that doesn't exist; install step fails.",
    (Edit("requirements-dev.txt", "pytest==9.1.1\n", "pytest==999.0.0\n"),),
    ("python -m pip install --dry-run -r requirements-dev.txt",),
    network=True,
)

SELECTED = (
    "lint-unused-import-textstats",
    "lint-mutable-default-textstats",
    "format-black-spacing-textstats",
    "format-black-diff-textstats",
    "type-wrong-return-textstats",
    "type-attr-error-textstats",
    "import-misspelled-module-textstats",
    "test-off-by-one-textstats",
    "test-sort-key-textstats",
    "other-syntax-error-textstats",
    "mixed-type-and-test-textstats",
)


def workflow() -> str:
    jobs = []
    for job, (step, cmd) in JOBS.items():
        jobs.append(f"""  {job}:
    runs-on: ubuntu-latest
    steps:
      - uses: {CHECKOUT}
      - uses: {SETUP_PYTHON}
        with:
          python-version: '3.12'
      - name: Install tools
        run: pip install -r requirements-dev.txt
      - name: {step}
        run: {cmd}
""")
    return (
        "name: CI\n\non:\n  push:\n    branches: ['**']\n\npermissions:\n  contents: read\n\n"
        "jobs:\n" + "\n".join(jobs)
    )


def git(dest: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=dest, check=True, capture_output=True, text=True
    ).stdout.strip()


def commit(dest: Path, message: str) -> None:
    git(dest, "add", "-A")
    git(dest, "commit", "-q", "-m", f"{message}\n\n{TRAILER}")


def failing_jobs(tree: Path) -> list[str]:
    """Run each CI job's commands locally against `tree`; return the jobs that fail."""
    failed = []
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp) / "repo"
        shutil.copytree(tree, work, ignore=shutil.ignore_patterns(".git", *_CACHE))
        env = tool_env(Path(tmp) / "home", {})
        install_code, _ = run("python -m pip install --dry-run -r requirements-dev.txt", work, env)
        for job, (_, cmd) in JOBS.items():
            if install_code != 0 or run(cmd, work, env)[0] != 0:
                failed.append(job)
    return failed


def label(m: Mutation, job: str) -> FailureClass:
    """Ground-truth class for one failed job's log.

    A job that checks one of the mutation's classes gets that class (so the
    mypy job of a type+test mutation is `type`); any other failing job is
    labelled with the mutation's root-cause class.
    """
    for cls in (m.failure_class, *m.secondary_classes):
        if JOB_FOR_CLASS[cls] == job:
            return cls
    return m.failure_class


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dest", type=Path, default=Path.home() / "projects/ci-fix-bot-playground")
    args = parser.parse_args()
    dest: Path = args.dest.expanduser()
    if dest.exists():
        raise CaptureError(f"{dest} already exists; refusing to overwrite it")

    by_id = {m.id: m for m in MUTATIONS}
    chosen = [by_id[i] for i in SELECTED] + [PIP_BREAK]

    shutil.copytree(REPOS / REPO, dest, ignore=IGNORE)
    (dest / "requirements-dev.txt").write_text(REQUIREMENTS, encoding="utf-8")
    (dest / ".gitignore").write_text(
        "__pycache__/\n.pytest_cache/\n.mypy_cache/\n.ruff_cache/\n.venv/\n", encoding="utf-8"
    )
    (dest / "README.md").write_text(
        "# ci-fix-bot-playground\n\nThrowaway repo for testing "
        "[ci-fix-bot](https://github.com/sabih424/ci-fix-bot). Branches named "
        "`break/*` contain deliberately injected bugs.\n",
        encoding="utf-8",
    )
    workflows = dest / ".github" / "workflows"
    workflows.mkdir(parents=True)
    (workflows / "ci.yml").write_text(workflow(), encoding="utf-8")

    git(dest, "init", "-q", "-b", "main")
    if failing_jobs(dest):
        raise CaptureError("clean playground fails CI locally")
    commit(
        dest,
        "Initial playground: textstats + CI",
    )

    expected: dict[str, object] = {}
    for m in chosen:
        git(dest, "checkout", "-q", "-b", f"break/{m.id}", "main")
        locations = [{"file": e.file, "line": apply_edit(dest, e)} for e in m.edits]
        jobs = failing_jobs(dest)
        if not jobs:
            raise CaptureError(f"{m.id}: no CI job fails locally")
        files = sorted({e.file for e in m.edits})
        with tempfile.TemporaryDirectory() as tmp:
            clean = Path(tmp) / "clean"
            git(dest, "worktree", "add", "-q", str(clean), "main")
            diff = reverse_diff(clean, dest, files)
            git(dest, "worktree", "remove", "--force", str(clean))
        commit(
            dest,
            f"Inject bug: {m.description}",
        )
        expected[m.id] = {
            "branch": f"break/{m.id}",
            "jobs": {job: label(m, job) for job in jobs},
            "fix_locations": locations,
            "ground_truth_diff": diff,
        }
        print(f"break/{m.id}: expected failing jobs {jobs}")
    git(dest, "checkout", "-q", "main")
    EXPECTED.write_text(json.dumps(expected, indent=2) + "\n", encoding="utf-8")
    print(f"\n{len(chosen)} branches in {dest}; expectations in {EXPECTED.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
