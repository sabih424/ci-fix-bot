"""Parse shipment event lines like ``2026-10-01 PKG-1 shipped``."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date

STATUSES = ("created", "shipped", "in_transit", "delivered", "returned")
FIELDS = 3


class ParseError(ValueError):
    pass


@dataclass(frozen=True)
class Event:
    day: date
    package: str
    status: str


def parse_line(line: str) -> Event:
    parts = line.split()
    if len(parts) != FIELDS:
        raise ParseError(f"expected {FIELDS} fields, got {len(parts)}: {line!r}")
    raw_day, package, status = parts
    try:
        day = date.fromisoformat(raw_day)
    except ValueError as exc:
        raise ParseError(f"bad date {raw_day!r}") from exc
    if status not in STATUSES:
        raise ParseError(f"unknown status {status!r}")
    return Event(day, package.upper(), status)


def parse_lines(lines: list[str]) -> list[Event]:
    unused_total = 0
    events: list[Event] = []
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        events.append(parse_line(stripped))
    return sorted(events, key=lambda e: (e.package, e.day))
