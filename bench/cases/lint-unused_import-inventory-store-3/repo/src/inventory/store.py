"""The Inventory container."""

from __future__ import annotations

import sys
from inventory.models import Item, OutOfStockError

LOW_STOCK_THRESHOLD = 5


class Inventory:
    def __init__(self) -> None:
        self._items: dict[str, Item] = {}

    def __len__(self) -> int:
        return len(self._items)

    def add(self, item: Item) -> None:
        if item.sku in self._items:
            raise ValueError(f"duplicate sku {item.sku}")
        self._items[item.sku] = item

    def get(self, sku: str) -> Item | None:
        return self._items.get(sku)

    def remove_stock(self, sku: str, amount: int) -> int:
        item = self._require(sku)
        if amount > item.quantity:
            raise OutOfStockError(f"only {item.quantity} of {sku} left")
        item.quantity -= amount
        return item.quantity

    def restock(self, sku: str, amount: int) -> int:
        if amount <= 0:
            raise ValueError("restock amount must be positive")
        item = self._require(sku)
        item.quantity += amount
        return item.quantity

    def low_stock(self, threshold: int = LOW_STOCK_THRESHOLD) -> list[Item]:
        low = [item for item in self._items.values() if item.quantity < threshold]
        return sorted(low, key=lambda item: item.sku)

    def total_value(self) -> float:
        return round(sum(item.total_value for item in self._items.values()), 2)

    def _require(self, sku: str) -> Item:
        item = self._items.get(sku)
        if item is None:
            raise KeyError(sku)
        return item
