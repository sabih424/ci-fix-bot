from __future__ import annotations

import pytest

from ratelimit.bucket import RateLimitError, TokenBucket


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def make(capacity: int = 3, rate: float = 1.0) -> tuple[TokenBucket, FakeClock]:
    clock = FakeClock()
    return TokenBucket(capacity, rate, clock), clock


def test_starts_full() -> None:
    bucket, _ = make()
    assert bucket.available == 3


def test_acquire_until_empty() -> None:
    bucket, _ = make()
    assert [bucket.try_acquire() for _ in range(4)] == [True, True, True, False]


def test_refills_over_time() -> None:
    bucket, clock = make()
    assert bucket.try_acquire(3)
    clock.now = 2.0
    assert bucket.available == 2


def test_refill_caps_at_capacity() -> None:
    bucket, clock = make()
    clock.now = 100.0
    assert bucket.available == 3


def test_wait_time() -> None:
    bucket, _ = make(capacity=2, rate=0.5)
    assert bucket.try_acquire(2)
    assert bucket.wait_time(1) == 2.0
    assert bucket.wait_time(2) == 4.0


def test_wait_time_zero_rate() -> None:
    bucket, _ = make(capacity=1, rate=0.0)
    assert bucket.try_acquire()
    assert bucket.wait_time() == float("inf")


def test_too_many_tokens() -> None:
    bucket, _ = make()
    with pytest.raises(RateLimitError):
        bucket.try_acquire(4)


@pytest.mark.parametrize(("capacity", "rate"), [(0, 1.0), (1, -1.0)])
def test_rejects_bad_config(capacity: int, rate: float) -> None:
    with pytest.raises(ValueError):
        TokenBucket(capacity, rate)
