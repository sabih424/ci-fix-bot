from __future__ import annotations

from shiplog.parser import parse_lines
from shiplog.report import average_transit, count_by_status, latest_status, transit_days

LOG = [
    "2026-10-01 A shipped",
    "2026-10-04 A delivered",
    "2026-10-02 B shipped",
    "2026-10-03 B in_transit",
    "2026-10-01 C shipped",
    "2026-10-03 C delivered",
]


def test_latest_status() -> None:
    assert latest_status(parse_lines(LOG)) == {
        "A": "delivered",
        "B": "in_transit",
        "C": "delivered",
    }


def test_transit_days() -> None:
    assert transit_days(parse_lines(LOG)) == {"A": 3, "C": 2}


def test_average_transit() -> None:
    assert average_transit(parse_lines(LOG)) == 2.5
    assert average_transit([]) == 0.0


def test_count_by_status() -> None:
    assert count_by_status(parse_lines(LOG)) == {"delivered": 2, "in_transit": 1}
