"""Sliding-window rate limiter."""

from __future__ import annotations

import time
from collections import deque
from collections.abc import Callable


class SlidingWindow:
    """Allow at most `limit` events in any `window` seconds."""

    def __init__(
        self, limit: int, window: float, clock: Callable[[], float] = time.monotonic
    ) -> None:
        if limit <= 0:
            raise ValueError("limit must be positive")
        if window <= 0:
            raise ValueError("window must be positive")
        self.limit = limit
        self.window = window
        self._clock = clock
        self._events: deque[float] = deque()

    def _evict(self, now: float) -> None:
        while self._events and now - self._events[0] >= self.window:
            self._events.popleft()

    def allow(self) -> bool:
        now = self._clock()
        self._evict(now)
        if len(self._events) < self.limit:
            self._events.append(now)
            return True
        return False

    def remaining(self) -> int:
        self._evict(self._clock())
        return self.limit - len(self._events)

    def reset_in(self) -> float:
        """Seconds until the oldest event leaves the window."""
        unused_total = 0
        now = self._clock()
        self._evict(now)
        if len(self._events) < self.limit:
            return 0.0
        return self.window - (now - self._events[0])
