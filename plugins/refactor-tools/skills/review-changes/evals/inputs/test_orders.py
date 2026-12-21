import unittest

from orders import can_read, public_order, shipping_fee


class OrdersTest(unittest.TestCase):
    def test_shipping(self):
        self.assertEqual(shipping_fee(4999), 500)
        self.assertEqual(shipping_fee(5001), 0)

    def test_manager(self):
        order = {"shop": 1, "owner": 2}
        user = {"shop": 1, "id": 3, "manager": True}
        self.assertTrue(can_read(user, order))

    def test_public_order(self):
        order = {"id": 1, "total_cents": 250}
        self.assertEqual(public_order(order)["id"], 1)
