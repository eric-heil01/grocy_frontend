"""Reusable stock and attention-status semantics shared across saved-list views.

Approved attention rule (Phase 9F1/9F2C):
- Out of stock: current_stock == 0 (including products with min_stock_amount == 0)
- Running low: 0 < current_stock < min_stock_amount (or Grocy volatile missing_products)
- In stock: current_stock > 0 and current_stock >= min_stock_amount
- Unavailable: stock or minimum is unknown/unreliable (never inferred as zero)
- Inactive / Missing: distinct non-active Grocy product states
Expiry tracking is intentionally excluded.
"""
from collections import deque
from decimal import Decimal, InvalidOperation
from typing import Literal

from app.dashboard import done_flag, rows
from app.saved_list_models import MAX_SAFE_INT

StockStatus = Literal["in_stock", "running_low", "out_of_stock", "unavailable", "inactive", "missing"]


def parse_nonnegative_decimal(value) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    text = str(value).strip()
    if not text or len(text) > 64:
        return None
    try:
        number = Decimal(text)
    except InvalidOperation:
        return None
    if not number.is_finite() or number < 0:
        return None
    return number


def _safe_id(value) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if 1 <= value <= MAX_SAFE_INT else None
    if isinstance(value, str):
        stripped = value.strip()
        if stripped.isascii() and stripped.isdigit():
            parsed = int(stripped)
            return parsed if 1 <= parsed <= MAX_SAFE_INT else None
    return None


def stock_enabled_in_config(config) -> bool:
    if not isinstance(config, dict):
        return False
    values: list[bool] = []
    for key in ("FEATURE_FLAG_STOCK", "GROCY_FEATURE_FLAG_STOCK"):
        if key in config:
            try:
                values.append(done_flag(config[key]))
            except ValueError:
                return False
    if not values or any(value != values[0] for value in values):
        return False
    return values[0]


def classify_stock_status(
    *,
    product_status: str,
    current_stock: Decimal | None,
    min_stock_amount: Decimal | None,
    running_low_hint: bool | None = None,
) -> tuple[StockStatus, bool | None]:
    if product_status == "missing":
        return "missing", None
    if product_status == "inactive":
        return "inactive", None
    if (
        product_status != "active"
        or current_stock is None
        or min_stock_amount is None
        or not current_stock.is_finite()
        or not min_stock_amount.is_finite()
        or current_stock < 0
        or min_stock_amount < 0
    ):
        return "unavailable", None
    if current_stock == 0:
        return "out_of_stock", True
    if current_stock < min_stock_amount or running_low_hint is True:
        return "running_low", True
    return "in_stock", False


def _descendant_ids(root_id: int, children_by_parent: dict[int, list[int]]) -> list[int]:
    visited: set[int] = {root_id}
    ordered: list[int] = []
    queue = deque(children_by_parent.get(root_id, ()))
    while queue:
        child = queue.popleft()
        if child in visited:
            continue
        visited.add(child)
        ordered.append(child)
        queue.extend(children_by_parent.get(child, ()))
    return ordered


def resolve_product_stock_totals(
    raw_stock,
    raw_entries,
    raw_volatile,
    products_by_id: dict[int, dict],
) -> tuple[dict[int, Decimal | None], set[int]]:
    """Compute authoritative stock totals from bulk Grocy stock reads.

    Raises ValueError if the bulk responses are structurally invalid so callers
    mark stock as unavailable instead of inferring zero.
    """
    stock_rows = rows(raw_stock)
    entry_rows = rows(raw_entries)
    if not isinstance(raw_volatile, dict):
        raise ValueError("Invalid stock/volatile payload")
    missing_rows = rows(raw_volatile.get("missing_products"))

    missing_ids: set[int] = set()
    for row in missing_rows:
        pid = _safe_id(row.get("id"))
        if pid is None:
            raise ValueError("Invalid missing product identifier")
        missing_ids.add(pid)

    stock_by_product: dict[int, tuple[Decimal | None, Decimal | None]] = {}
    for row in stock_rows:
        pid = _safe_id(row.get("product_id"))
        if pid is None:
            raise ValueError("Invalid stock product identifier")
        amount = parse_nonnegative_decimal(row.get("amount")) if "amount" in row else None
        aggregated = (
            parse_nonnegative_decimal(row.get("amount_aggregated"))
            if "amount_aggregated" in row
            else None
        )
        stock_by_product[pid] = (amount, aggregated)

    own_entry_totals: dict[int, Decimal] = {}
    for entry in entry_rows:
        pid = _safe_id(entry.get("product_id"))
        amount = parse_nonnegative_decimal(entry.get("amount"))
        if pid is None or amount is None:
            raise ValueError("Invalid stock entry record")
        own_entry_totals[pid] = own_entry_totals.get(pid, Decimal(0)) + amount

    children_by_parent: dict[int, list[int]] = {}
    for pid, product in products_by_id.items():
        parent_id = _safe_id(product.get("parent_product_id"))
        if parent_id is not None and parent_id != pid:
            children_by_parent.setdefault(parent_id, []).append(pid)

    totals: dict[int, Decimal | None] = {}
    for pid, product in products_by_id.items():
        try:
            no_own_stock = done_flag(product.get("no_own_stock", 0))
        except ValueError:
            totals[pid] = None
            continue

        descendants = _descendant_ids(pid, children_by_parent)
        linked = bool(descendants) or no_own_stock
        stock_info = stock_by_product.get(pid)

        if stock_info is not None:
            amount, aggregated = stock_info
            if aggregated is not None:
                totals[pid] = aggregated
            elif not linked:
                if amount is not None:
                    totals[pid] = amount
                elif pid in own_entry_totals:
                    totals[pid] = own_entry_totals[pid]
                else:
                    totals[pid] = None
            else:
                totals[pid] = _sum_compatible_descendants(
                    pid, descendants, products_by_id, own_entry_totals, stock_by_product
                )
        else:
            if pid in own_entry_totals:
                # Contradictory bulk stock views: never guess.
                totals[pid] = None
            elif not linked:
                totals[pid] = Decimal(0)
            else:
                any_descendant_stocked = any(
                    d in stock_by_product or d in own_entry_totals for d in descendants
                )
                if not any_descendant_stocked:
                    totals[pid] = Decimal(0)
                else:
                    totals[pid] = _sum_compatible_descendants(
                        pid, descendants, products_by_id, own_entry_totals, stock_by_product
                    )

    return totals, missing_ids


def _sum_compatible_descendants(
    parent_id: int,
    descendants: list[int],
    products_by_id: dict[int, dict],
    own_entry_totals: dict[int, Decimal],
    stock_by_product: dict[int, tuple[Decimal | None, Decimal | None]],
) -> Decimal | None:
    parent_unit = _safe_id(products_by_id[parent_id].get("qu_id_stock"))
    if parent_unit is None:
        return None
    total = own_entry_totals.get(parent_id, Decimal(0))
    for child_id in descendants:
        child = products_by_id.get(child_id)
        if child is None:
            return None
        if child_id not in stock_by_product and child_id not in own_entry_totals:
            continue
        if _safe_id(child.get("qu_id_stock")) != parent_unit:
            # Cross-unit sub-product aggregation requires Grocy's amount_aggregated.
            return None
        if child_id in own_entry_totals:
            total += own_entry_totals[child_id]
        else:
            amount, aggregated = stock_by_product[child_id]
            child_amount = aggregated if aggregated is not None else amount
            if child_amount is None:
                return None
            total += child_amount
    return total
