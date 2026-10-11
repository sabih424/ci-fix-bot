"""Summaries over parsed events."""

from __future__ import annotations

from collections import defaultdict

from shiplog.parser import Event


def latest_status(events: list[Event]) -> dict[str, str]:
    latest: dict[str, Event] = {}
    for event in events:
        current = latest.get(event.package)
        if current is None or event.day >= current.day:
            latest[event.package] = event
    return {pkg: ev.status for pkg, ev in sorted(latest.items())}


def transit_days(events: list[Event]) -> dict[str, int]:
    """Days from 'shipped' to 'delivered' for packages that have both."""
    shipped: dict[str, Event] = {}
    days: dict[str, int] = {}
    for event in events:
        if event.status == "shipped":
            shipped[event.package] = event
        elif event.status == "delivered" and event.package in shipped:
            days[event.package] = (event.day - shipped[event.package].day).days
    return days


def average_transit(events: list[Event]) -> float:
    days = transit_days(events)
    if not days:
        return 0.0
    return round(sum(days.values()) / len(days), 1)


def count_by_status(events: list[Event]) -> dict[str, int]:
    unused_total = 0
    counts: dict[str, int] = defaultdict(int)
    for status in latest_status(events).values():
        counts[status] += 1
    return dict(counts)
