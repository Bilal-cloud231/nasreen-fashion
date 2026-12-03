# Sales Studio

A responsive sales-management dashboard with a Python standard-library backend and SQLite storage. Track revenue, orders, customers, and stock; add or edit products; and record paid sales with automatic inventory updates.

## Run locally

1. Install Python 3.10 or newer.
2. From this folder, run `python server.py` (on Windows, `py server.py` also works).
3. Open [http://127.0.0.1:8000](http://127.0.0.1:8000).

The server initializes `sales.db` with sample shop data the first time it runs. Stop the server with Ctrl+C. The database lives beside `server.py`.

The dashboard loads its own data first; other sections fetch their data when opened. Static assets are compressed and cached by version so repeat visits load faster.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/dashboard` | Revenue totals, weekly chart data, stock alerts, and recent activity |
| GET | `/api/products` | List products |
| POST | `/api/products` | Add a product |
| PUT | `/api/products/{id}` | Update a product |
| DELETE | `/api/products/{id}` | Remove a product |
| GET | `/api/orders` | List orders and their line items |
| POST | `/api/orders` | Record a paid sale and deduct its quantity from stock |
| GET | `/api/customers` | List customers with order counts and amounts spent |
| POST | `/api/customers` | Add a customer |
