"""A small class-based inventory library."""

from inventory.models import Item, OutOfStockError
from inventory.store import Inventory

__all__ = ["Inventory", "Item", "OutOfStockError"]
