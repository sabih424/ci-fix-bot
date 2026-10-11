from pathlib import Path

import pytest

from textstats.cli import main


def test_main_prints_report(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sample = tmp_path / "sample.txt"
    sample.write_text("red fish\nblue fish\n", encoding="utf-8")
    assert main([str(sample), "--top", "1"]) == 0
    out = capsys.readouterr().out
    assert "lines: 2" in out
    assert "words: 4" in out
    assert "  fish: 2" in out


def test_main_reports_missing_file(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main([str(tmp_path / "missing.txt")]) == 1
    assert "error:" in capsys.readouterr().err
