import pytest

from inventory.models import Item, OutOfStockError
from inventory.store import Inventory


def make_inventory() -> Inventory:
    inv = Inventory()
    inv.add(Item("A1", "bolt", 10, 0.25))
    inv.add(Item("B2", "nut", 3, 0.10))
    inv.add(Item("C3", "gear", 5, 4.00))
    return inv


def test_add_rejects_duplicates() -> None:
    inv = make_inventory()
    with pytest.raises(ValueError):
        inv.add(Item("A1", "bolt", 1, 0.25))
    assert len(inv) == 3


def test_remove_stock() -> None:
    inv = make_inventory()
    assert inv.remove_stock("A1", 4) == 6
    assert inv.remove_stock("A1", 6) == 0
    with pytest.raises(OutOfStockError):
        inv.remove_stock("A1", 1)


def test_restock() -> None:
    inv = make_inventory()
    assert inv.restock("B2", 2) == 5
    with pytest.raises(ValueError):
        inv.restock("B2", 0)


def test_low_stock_is_strictly_below_threshold() -> None:
    inv = make_inventory()
    assert [item.sku for item in inv.low_stock()] == ["B2"]


def test_total_value() -> None:
    assert make_inventory().total_value() == 22.8
