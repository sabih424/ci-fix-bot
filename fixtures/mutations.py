"""Declarative bug injections for the fixture repos.

Each mutation is an exact-string edit applied to a clean copy of a repo in
fixtures/repos/, plus the real commands whose (failing) output becomes a
fixture log. capture.py applies them; bench/inject_bugs.py reuses the format.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

FailureClass = Literal["lint", "format", "type", "import_dep", "test_assert", "other"]


@dataclass(frozen=True)
class Edit:
    file: str
    find: str | None  # None means "create the file with `replace` as content"
    replace: str


@dataclass(frozen=True)
class Mutation:
    id: str
    repo: str
    failure_class: FailureClass
    description: str
    edits: tuple[Edit, ...]
    commands: tuple[str, ...]
    secondary_classes: tuple[FailureClass, ...] = ()
    env: dict[str, str] = field(default_factory=dict)
    network: bool = False


TS = "textstats"
CSV = "csvkit_lite"
INV = "inventory"

TS_STATS = "src/textstats/stats.py"
TS_CLI = "src/textstats/cli.py"
CSV_READER = "src/csvkit_lite/reader.py"
CSV_SUMMARY = "src/csvkit_lite/summary.py"
CSV_INIT = "src/csvkit_lite/__init__.py"
INV_STORE = "src/inventory/store.py"
INV_MODELS = "src/inventory/models.py"
INV_PRICING = "src/inventory/pricing.py"
INV_INIT = "src/inventory/__init__.py"

RUFF = ("ruff check .",)
BLACK = ("black --check .",)
MYPY = ("mypy",)
PYTEST = ("pytest -q",)

MUTATIONS: tuple[Mutation, ...] = (
    # ------------------------------------------------------------------ lint
    Mutation(
        "lint-unused-import-textstats",
        TS,
        "lint",
        "Unused import (F401).",
        (Edit(TS_STATS, "import re\n", "import os\nimport re\n"),),
        RUFF,
    ),
    Mutation(
        "lint-undefined-name-csv",
        CSV,
        "lint",
        "Undefined name (F821).",
        (Edit(CSV_SUMMARY, "above / len(values), 1)", "above / len(vals), 1)"),),
        RUFF,
    ),
    Mutation(
        "lint-bare-except-csv",
        CSV,
        "lint",
        "Bare except (E722).",
        (Edit(CSV_SUMMARY, "    except ValueError:\n", "    except:\n"),),
        RUFF,
    ),
    Mutation(
        "lint-unused-variable-inventory",
        INV,
        "lint",
        "Unused local variable (F841).",
        (
            Edit(
                INV_STORE,
                "        item.quantity -= amount\n",
                "        remaining = item.quantity - amount\n" "        item.quantity -= amount\n",
            ),
        ),
        RUFF,
    ),
    Mutation(
        "lint-import-order-inventory",
        INV,
        "lint",
        "Unsorted imports (I001).",
        (
            Edit(
                INV_INIT,
                "from inventory.models import Item, OutOfStockError\n"
                "from inventory.store import Inventory\n",
                "from inventory.store import Inventory\n"
                "from inventory.models import Item, OutOfStockError\n",
            ),
        ),
        RUFF,
    ),
    Mutation(
        "lint-mutable-default-textstats",
        TS,
        "lint",
        "Mutable default argument (B006).",
        (
            Edit(
                TS_CLI,
                "def main(argv: list[str] | None = None) -> int:",
                "def main(argv: list[str] = []) -> int:",
            ),
        ),
        RUFF,
    ),
    Mutation(
        "lint-unused-import-concise-csv",
        CSV,
        "lint",
        "Unused import (F401), ruff concise output format.",
        (
            Edit(
                CSV_READER,
                "import csv\nimport io\n",
                "import csv\nimport io\nimport json\n",
            ),
        ),
        ("ruff check --output-format concise .",),
    ),
    # ---------------------------------------------------------------- format
    Mutation(
        "format-black-spacing-textstats",
        TS,
        "format",
        "Extra spaces inside brackets.",
        (
            Edit(
                TS_STATS,
                "return [word.lower() for word in WORD_RE.findall(text)]",
                "return [ word.lower() for word in WORD_RE.findall( text ) ]",
            ),
        ),
        BLACK,
    ),
    Mutation(
        "format-black-long-line-csv",
        CSV,
        "format",
        "Dict literal collapsed onto one long line.",
        (
            Edit(
                CSV_SUMMARY,
                '    return {\n        "count": float(len(values)),\n        "min": min(values),\n'
                '        "max": max(values),\n        "mean": mean(values),\n'
                '        "median": median(values),\n    }\n',
                '    return {"count": float(len(values)), "min": min(values), "max": max(values),'
                ' "mean": mean(values), "median": median(values)}\n',
            ),
        ),
        BLACK,
    ),
    Mutation(
        "format-black-indent-inventory",
        INV,
        "format",
        "Function body indented with 2 spaces.",
        (
            Edit(
                INV_PRICING,
                "    if not 0 <= percent <= 100:\n"
                '        raise ValueError(f"invalid discount {percent}")\n'
                "    return round(price * (1 - percent / 100), 2)\n",
                "  if not 0 <= percent <= 100:\n"
                '    raise ValueError(f"invalid discount {percent}")\n'
                "  return round(price * (1 - percent / 100), 2)\n",
            ),
        ),
        BLACK,
    ),
    Mutation(
        "format-black-diff-textstats",
        TS,
        "format",
        "Single quotes, black --check --diff.",
        (
            Edit(
                TS_CLI,
                'argparse.ArgumentParser(prog="textstats")',
                "argparse.ArgumentParser(prog='textstats')",
            ),
        ),
        ("black --check --diff .",),
    ),
    Mutation(
        "format-black-blank-lines-inventory",
        INV,
        "format",
        "Missing blank line between methods.",
        (
            Edit(
                INV_STORE,
                "        return len(self._items)\n\n    def add",
                "        return len(self._items)\n    def add",
            ),
        ),
        BLACK,
    ),
    Mutation(
        "format-ruff-format-csv",
        CSV,
        "format",
        "Missing spaces around '=', ruff format --check.",
        (Edit(CSV_READER, "    out = io.StringIO()\n", "    out=io.StringIO()\n"),),
        ("ruff format --check .",),
    ),
    Mutation(
        "format-ruff-format-diff-inventory",
        INV,
        "format",
        "Spaces inside parens, ruff format --diff.",
        (
            Edit(
                INV_MODELS,
                "    def label(self) -> str:",
                "    def label( self ) -> str:",
            ),
        ),
        ("ruff format --diff .",),
    ),
    # ------------------------------------------------------------------ type
    Mutation(
        "type-wrong-return-textstats",
        TS,
        "type",
        "Declared return type str, returns int.",
        (
            Edit(
                TS_STATS,
                "def count_lines(text: str) -> int:",
                "def count_lines(text: str) -> str:",
            ),
        ),
        MYPY,
    ),
    Mutation(
        "type-none-for-str-csv",
        CSV,
        "type",
        "None passed where str is required.",
        (
            Edit(
                CSV_SUMMARY,
                "for value in column(rows, name)]",
                "for value in column(rows, None)]",
            ),
        ),
        MYPY,
    ),
    Mutation(
        "type-optional-return-inventory",
        INV,
        "type",
        "Returns Item | None where Item is declared.",
        (
            Edit(
                INV_STORE,
                "        item = self._items.get(sku)\n        if item is None:\n"
                "            raise KeyError(sku)\n        return item\n",
                "        return self._items.get(sku)\n",
            ),
        ),
        MYPY,
    ),
    Mutation(
        "type-wrong-arg-inventory",
        INV,
        "type",
        "str passed where float is required.",
        (
            Edit(
                INV_PRICING,
                "return apply_discount(item.unit_price * quantity, percent)",
                "return apply_discount(str(item.unit_price * quantity), percent)",
            ),
        ),
        MYPY,
    ),
    Mutation(
        "type-untyped-def-csv",
        CSV,
        "type",
        "Annotations removed under strict mode.",
        (
            Edit(
                CSV_READER,
                "def column(rows: Iterable[Row], name: str) -> list[str]:",
                "def column(rows, name):",
            ),
        ),
        MYPY,
    ),
    Mutation(
        "type-attr-error-textstats",
        TS,
        "type",
        "Nonexistent list method.",
        (
            Edit(
                TS_CLI,
                'lines.append(f"  {word}: {count}")',
                'lines.add(f"  {word}: {count}")',
            ),
        ),
        MYPY,
    ),
    Mutation(
        "type-float-as-int-color-inventory",
        INV,
        "type",
        "float returned where int is declared, colored mypy output.",
        (
            Edit(
                INV_MODELS,
                "    def total_value(self) -> float:",
                "    def total_value(self) -> int:",
            ),
        ),
        MYPY,
        env={"MYPY_FORCE_COLOR": "1", "TERM": "xterm-256color"},
    ),
    # ------------------------------------------------------------ import_dep
    Mutation(
        "import-misspelled-module-textstats",
        TS,
        "import_dep",
        "Misspelled local module.",
        (
            Edit(
                TS_CLI,
                "from textstats.stats import DEFAULT_TOP",
                "from textstats.stat import DEFAULT_TOP",
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "import-moved-function-csv",
        CSV,
        "import_dep",
        "Function imported from the wrong module.",
        (
            Edit(
                CSV_INIT,
                "from csvkit_lite.summary import summarize\n",
                "from csvkit_lite.reader import summarize\n",
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "import-stdlib-typo-inventory",
        INV,
        "import_dep",
        "Misspelled stdlib module.",
        (
            Edit(
                INV_MODELS,
                "from dataclasses import dataclass",
                "from dataclass import dataclass",
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "import-missing-third-party-csv",
        CSV,
        "import_dep",
        "Uses a package that isn't installed.",
        (
            Edit(
                CSV_READER,
                "from collections.abc import Callable, Iterable\n",
                "from collections.abc import Callable, Iterable\n\nimport requests\n",
            ),
            Edit(
                CSV_READER,
                "def column(",
                "def fetch_csv(url: str) -> str:\n"
                "    return str(requests.get(url, timeout=10).text)\n\n\ndef column(",
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "import-circular-inventory",
        INV,
        "import_dep",
        "Circular import between models and store.",
        (
            Edit(
                INV_MODELS,
                "from dataclasses import dataclass\n",
                "from dataclasses import dataclass\n\n"
                "from inventory.store import LOW_STOCK_THRESHOLD\n",
            ),
            Edit(
                INV_MODELS,
                "    def label(self) -> str:",
                "    def is_low(self) -> bool:\n"
                "        return self.quantity < LOW_STOCK_THRESHOLD\n\n"
                "    def label(self) -> str:",
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "import-pip-no-matching-dist-textstats",
        TS,
        "import_dep",
        "Requirement pinned to a version that doesn't exist.",
        (Edit("requirements-dev.txt", None, "pytest==999.0.0\n"),),
        ("python -m pip install --dry-run -r requirements-dev.txt",),
        network=True,
    ),
    Mutation(
        "import-pip-resolution-impossible-csv",
        CSV,
        "import_dep",
        "Conflicting pins: black needs click>=8.",
        (Edit("requirements-dev.txt", None, "black==26.5.1\nclick==7.0\n"),),
        ("python -m pip install --dry-run -r requirements-dev.txt",),
        network=True,
    ),
    # ----------------------------------------------------------- test_assert
    Mutation(
        "test-off-by-one-textstats",
        TS,
        "test_assert",
        "Off-by-one in line counting.",
        (
            Edit(
                TS_STATS,
                '(0 if text.endswith("\\n") else 1)',
                '(0 if text.endswith("\\n") else 0)',
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "test-sort-key-textstats",
        TS,
        "test_assert",
        "Sort key sign flipped.",
        (
            Edit(
                TS_STATS,
                "key=lambda item: (-item[1], item[0])",
                "key=lambda item: (item[1], item[0])",
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "test-average-denominator-textstats",
        TS,
        "test_assert",
        "Wrong denominator, full pytest output (no -q).",
        (Edit(TS_STATS, "/ len(words)\n", "/ (len(words) + 1)\n"),),
        ("pytest",),
    ),
    Mutation(
        "test-flipped-comparison-inventory",
        INV,
        "test_assert",
        "Flipped comparison in low_stock.",
        (
            Edit(
                INV_STORE,
                "if item.quantity < threshold",
                "if item.quantity > threshold",
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "test-wrong-constant-inventory",
        INV,
        "test_assert",
        "Wrong constant.",
        (Edit(INV_PRICING, "BULK_QUANTITY = 100\n", "BULK_QUANTITY = 1000\n"),),
        PYTEST,
    ),
    Mutation(
        "test-boundary-inventory",
        INV,
        "test_assert",
        "Off-by-one at a boundary (>= became >).",
        (Edit(INV_PRICING, "quantity >= BULK_QUANTITY", "quantity > BULK_QUANTITY"),),
        PYTEST,
    ),
    Mutation(
        "test-restock-assign-color-inventory",
        INV,
        "test_assert",
        "+= became =, colored pytest output.",
        (Edit(INV_STORE, "item.quantity += amount", "item.quantity = amount"),),
        ("pytest -q --color=yes",),
    ),
    Mutation(
        "test-rounding-constant-csv",
        CSV,
        "test_assert",
        "Wrong rounding precision.",
        (Edit(CSV_SUMMARY, "above / len(values), 1)", "above / len(values), 2)"),),
        PYTEST,
    ),
    Mutation(
        "test-flipped-comparison-csv",
        CSV,
        "test_assert",
        "> became >=.",
        (Edit(CSV_SUMMARY, "if value > threshold", "if value >= threshold"),),
        PYTEST,
    ),
    # ----------------------------------------------------------------- other
    Mutation(
        "other-syntax-error-textstats",
        TS,
        "other",
        "Missing colon: SyntaxError at collection.",
        (
            Edit(
                TS_STATS,
                "def tokenize(text: str) -> list[str]:",
                "def tokenize(text: str) -> list[str]",
            ),
        ),
        PYTEST,
    ),
    Mutation(
        "other-cli-crash-textstats",
        TS,
        "other",
        "Unhandled AttributeError when running the CLI.",
        (Edit(TS_CLI, "in stats.top_words:", "in stats.top_words.items():"),),
        ("python -m textstats pyproject.toml",),
        env={"PYTHONPATH": "src"},
    ),
    Mutation(
        "other-no-tests-collected-csv",
        CSV,
        "other",
        "pytest config change: no tests collected.",
        (
            Edit(
                "pyproject.toml",
                'testpaths = ["tests"]\n',
                'testpaths = ["tests"]\npython_files = ["check_*.py"]\n',
            ),
        ),
        PYTEST,
    ),
    # ----------------------------------------------------------------- mixed
    Mutation(
        "mixed-lint-and-test-inventory",
        INV,
        "test_assert",
        "Unused import plus flipped comparison; ruff then pytest.",
        (
            Edit(
                INV_STORE,
                "from __future__ import annotations\n",
                "from __future__ import annotations\n\nimport math\n",
            ),
            Edit(
                INV_STORE,
                "if item.quantity < threshold",
                "if item.quantity <= threshold",
            ),
        ),
        ("ruff check .", "pytest -q"),
        secondary_classes=("lint",),
    ),
    Mutation(
        "mixed-type-and-test-textstats",
        TS,
        "test_assert",
        "Wrong return annotation plus missing lower(); mypy then pytest.",
        (
            Edit(
                TS_STATS,
                "def average_word_length(words: list[str]) -> float:",
                "def average_word_length(words: list[str]) -> int:",
            ),
            Edit(TS_STATS, "[word.lower() for word in", "[word for word in"),
        ),
        ("mypy", "pytest -q"),
        secondary_classes=("type",),
    ),
)
