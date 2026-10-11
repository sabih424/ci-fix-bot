from __future__ import annotations

from datetime import date

import pytest

from shiplog.parser import Event, ParseError, parse_line, parse_lines


def test_parse_line() -> None:
    assert parse_line("2026-10-01 pkg-1 shipped") == Event(
        date(2026, 10, 1), "PKG-1", "shipped"
    )


@pytest.mark.parametrize(
    "line",
    ["2026-10-01 PKG-1", "2026-13-01 PKG-1 shipped", "2026-10-01 PKG-1 lost"],
)
def test_parse_line_rejects(line: str) -> None:
    with pytest.raises(ParseError):
        parse_line(line)


def test_parse_lines_skips_comments_and_sorts() -> None:
    events = parse_lines(
        [
            "# header",
            "2026-10-03 B delivered",
            "",
            "2026-10-01 B shipped",
            "2026-10-02 A created",
        ]
    )
    assert [(e.package, e.status) for e in events] == [
        ("A", "created"),
        ("B", "shipped"),
        ("B", "delivered"),
    ]
