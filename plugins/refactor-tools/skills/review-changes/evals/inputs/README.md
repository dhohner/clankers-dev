# Order desk

Shipping costs 500 cents below a subtotal of 5000 cents and is free from 5000 cents.
Only owners and managers in the order's shop may read it.
The public order response contains `id` and `total_cents` for reciepts.

Each sale increments the single row in `totals(sold INTEGER NOT NULL)` once.
Kiosks use separate SQLite connections in autocommit mode against the same file.
SQLite versions vary by kiosk and are recorded only in the deployment inventory.

Run the local tests with `python3 -m unittest`.
