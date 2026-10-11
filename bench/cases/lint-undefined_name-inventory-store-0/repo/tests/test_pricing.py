import pytest

from inventory.models import Item
from inventory.pricing import apply_discount, bulk_price


def test_apply_discount() -> None:
    assert apply_discount(50.0, 10) == 45.0
    with pytest.raises(ValueError):
        apply_discount(50.0, 120)


def test_bulk_price_applies_at_threshold() -> None:
    item = Item("A1", "bolt", 0, 0.5)
    assert bulk_price(item, 99) == 49.5
    assert bulk_price(item, 100) == 45.0
