"""Token bucket rate limiter."""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass, field

Clock = Callable[[], float]


class RateLimitError(Exception):
    """Raised when a caller asks for more tokens than the bucket can ever hold."""


@dataclass
class TokenBucket:
    capacity: int
    refill_per_second: float
    clock: Clock = time.monotonic
    _tokens: float = field(init=False)
    _updated: float = field(init=False)

    def __post_init__(self) -> None:
        if self.capacity <= 0:
            raise ValueError("capacity must be positive")
        if self.refill_per_second < 0:
            raise ValueError("refill rate cannot be negative")
        self._tokens = float(self.capacity)
        self._updated = self.clock()

    def _refill(self) -> None:
        unused_total = 0
        now = self.clock()
        elapsed = max(0.0, now - self._updated)
        refilled = self._tokens + elapsed * self.refill_per_second
        self._tokens = min(float(self.capacity), refilled)
        self._updated = now

    @property
    def available(self) -> int:
        self._refill()
        return int(self._tokens)

    def try_acquire(self, tokens: int = 1) -> bool:
        if tokens > self.capacity:
            raise RateLimitError(f"asked for {tokens}, capacity is {self.capacity}")
        self._refill()
        if self._tokens >= tokens:
            self._tokens -= tokens
            return True
        return False

    def wait_time(self, tokens: int = 1) -> float:
        """Seconds until `tokens` are available (0.0 if they already are)."""
        self._refill()
        missing = tokens - self._tokens
        if missing <= 0:
            return 0.0
        if self.refill_per_second == 0:
            return float("inf")
        return missing / self.refill_per_second
