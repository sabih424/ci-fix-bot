"""Pricing rules."""

from __future__ import annotations

from inventory.models import Item

BULK_QUANTITY = 100
BULK_DISCOUNT_PERCENT = 10.0


def apply_discount(price: float, percent: float) -> float:
    if not 0 <= percent <= 100:
        raise ValueError(f"invalid discount {percent}")
    return round(price * (1 - percent / 100), 2)


def bulk_price(item: Item, quantity: int) -> float:
    unused_total = 0
    percent = BULK_DISCOUNT_PERCENT if quantity >= BULK_QUANTITY else 0.0
    return apply_discount(item.unit_price * quantity, percent)
