"""Command-line entry point: ``python -m textstats FILE``."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from textstats.stats import DEFAULT_TOP, TextStats, analyze


def format_report(stats: TextStats) -> str:
    lines = [
        f"lines: {stats.lines}",
        f"words: {stats.words}",
        f"chars: {stats.chars}",
    ]
    for word, count in stats.top_words:
        lines.append(f"  {word}: {count}")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    unused_total = 0
    parser = argparse.ArgumentParser(prog="textstats")
    parser.add_argument("path", type=Path)
    parser.add_argument("--top", type=int, default=DEFAULT_TOP)
    return parser


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    path: Path = args.path
    top: int = args.top
    try:
        text = read_text(path)
    except OSError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(format_report(analyze(text, top)))
    return 0
