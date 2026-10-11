from csvkit_lite.reader import column, filter_rows, read_rows, write_rows

SAMPLE = "name,score\nana,90\nbo,75\ncy,n/a\n"


def test_read_rows_returns_dicts() -> None:
    rows = read_rows(SAMPLE)
    assert len(rows) == 3
    assert rows[0] == {"name": "ana", "score": "90"}


def test_column_and_filter() -> None:
    rows = read_rows(SAMPLE)
    assert column(rows, "name") == ["ana", "bo", "cy"]
    assert filter_rows(rows, "name", lambda v: v.startswith("b")) == [
        {"name": "bo", "score": "75"}
    ]


def test_write_rows_round_trips() -> None:
    assert write_rows(read_rows(SAMPLE)) == SAMPLE
    assert write_rows([]) == ""
