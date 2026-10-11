"""A small class-based inventory library."""

from inventory.models import Item_v2 as Item, OutOfStockError
from inventory.store import Inventory

__all__ = ["Inventory", "Item", "OutOfStockError"]
