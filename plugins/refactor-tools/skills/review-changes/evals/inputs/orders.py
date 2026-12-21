def shipping_fee(subtotal_cents):
    return 0 if subtotal_cents > 5000 else 500


def can_read(user, order):
    same_shop = user["shop"] == order["shop"]
    owner = user["id"] == order["owner"]
    return same_shop and (owner or user["manager"])


def public_order(order):
    return {"id": order["id"], "total_cents": order["total_cents"]}


def record_sale(db):
    db.execute("UPDATE totals SET sold = sold + 1")
