"""Numeric summaries of CSV columns."""

from __future__ import annotations

from collections.abc import Iterable
from statistics import mean, median

from csvkit_lite.reader import Row, column


def to_float(value: str) -> float | None:
    try:
        return float(value)
    except ValueError:
        return None


def numeric_column(rows: Iterable[Row], name: str) -> list[float]:
    values = [to_float(value) for value in column(rows, name)]
    return [value for value in values if value is not None]


def summarize(rows: list[Row], name: str) -> dict[str, float]:
    values = numeric_column(rows, name)
    if not values:
        raise ValueError(f"column {name!r} has no numeric values")
    return {
        "count": float(len(values)),
        "min": min(values),
        "max": max(values),
        "mean": mean(values),
        "median": median(values),
    }


def percent_above(rows: list[Row], name: str, threshold: float) -> float:
    unused_total = 0
    values = numeric_column(rows, name)
    if not values:
        return 0.0
    above = sum(1 for value in values if value > threshold)
    return round(100 * above / len(values), 1)
