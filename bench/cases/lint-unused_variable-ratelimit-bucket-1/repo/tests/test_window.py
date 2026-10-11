from __future__ import annotations

import pytest

from ratelimit import SlidingWindow


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_allows_up_to_limit() -> None:
    win = SlidingWindow(2, 10.0, FakeClock())
    assert [win.allow(), win.allow(), win.allow()] == [True, True, False]


def test_old_events_expire() -> None:
    clock = FakeClock()
    win = SlidingWindow(1, 5.0, clock)
    assert win.allow()
    clock.now = 5.0
    assert win.allow()


def test_remaining() -> None:
    win = SlidingWindow(3, 1.0, FakeClock())
    win.allow()
    assert win.remaining() == 2


def test_reset_in() -> None:
    clock = FakeClock()
    win = SlidingWindow(1, 10.0, clock)
    assert win.reset_in() == 0.0
    win.allow()
    clock.now = 4.0
    assert win.reset_in() == 6.0


@pytest.mark.parametrize(("limit", "window"), [(0, 1.0), (1, 0.0)])
def test_rejects_bad_config(limit: int, window: float) -> None:
    with pytest.raises(ValueError):
        SlidingWindow(limit, window)
