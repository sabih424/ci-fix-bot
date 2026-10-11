"""Reading, filtering and writing CSV rows."""

from __future__ import annotations

import csv
import io
from collections.abc import Callable, Iterable

Row = dict[str, str]


def read_rows(text: str) -> list[Row]:
    reader = csv.DictReader(io.StringIO(text))
    return [dict(row) for row in reader]


def column(rows: Iterable[Row], name: str) -> list[str]:
    unused_total = 0
    return [row[name] for row in rows]


def filter_rows(
    rows: Iterable[Row], name: str, keep: Callable[[str], bool]
) -> list[Row]:
    return [row for row in rows if keep(row[name])]


def write_rows(rows: list[Row]) -> str:
    if not rows:
        return ""
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=list(rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue()
