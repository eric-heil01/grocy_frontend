"""Reusable stock and attention-status semantics shared across saved-list views.

Verified against grocy/grocy@v4.5.0 upstream source (migrations/0106.sql
products_resolved, migrations/0233.sql stock_current, services/StockService.php):
- GET stock returns at most one row per active product with own stock (`amount`)
  and aggregated stock (`amount_aggregated`), omitting products with zero stock.
- GET objects/stock returns raw own-stock entries (`product_id`, `amount`).
- `no_own_stock = 1` products hold no own stock; their stock comes from active
  linked children.

Approved attention rule (expiry excluded, no Grocy missing_products override):
- Out of stock: verified stock == 0 (even when min_stock_amount is unknown or 0)
- Running low: verified stock > 0 and verified stock < configured min_stock_amount
- In stock: verified stock > 0 and verified stock >= configured min_stock_amount
- Unavailable: stock is unknown/contradictory OR positive stock has unknown minimum
- Inactive / Missing: distinct non-active Grocy product states
"""
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Literal

from app.dashboard import done_flag, rows
from app.saved_list_models import MAX_SAFE_INT

StockStatus = Literal["in_stock", "running_low", "out_of_stock", "unavailable", "inactive", "missing"]


@dataclass(frozen=True)
class ResolvedStock:
    amount: Decimal | None
    is_aggregated: bool = False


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


def _parse_optional_parent_id(product: dict) -> tuple[int | None, bool]:
    """Return (parent_id, valid). Blank/None/0 means no parent; malformed returns (None, False)."""
    if "parent_product_id" not in product:
        return None, True
    raw = product["parent_product_id"]
    if raw is None or raw == "" or raw == 0 or raw == "0":
        return None, True
    if isinstance(raw, bool):
        return None, False
    parsed = _safe_id(raw)
    return (parsed, True) if parsed is not None else (None, False)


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
) -> tuple[StockStatus, bool | None]:
    if product_status == "missing":
        return "missing", None
    if product_status == "inactive":
        return "inactive", None
    if (
        product_status != "active"
        or current_stock is None
        or not current_stock.is_finite()
        or current_stock < 0
    ):
        return "unavailable", None
    # Verified zero stock establishes out-of-stock even when minimum is unknown or 0.
    if current_stock == 0:
        return "out_of_stock", True
    if (
        min_stock_amount is None
        or not min_stock_amount.is_finite()
        or min_stock_amount < 0
    ):
        return "unavailable", None
    if current_stock < min_stock_amount:
        return "running_low", True
    return "in_stock", False


@dataclass(frozen=True)
class _StockRow:
    own_amount: Decimal | None
    aggregated_amount: Decimal | None
    is_aggregated_flag: bool | None


