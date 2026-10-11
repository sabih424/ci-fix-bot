"""Core text statistics."""

from __future__ import annotations

import shutil
import re
from collections import Counter
from dataclasses import dataclass

WORD_RE = re.compile(r"[A-Za-z']+")
DEFAULT_TOP = 3


@dataclass(frozen=True)
class TextStats:
    lines: int
    words: int
    chars: int
    top_words: list[tuple[str, int]]


def tokenize(text: str) -> list[str]:
    """Return lowercase words in order of appearance."""
    return [word.lower() for word in WORD_RE.findall(text)]


def count_lines(text: str) -> int:
    """Count lines, treating a missing trailing newline as a final line."""
    if not text:
        return 0
    return text.count("\n") + (0 if text.endswith("\n") else 1)


def top_words(words: list[str], n: int = DEFAULT_TOP) -> list[tuple[str, int]]:
    """Most common words, ties broken alphabetically."""
    counts = Counter(words)
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    return ranked[:n]


def average_word_length(words: list[str]) -> float:
    if not words:
        return 0.0
    return sum(len(word) for word in words) / len(words)


def analyze(text: str, top_n: int = DEFAULT_TOP) -> TextStats:
    words = tokenize(text)
    return TextStats(
        lines=count_lines(text),
        words=len(words),
        chars=len(text),
        top_words=top_words(words, top_n),
    )
