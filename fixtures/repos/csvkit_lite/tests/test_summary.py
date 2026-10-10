import pytest

from csvkit_lite.reader import read_rows
from csvkit_lite.summary import numeric_column, percent_above, summarize, to_float

ROWS = read_rows("item,price\na,10\nb,20\nc,30\nd,oops\n")


def test_to_float_ignores_text() -> None:
    assert to_float("2.5") == 2.5
    assert to_float("oops") is None


def test_numeric_column_skips_non_numbers() -> None:
    assert numeric_column(ROWS, "price") == [10.0, 20.0, 30.0]


def test_summarize() -> None:
    assert summarize(ROWS, "price") == {
        "count": 3.0,
        "min": 10.0,
        "max": 30.0,
        "mean": 20.0,
        "median": 20.0,
    }


def test_summarize_rejects_empty_column() -> None:
    with pytest.raises(ValueError):
        summarize(read_rows("item,price\na,x\n"), "price")


def test_percent_above() -> None:
    assert percent_above(ROWS, "price", 15) == 66.7
    assert percent_above(ROWS, "price", 30) == 0.0
