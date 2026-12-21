from orders import can_read, public_order


def receipt(user, order):
    if not can_read(user, order):
        raise PermissionError
    data = public_order(order)
    return f"Order {data['id']}: {data['total_cents']} cents"
