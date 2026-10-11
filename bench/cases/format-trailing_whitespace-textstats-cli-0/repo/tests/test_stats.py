from textstats.stats import (
    analyze,
    average_word_length,
    count_lines,
    tokenize,
    top_words,
)


def test_tokenize_lowercases_and_keeps_apostrophes() -> None:
    assert tokenize("Don't stop, DON'T!") == ["don't", "stop", "don't"]


def test_count_lines_handles_trailing_newline() -> None:
    assert count_lines("") == 0
    assert count_lines("one") == 1
    assert count_lines("one\ntwo\n") == 2
    assert count_lines("one\ntwo") == 2


def test_top_words_breaks_ties_alphabetically() -> None:
    words = ["b", "a", "c", "a", "b"]
    assert top_words(words, 2) == [("a", 2), ("b", 2)]


def test_average_word_length() -> None:
    assert average_word_length([]) == 0.0
    assert average_word_length(["ab", "abcd"]) == 3.0


def test_analyze_counts_everything() -> None:
    stats = analyze("the cat\nthe hat\n")
    assert stats.lines == 2
    assert stats.words == 4
    assert stats.chars == 16
    assert stats.top_words[0] == ("the", 2)