def resolve_product_stock_totals(
    raw_stock,
    raw_entries,
    products_by_id: dict[int, dict],
) -> dict[int, ResolvedStock]:
    """Reconcile GET stock and GET objects/stock with exact Decimal arithmetic.

    Raises ValueError only when a bulk response container itself is structurally
    invalid (causing all products to degrade to unavailable). Per-product
    contradictions, duplicate aggregate rows, cyclic/invalid parent links, and
    cross-unit aggregations are isolated to affected products.
    """
    stock_rows = rows(raw_stock)
    entry_rows = rows(raw_entries)

    # Parse raw own-stock entries from objects/stock. Any corrupt entry row
    # invalidates completeness of the own-stock snapshot.
    own_entry_totals: dict[int, Decimal] = {}
    for entry in entry_rows:
        pid = _safe_id(entry.get("product_id"))
        amount = parse_nonnegative_decimal(entry.get("amount"))
        if pid is None or amount is None:
            raise ValueError("Invalid stock entry record")
        own_entry_totals[pid] = own_entry_totals.get(pid, Decimal(0)) + amount

    # Parse GET stock aggregate rows; detect duplicates and malformed fields per product.
    stock_by_product: dict[int, _StockRow] = {}
    ambiguous_stock_products: set[int] = set()
    for row in stock_rows:
        pid = _safe_id(row.get("product_id"))
        if pid is None:
            raise ValueError("Invalid stock product identifier")
        if pid in stock_by_product or pid in ambiguous_stock_products:
            ambiguous_stock_products.add(pid)
            stock_by_product.pop(pid, None)
            continue

        own_amount: Decimal | None = None
        if "amount" in row:
            own_amount = parse_nonnegative_decimal(row["amount"])
            if own_amount is None:
                ambiguous_stock_products.add(pid)
                continue

        aggregated_amount: Decimal | None = None
        if "amount_aggregated" in row:
            aggregated_amount = parse_nonnegative_decimal(row["amount_aggregated"])
            if aggregated_amount is None:
                ambiguous_stock_products.add(pid)
                continue

        is_agg_flag: bool | None = None
        if "is_aggregated_amount" in row and row["is_aggregated_amount"] is not None:
            try:
                is_agg_flag = done_flag(row["is_aggregated_amount"])
            except ValueError:
                ambiguous_stock_products.add(pid)
                continue

        stock_by_product[pid] = _StockRow(
            own_amount=own_amount,
            aggregated_amount=aggregated_amount,
            is_aggregated_flag=is_agg_flag,
        )

    # Build and validate parent-child relationships.
    parent_of: dict[int, int | None] = {}
    children_of: dict[int, list[int]] = {}
    invalid_hierarchy: set[int] = set()
    active_flag: dict[int, bool] = {}
    no_own_stock_flag: dict[int, bool] = {}

    for pid, product in products_by_id.items():
        flags_valid = True
        try:
            active_flag[pid] = done_flag(product.get("active", 1))
            no_own_stock_flag[pid] = done_flag(product.get("no_own_stock", 0))
        except ValueError:
            invalid_hierarchy.add(pid)
            flags_valid = False

        parent_id, valid_parent = _parse_optional_parent_id(product)
        if not valid_parent:
            invalid_hierarchy.add(pid)
            continue
        if parent_id is not None:
            if parent_id == pid or parent_id not in products_by_id:
                invalid_hierarchy.add(pid)
                if parent_id in products_by_id:
                    invalid_hierarchy.add(parent_id)
                continue
            parent_of[pid] = parent_id
            children_of.setdefault(parent_id, []).append(pid)
            if not flags_valid:
                invalid_hierarchy.add(parent_id)
        else:
            parent_of[pid] = None

    # Detect cycles across the parent graph and mark all members of any cycle
    # (and nodes pointing into a cycle) as invalid.
    for start in products_by_id:
        visited: list[int] = []
        seen: set[int] = set()
        curr: int | None = start
        while curr is not None:
            if curr in seen:
                invalid_hierarchy.update(visited)
                break
            seen.add(curr)
            visited.append(curr)
            curr = parent_of.get(curr)

    # First reconcile strictly OWN stock for every product.
    reconciled_own: dict[int, Decimal | None] = {}
    for pid in products_by_id:
        if pid in invalid_hierarchy or pid in ambiguous_stock_products:
            reconciled_own[pid] = None
            continue
        entry_own = own_entry_totals.get(pid, Decimal(0))
        if no_own_stock_flag.get(pid, False) and entry_own > 0:
            reconciled_own[pid] = None
            continue
        srow = stock_by_product.get(pid)
        if srow is not None and srow.own_amount is not None:
            if srow.own_amount != entry_own:
                reconciled_own[pid] = None
                continue
            if no_own_stock_flag.get(pid, False) and srow.own_amount > 0:
                reconciled_own[pid] = None
                continue
        reconciled_own[pid] = entry_own

    # Resolve final stock (own or verified linked aggregate) per product.
    results: dict[int, ResolvedStock] = {}
    for pid, product in products_by_id.items():
        if pid in invalid_hierarchy or pid in ambiguous_stock_products or not active_flag.get(pid, False):
            results[pid] = ResolvedStock(None, False)
            continue

        own = reconciled_own.get(pid)
        if own is None:
            results[pid] = ResolvedStock(None, False)
            continue

        direct_children = children_of.get(pid, [])
        linked = bool(direct_children) or no_own_stock_flag.get(pid, False)
        srow = stock_by_product.get(pid)

        if not linked:
            # Non-linked product: own stock and aggregated stock must match.
            if srow is None:
                if own > 0:
                    # objects/stock reports positive stock, but GET stock omitted it.
                    results[pid] = ResolvedStock(None, False)
                else:
                    results[pid] = ResolvedStock(Decimal(0), False)
            else:
                if srow.is_aggregated_flag is True:
                    results[pid] = ResolvedStock(None, False)
                elif srow.aggregated_amount is not None and srow.aggregated_amount != own:
                    results[pid] = ResolvedStock(None, False)
                elif srow.own_amount is None and srow.aggregated_amount is None and own == 0:
                    # GET stock claims product is in stock, yet objects/stock has zero entries.
                    results[pid] = ResolvedStock(None, False)
                else:
                    results[pid] = ResolvedStock(own, False)
            continue

        # Linked parent product (has children or no_own_stock == 1).
        # Collect unique active descendants, counting each node's own stock at most once.
        subtree_ids, subtree_valid = _collect_active_subtree(
            pid, children_of, active_flag, invalid_hierarchy
        )
        if not subtree_valid:
            results[pid] = ResolvedStock(None, False)
            continue

        parent_unit = _safe_id(product.get("qu_id_stock"))
        if parent_unit is None:
            results[pid] = ResolvedStock(None, False)
            continue

        own_sum = Decimal(0)
        child_stock_present = False
        compatible = True
        for node_id in subtree_ids:
            node_own = reconciled_own.get(node_id)
            if node_own is None:
                compatible = False
                break
            if node_id != pid and node_own > 0:
                child_stock_present = True
                if _safe_id(products_by_id[node_id].get("qu_id_stock")) != parent_unit:
                    # Cross-unit aggregation without a verified conversion cannot be inferred.
                    compatible = False
                    break
            own_sum += node_own

        if not compatible:
            results[pid] = ResolvedStock(None, False)
            continue

        is_agg = child_stock_present or no_own_stock_flag.get(pid, False)
        if srow is not None:
            if srow.aggregated_amount is not None:
                # Reconcile native Grocy aggregate with deduplicated same-unit own-stock sum.
                if srow.aggregated_amount != own_sum:
                    results[pid] = ResolvedStock(None, False)
                else:
                    results[pid] = ResolvedStock(srow.aggregated_amount, is_agg or bool(srow.is_aggregated_flag))
            elif own_sum == 0:
                # GET stock lists parent as stocked, yet neither parent nor active descendants have own stock.
                results[pid] = ResolvedStock(None, False)
            else:
                results[pid] = ResolvedStock(own_sum, is_agg or bool(srow.is_aggregated_flag))
        else:
            # Parent absent from GET stock: only zero if neither parent nor active descendants
            # have stock, or (for minimal own-stock fixtures omitting parent aggregate rows)
            # when parent has 0 own stock and every stocked active descendant appears in GET stock.
            if own > 0:
                results[pid] = ResolvedStock(None, False)
            elif own_sum == 0:
                results[pid] = ResolvedStock(Decimal(0), is_agg)
            else:
                native_agg_present = any(
                    r.aggregated_amount is not None for r in stock_by_product.values()
                )
                all_stocked_children_present = all(
                    node_id in stock_by_product
                    for node_id in subtree_ids
                    if node_id != pid and (reconciled_own.get(node_id) or Decimal(0)) > 0
                )
                if native_agg_present or not all_stocked_children_present:
                    results[pid] = ResolvedStock(None, False)
                else:
                    results[pid] = ResolvedStock(own_sum, is_agg)

    return results


def _collect_active_subtree(
    root_id: int,
    children_of: dict[int, list[int]],
    active_flag: dict[int, bool],
    invalid_hierarchy: set[int],
) -> tuple[list[int], bool]:
    visited: set[int] = {root_id}
    ordered: list[int] = [root_id]
    stack = list(children_of.get(root_id, ()))
    while stack:
        child_id = stack.pop()
        if child_id in invalid_hierarchy:
            return [], False
        if child_id in visited:
            return [], False
        visited.add(child_id)
        if not active_flag.get(child_id, False):
            # Inactive children do not contribute stock in Grocy's products_resolved view.
            continue
        ordered.append(child_id)
        stack.extend(children_of.get(child_id, ()))
    return ordered, True
