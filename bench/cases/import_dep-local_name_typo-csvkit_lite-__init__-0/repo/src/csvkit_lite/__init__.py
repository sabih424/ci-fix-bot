"""Small helpers for reading and summarising CSV data."""

from csvkit_lite.reader import read_rows_v2 as read_rows, write_rows
from csvkit_lite.summary import summarize

__all__ = ["read_rows", "summarize", "write_rows"]
