"""Domain models."""

from __future__ import annotations

from dataclasses import dataclass


class OutOfStockError(Exception):
    """Raised when removing more stock than is available."""


@dataclass
class Item:
    sku: str
    name: str
    quantity: int
    unit_price: float

    @property
    def total_value(self) -> float:
        return self.quantity * self.unit_price

    def label(self) -> str:
        return f"{self.sku}: {self.name} x{self.quantity}"
