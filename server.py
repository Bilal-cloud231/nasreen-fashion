from __future__ import annotations

import base64
import binascii
import json
import gzip
import logging
import math
import mimetypes
import os
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from urllib.error import HTTPError, URLError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode, urlparse
from urllib.request import Request as URLRequest, urlopen


ROOT = Path(__file__).resolve().parent
DATABASE = ROOT / "sales.db"
HOST = "127.0.0.1"
PORT = 8000

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


def connect() -> sqlite3.Connection:
    connection = sqlite3.connect(DATABASE)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize_database() -> None:
    with connect() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                price REAL NOT NULL CHECK (price >= 0),
                stock INTEGER NOT NULL CHECK (stock >= 0),
                sku TEXT NOT NULL UNIQUE,
                image TEXT NOT NULL DEFAULT '📦',
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS customers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                location TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                customer_id INTEGER NOT NULL REFERENCES customers(id),
                total REAL NOT NULL CHECK (total >= 0),
                status TEXT NOT NULL CHECK (status IN ('Paid', 'Pending', 'Shipped')),
                payment_method TEXT NOT NULL DEFAULT 'not_specified'
                    CHECK (payment_method IN ('cash_on_delivery', 'in_person', 'not_specified')),
                items TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """
        )
        order_columns = {row["name"] for row in db.execute("PRAGMA table_info(orders)")}
        if "payment_method" not in order_columns:
            db.execute(
                """ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'not_specified'
                   CHECK (payment_method IN ('cash_on_delivery', 'in_person', 'not_specified'))"""
            )
        existing_data = db.execute(
            "SELECT EXISTS(SELECT 1 FROM products) OR EXISTS(SELECT 1 FROM customers) OR EXISTS(SELECT 1 FROM orders)"
        ).fetchone()[0]
        if existing_data:
            return

        now = datetime.now(timezone.utc)
        products = [
            ("Studio Headphones", "Electronics", 129.00, 42, "EL-001", "🎧"),
            ("Everyday Backpack", "Accessories", 68.00, 8, "AC-014", "🎒"),
            ("Ceramic Pour-over Set", "Home & living", 54.00, 24, "HM-008", "☕"),
            ("Wireless Desk Lamp", "Electronics", 89.00, 3, "EL-023", "💡"),
            ("Minimalist Water Bottle", "Accessories", 32.00, 67, "AC-031", "🧴"),
            ("Linen Throw Blanket", "Home & living", 76.00, 15, "HM-019", "🧶"),
            ("Portable Bluetooth Speaker", "Electronics", 99.00, 31, "EL-017", "🔊"),
            ("Leather Card Holder", "Accessories", 45.00, 2, "AC-007", "👛"),
        ]
        customers = [
            ("Olivia Rhye", "olivia@example.com", "New York"),
            ("Phoenix Baker", "phoenix@example.com", "Los Angeles"),
            ("Lana Steiner", "lana@example.com", "Chicago"),
            ("Demi Wilkinson", "demi@example.com", "Austin"),
            ("Candice Wu", "candice@example.com", "Seattle"),
            ("Natali Craig", "natali@example.com", "Portland"),
        ]
        db.executemany(
            "INSERT INTO products (name, category, price, stock, sku, image, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [(*product, now.isoformat()) for product in products],
        )
        db.executemany(
            "INSERT INTO customers (name, email, location, created_at) VALUES (?, ?, ?, ?)",
            [(*customer, now.isoformat()) for customer in customers],
        )
        sample_orders = [
            (1, 197.00, "Paid", [{"name": "Studio Headphones", "quantity": 1}, {"name": "Everyday Backpack", "quantity": 1}], 0),
            (2, 129.00, "Shipped", [{"name": "Studio Headphones", "quantity": 1}], 1),
            (3, 163.00, "Paid", [{"name": "Ceramic Pour-over Set", "quantity": 1}, {"name": "Linen Throw Blanket", "quantity": 1}, {"name": "Minimalist Water Bottle", "quantity": 1}], 2),
            (4, 99.00, "Pending", [{"name": "Portable Bluetooth Speaker", "quantity": 1}], 3),
            (5, 121.00, "Paid", [{"name": "Wireless Desk Lamp", "quantity": 1}, {"name": "Minimalist Water Bottle", "quantity": 1}], 5),
            (6, 198.00, "Paid", [{"name": "Portable Bluetooth Speaker", "quantity": 2}], 8),
            (1, 54.00, "Paid", [{"name": "Ceramic Pour-over Set", "quantity": 1}], 12),
            (2, 121.00, "Shipped", [{"name": "Wireless Desk Lamp", "quantity": 1}, {"name": "Minimalist Water Bottle", "quantity": 1}], 17),
            (3, 76.00, "Paid", [{"name": "Linen Throw Blanket", "quantity": 1}], 23),
            (5, 45.00, "Paid", [{"name": "Leather Card Holder", "quantity": 1}], 29),
        ]
        db.executemany(
            "INSERT INTO orders (customer_id, total, status, items, created_at) VALUES (?, ?, ?, ?, ?)",
            [
                (customer_id, total, status, json.dumps(items), (now - timedelta(days=days)).isoformat())
                for customer_id, total, status, items, days in sample_orders
            ],
        )


def serialize(row: sqlite3.Row) -> dict:
    result = dict(row)
    if "items" in result:
        result["items"] = json.loads(result["items"])
    return result


def supabase_auth_settings() -> tuple[str, str] | None:
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_ANON_KEY")
    if not url or not key:
        return None
    return url.rstrip("/"), key


def supabase_auth_request(
    url: str,
    key: str,
    endpoint: str,
    method: str,
    payload: dict | None = None,
    access_token: str | None = None,
) -> dict:
    headers = {"apikey": key, "Content-Type": "application/json"}
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    request = URLRequest(
        f"{url}/auth/v1/{endpoint}",
        data=json.dumps(payload).encode("utf-8") if payload is not None else None,
        headers=headers,
        method=method,
    )
    with urlopen(request, timeout=10) as response:
        body = response.read()
    return json.loads(body) if body else {}


class CustomerAuthError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def customer_email(value: object) -> str:
    email = str(value or "").strip().lower()
    if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise ValueError("Enter a valid email address.")
    return email


def customer_password(value: object) -> str:
    if not isinstance(value, str) or len(value) < 8 or len(value) > 72:
        raise ValueError("Choose a password between 8 and 72 characters.")
    return value


def customer_session(result: dict) -> dict:
    access_token = result.get("access_token")
    refresh_token = result.get("refresh_token")
    try:
        expires_in = float(result.get("expires_in", 0))
    except (TypeError, ValueError, OverflowError) as error:
        raise CustomerAuthError(502, "Supabase returned an invalid session duration.") from error
    if not isinstance(access_token, str) or not access_token or not isinstance(refresh_token, str) or not refresh_token:
        raise CustomerAuthError(502, "Supabase did not return a complete customer session.")
    if not math.isfinite(expires_in) or expires_in <= 0:
        raise CustomerAuthError(502, "Supabase returned an invalid session duration.")
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expires_in": expires_in,
    }


def customer_redirect_endpoint(endpoint: str) -> str:
    redirect_url = os.environ.get("CUSTOMER_REDIRECT_URL")
    return f"{endpoint}?{urlencode({'redirect_to': redirect_url})}" if redirect_url else endpoint


def authenticated_customer_email(auth: tuple[str, str] | None, access_token: str) -> str:
    if not auth:
        raise CustomerAuthError(503, "Customer accounts require Supabase Auth configuration.")
    if not access_token:
        raise CustomerAuthError(401, "Please sign in to continue.")
    try:
        user = supabase_auth_request(auth[0], auth[1], "user", "GET", access_token=access_token)
    except HTTPError as error:
        if error.code in (401, 403):
            raise CustomerAuthError(401, "Your saved sign-in has expired. Please sign in again.") from error
        logging.warning("Supabase customer verification returned status %s", error.code)
        raise CustomerAuthError(502, "Customer authentication could not be reached.") from error
    except (URLError, TimeoutError, json.JSONDecodeError) as error:
        logging.exception("Customer authentication request failed")
        raise CustomerAuthError(502, "Customer authentication could not be reached.") from error
    email = str(user.get("email") or "").strip().lower()
    if not user.get("email_confirmed_at") or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise CustomerAuthError(403, "Verify your email address before continuing.")
    return email


class SalesHandler(BaseHTTPRequestHandler):
    def send_body(self, body: bytes, content_type: str, status: int = 200, cache_control: str = "no-store") -> None:
        compress_body = "gzip" in self.headers.get("Accept-Encoding", "").lower() and len(body) >= 512
        if compress_body:
            body = gzip.compress(body, mtime=0)
        self.send_response(status)
        if compress_body:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache_control)
        self.send_header("Vary", "Accept-Encoding")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, value: object, status: int = 200) -> None:
        body = json.dumps(value, separators=(",", ":")).encode("utf-8")
        self.send_body(body, "application/json; charset=utf-8", status)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length > 5_000_000:
            raise ValueError("Request body is too large.")
        payload = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(payload, dict):
            raise ValueError("Expected a JSON object.")
        return payload

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        try:
            if path == "/api/customer/orders":
                auth = supabase_auth_settings()
                access_token = re.sub(r"^Bearer\s+", "", self.headers.get("Authorization", ""), flags=re.IGNORECASE)
                try:
                    email = authenticated_customer_email(auth, access_token)
                except CustomerAuthError as error:
                    self.send_json({"error": str(error)}, error.status)
                    return
                with connect() as db:
                    rows = db.execute(
                        """SELECT o.id, o.total, o.status, o.payment_method, o.items, o.created_at
                           FROM orders o JOIN customers c ON c.id = o.customer_id
                           WHERE lower(c.email) = ? ORDER BY o.created_at DESC""",
                        (email,),
                    ).fetchall()
                self.send_json({"email": email, "orders": [serialize(row) for row in rows]})
                return
            if path == "/api/storefront/products":
                auth = supabase_auth_settings()
                access_token = re.sub(r"^Bearer\s+", "", self.headers.get("Authorization", ""), flags=re.IGNORECASE)
                try:
                    authenticated_customer_email(auth, access_token)
                except CustomerAuthError as error:
                    self.send_json({"error": str(error)}, error.status)
                    return
                with connect() as db:
                    rows = db.execute(
                        """SELECT id, name, category, price, stock, sku, image
                           FROM products WHERE stock > 0 ORDER BY name"""
                    ).fetchall()
                self.send_json([dict(row) for row in rows])
                return
            with connect() as db:
                if path == "/api/dashboard":
                    orders = db.execute(
                        "SELECT total, status, created_at FROM orders ORDER BY created_at"
                    ).fetchall()
                    products = db.execute(
                        "SELECT id, name, category, price, stock, sku, image FROM products ORDER BY name"
                    ).fetchall()
                    customers = db.execute("SELECT COUNT(*) FROM customers").fetchone()[0]
                    now = datetime.now(timezone.utc)
                    daily = [(now.date() - timedelta(days=offset)) for offset in range(6, -1, -1)]
                    revenue_by_day = {day.isoformat(): 0 for day in daily}
                    for order in orders:
                        if order["status"] != "Pending":
                            day = datetime.fromisoformat(order["created_at"]).date().isoformat()
                            if day in revenue_by_day:
                                revenue_by_day[day] += order["total"]
                    recent_orders = db.execute(
                        """SELECT o.id, o.total, o.status, o.payment_method, o.created_at, c.name AS customer,
                           o.items FROM orders o JOIN customers c ON c.id = o.customer_id
                           ORDER BY o.created_at DESC LIMIT 5"""
                    ).fetchall()
                    self.send_json({
                        "revenue": round(sum(o["total"] for o in orders if o["status"] != "Pending"), 2),
                        "orderCount": len(orders),
                        "customerCount": customers,
                        "productCount": len(products),
                        "lowStockCount": sum(1 for p in products if p["stock"] <= 10),
                        "weeklyRevenue": [{"date": day, "revenue": round(revenue_by_day[day], 2)} for day in revenue_by_day],
                        "recentOrders": [serialize(row) for row in recent_orders],
                        "topProducts": [dict(row) for row in sorted(products, key=lambda p: p["price"] * p["stock"], reverse=True)[:4]],
                    })
                elif path == "/api/products":
                    self.send_json([dict(row) for row in db.execute("SELECT * FROM products ORDER BY id DESC")])
                elif path == "/api/orders":
                    rows = db.execute(
                        """SELECT o.id, o.total, o.status, o.payment_method, o.created_at, o.items,
                           c.name AS customer, c.email FROM orders o
                           JOIN customers c ON c.id = o.customer_id ORDER BY o.created_at DESC"""
                    ).fetchall()
                    self.send_json([serialize(row) for row in rows])
                elif path == "/api/customers":
                    rows = db.execute(
                        """SELECT c.id, c.name, c.email, c.location, c.created_at,
                           COUNT(o.id) AS orders, COALESCE(SUM(CASE WHEN o.status != 'Pending' THEN o.total ELSE 0 END), 0) AS spent
                           FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
                           GROUP BY c.id ORDER BY c.name"""
                    ).fetchall()
                    self.send_json([dict(row) for row in rows])
                elif path.startswith("/api/"):
                    self.send_json({"error": "API endpoint not found."}, 404)
                else:
                    self.serve_static(path)
        except (sqlite3.Error, OSError):
            logging.exception("Request failed for %s", path)
            self.send_json({"error": "A database or server error occurred."}, 500)

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            payload = self.read_json()
            if path in {"/api/customer/auth/signup", "/api/customer/auth/login"}:
                email = customer_email(payload.get("email"))
                password = customer_password(payload.get("password"))
                auth = supabase_auth_settings()
                if not auth:
                    self.send_json({"error": "Customer accounts require Supabase Auth configuration."}, 503)
                    return
                endpoint = (
                    customer_redirect_endpoint("signup")
                    if path == "/api/customer/auth/signup"
                    else "token?grant_type=password"
                )
                try:
                    result = supabase_auth_request(
                        auth[0],
                        auth[1],
                        endpoint,
                        "POST",
                        payload={"email": email, "password": password},
                    )
                except HTTPError as error:
                    if error.code == 429:
                        self.send_json({"error": "Too many account requests. Please wait and try again."}, 429)
                    elif path.endswith("/login"):
                        self.send_json(
                            {"error": "The email or password is incorrect. Confirm your email if you just created an account."},
                            401,
                        )
                    else:
                        self.send_json(
                            {"error": "The account could not be created. If this email is already registered, sign in or reset its password."},
                            400,
                        )
                    return
                except (URLError, TimeoutError, json.JSONDecodeError):
                    logging.exception("Customer password authentication request failed")
                    self.send_json({"error": "Customer authentication could not be reached."}, 502)
                    return
                if path == "/api/customer/auth/signup" and not result.get("access_token"):
                    self.send_json(
                        {"message": "Check your email to confirm your account, then sign in with your password."}
                    )
                    return
                self.send_json({"session": customer_session(result)}, 201 if path.endswith("/signup") else 200)
            elif path == "/api/customer/auth/refresh":
                refresh_token = payload.get("refresh_token")
                if not isinstance(refresh_token, str) or not 16 <= len(refresh_token) <= 4096:
                    raise ValueError("The customer session is invalid. Please sign in again.")
                auth = supabase_auth_settings()
                if not auth:
                    self.send_json({"error": "Customer accounts require Supabase Auth configuration."}, 503)
                    return
                try:
                    result = supabase_auth_request(
                        auth[0],
                        auth[1],
                        "token?grant_type=refresh_token",
                        "POST",
                        payload={"refresh_token": refresh_token},
                    )
                except HTTPError as error:
                    self.send_json(
                        {"error": "Your saved sign-in has expired. Please sign in again."},
                        401 if error.code in (400, 401) else 502,
                    )
                    return
                except (URLError, TimeoutError, json.JSONDecodeError):
                    logging.exception("Customer session refresh failed")
                    self.send_json({"error": "Customer authentication could not be reached."}, 502)
                    return
                self.send_json({"session": customer_session(result)})
            elif path == "/api/customer/auth/recover":
                email = customer_email(payload.get("email"))
                auth = supabase_auth_settings()
                if not auth:
                    self.send_json({"error": "Customer accounts require Supabase Auth configuration."}, 503)
                    return
                try:
                    supabase_auth_request(
                        auth[0],
                        auth[1],
                        customer_redirect_endpoint("recover"),
                        "POST",
                        payload={"email": email},
                    )
                except HTTPError as error:
                    self.send_json(
                        {"error": "Too many reset requests. Please wait and try again."}
                        if error.code == 429
                        else {"error": "A password reset email could not be sent. Check the email setup and try again."},
                        429 if error.code == 429 else 502,
                    )
                    return
                except (URLError, TimeoutError, json.JSONDecodeError):
                    logging.exception("Customer password reset request failed")
                    self.send_json({"error": "A password reset email could not be sent. Please try again."}, 502)
                    return
                self.send_json(
                    {"message": "If an account exists for this email, password reset instructions have been sent."}
                )
            elif path == "/api/customer/auth/password":
                password = customer_password(payload.get("password"))
                access_token = re.sub(r"^Bearer\s+", "", self.headers.get("Authorization", ""), flags=re.IGNORECASE)
                if not access_token:
                    self.send_json({"error": "Open the password reset link from your email first."}, 401)
                    return
                auth = supabase_auth_settings()
                if not auth:
                    self.send_json({"error": "Customer accounts require Supabase Auth configuration."}, 503)
                    return
                try:
                    supabase_auth_request(
                        auth[0],
                        auth[1],
                        "user",
                        "PATCH",
                        payload={"password": password},
                        access_token=access_token,
                    )
                except HTTPError as error:
                    self.send_json(
                        {"error": "The reset link has expired. Request a new password reset email."},
                        401 if error.code in (401, 403) else 502,
                    )
                    return
                except (URLError, TimeoutError, json.JSONDecodeError):
                    logging.exception("Customer password update failed")
                    self.send_json({"error": "The password could not be updated. Please try again."}, 502)
                    return
                self.send_json({"success": True})
            elif path == "/api/customer/auth/link":
                email = str(payload.get("email", "")).strip().lower()
                if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
                    raise ValueError("Enter a valid email address.")
                auth = supabase_auth_settings()
                if not auth:
                    self.send_json({"error": "Verified customer sign-in requires Supabase Auth configuration."}, 503)
                    return
                link_request: dict = {"email": email, "create_user": True}
                redirect_url = os.environ.get("CUSTOMER_REDIRECT_URL")
                if redirect_url:
                    link_request["options"] = {"emailRedirectTo": redirect_url}
                try:
                    supabase_auth_request(auth[0], auth[1], "otp", "POST", payload=link_request)
                except HTTPError as error:
                    logging.warning("Supabase rejected customer sign-in link request with status %s", error.code)
                    if error.code == 429:
                        self.send_json({"error": "Too many sign-in requests. Please wait a moment and try again."}, 429)
                    else:
                        self.send_json({"error": "A sign-in link could not be sent. Check the email configuration and try again."}, 502)
                    return
                except (URLError, TimeoutError, json.JSONDecodeError):
                    logging.exception("Customer sign-in link request failed")
                    self.send_json({"error": "A sign-in link could not be sent. Please try again."}, 502)
                    return
                self.send_json({"message": "If this email can receive sign-in links, one has been sent."})
            elif path == "/api/customer/auth/logout":
                access_token = re.sub(r"^Bearer\s+", "", self.headers.get("Authorization", ""), flags=re.IGNORECASE)
                if not access_token:
                    self.send_json({"success": True})
                    return
                auth = supabase_auth_settings()
                if not auth:
                    self.send_json({"error": "Verified customer sign-in requires Supabase Auth configuration."}, 503)
                    return
                try:
                    supabase_auth_request(auth[0], auth[1], "logout", "POST", access_token=access_token)
                except HTTPError as error:
                    self.send_json(
                        {"error": "Your session has expired. You have been signed out on this device."}
                        if error.code == 401
                        else {"error": "The session could not be revoked."},
                        401 if error.code == 401 else 502,
                    )
                    return
                except (URLError, TimeoutError, json.JSONDecodeError):
                    logging.exception("Customer sign-out request failed")
                    self.send_json({"error": "The session could not be revoked."}, 502)
                    return
                self.send_json({"success": True})
            elif path == "/api/product-images":
                extensions = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
                mime_type = payload.get("mimeType")
                encoded_image = payload.get("data")
                if mime_type not in extensions or not isinstance(encoded_image, str):
                    raise ValueError("Choose a JPG, PNG, or WebP image.")
                try:
                    image = base64.b64decode(encoded_image, validate=True)
                except (binascii.Error, ValueError) as error:
                    raise ValueError("The selected image could not be read.") from error
                if not image or len(image) > 3 * 1024 * 1024 or base64.b64encode(image).decode("ascii") != encoded_image:
                    raise ValueError("Images must be no larger than 3 MB.")
                image_directory = ROOT / "customer" / "uploads"
                image_directory.mkdir(parents=True, exist_ok=True)
                filename = f"{uuid.uuid4().hex}{extensions[mime_type]}"
                (image_directory / filename).write_bytes(image)
                self.send_json({"image": f"/customer/uploads/{filename}"}, 201)
            elif path == "/api/products":
                name = str(payload.get("name", "")).strip()
                category = str(payload.get("category", "")).strip()
                sku = str(payload.get("sku", "")).strip()
                price, stock_value = float(payload.get("price", -1)), float(payload.get("stock", -1))
                if (
                    not name or not category or not sku or not math.isfinite(price) or price < 0
                    or not math.isfinite(stock_value) or not stock_value.is_integer()
                    or stock_value < 0 or stock_value > 2147483647
                ):
                    raise ValueError("Enter a product name, category, SKU, valid price, and non-negative whole-number stock.")
                stock = int(stock_value)
                with connect() as db:
                    cursor = db.execute(
                        "INSERT INTO products (name, category, price, stock, sku, image, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (name, category, price, stock, sku, str(payload.get("image") or "📦")[:2048], datetime.now(timezone.utc).isoformat()),
                    )
                    product = dict(db.execute("SELECT * FROM products WHERE id = ?", (cursor.lastrowid,)).fetchone())
                self.send_json(product, 201)
            elif path == "/api/orders":
                customer_id = int(payload.get("customerId", 0))
                product_id = int(payload.get("productId", 0))
                quantity = int(payload.get("quantity", 0))
                if customer_id < 1 or product_id < 1 or quantity < 1:
                    raise ValueError("Choose a customer and product, and enter a quantity greater than zero.")
                with connect() as db:
                    product = db.execute("SELECT * FROM products WHERE id = ?", (product_id,)).fetchone()
                    if not product:
                        self.send_json({"error": "That product could not be found."}, 404)
                        return
                    if not db.execute("SELECT id FROM customers WHERE id = ?", (customer_id,)).fetchone():
                        self.send_json({"error": "That customer could not be found."}, 404)
                        return
                    if product["stock"] < quantity:
                        raise ValueError(f"Only {product['stock']} units of this product are currently in stock.")
                    total = round(product["price"] * quantity, 2)
                    db.execute("UPDATE products SET stock = stock - ? WHERE id = ?", (quantity, product_id))
                    cursor = db.execute(
                        """INSERT INTO orders (customer_id, total, status, payment_method, items, created_at)
                           VALUES (?, ?, 'Paid', 'in_person', ?, ?)""",
                        (customer_id, total, json.dumps([{"name": product["name"], "quantity": quantity}]), datetime.now(timezone.utc).isoformat()),
                    )
                    order = db.execute(
                        """SELECT o.id, o.total, o.status, o.payment_method, o.created_at, o.items, c.name AS customer, c.email
                           FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?""",
                        (cursor.lastrowid,),
                    ).fetchone()
                self.send_json(serialize(order), 201)
            elif path == "/api/customers":
                name = str(payload.get("name", "")).strip()
                email = str(payload.get("email", "")).strip()
                location = str(payload.get("location", "")).strip()
                if not name or "@" not in email or not location:
                    raise ValueError("Enter the customer's name, a valid email, and location.")
                with connect() as db:
                    cursor = db.execute(
                        "INSERT INTO customers (name, email, location, created_at) VALUES (?, ?, ?, ?)",
                        (name, email, location, datetime.now(timezone.utc).isoformat()),
                    )
                    customer = dict(db.execute("SELECT * FROM customers WHERE id = ?", (cursor.lastrowid,)).fetchone())
                self.send_json(customer, 201)
            elif path == "/api/storefront/orders/track":
                raw_order_id = payload.get("orderId")
                auth = supabase_auth_settings()
                access_token = re.sub(r"^Bearer\s+", "", self.headers.get("Authorization", ""), flags=re.IGNORECASE)
                email = authenticated_customer_email(auth, access_token)
                if (
                    isinstance(raw_order_id, bool)
                    or not isinstance(raw_order_id, (int, str))
                    or not re.fullmatch(r"[0-9]{1,16}", str(raw_order_id))
                ):
                    raise ValueError("Enter a valid order number.")
                order_id = int(raw_order_id)
                if order_id < 1 or order_id > 9007199254740991:
                    raise ValueError("Enter a valid order number and checkout email.")
                with connect() as db:
                    order = db.execute(
                        """SELECT o.id, o.total, o.status, o.payment_method, o.items, o.created_at
                           FROM orders o JOIN customers c ON c.id = o.customer_id
                           WHERE o.id = ? AND lower(c.email) = ?""",
                        (order_id, email),
                    ).fetchone()
                if not order:
                    self.send_json({"error": "No order was found with those details."}, 404)
                    return
                self.send_json(serialize(order))
            elif path == "/api/storefront/orders":
                name = str(payload.get("name", "")).strip()
                auth = supabase_auth_settings()
                access_token = re.sub(r"^Bearer\s+", "", self.headers.get("Authorization", ""), flags=re.IGNORECASE)
                email = authenticated_customer_email(auth, access_token)
                location = str(payload.get("location", "")).strip()
                payment_method = payload.get("paymentMethod")
                items = payload.get("items")
                if (
                    not name
                    or not location
                    or payment_method != "cash_on_delivery"
                    or not isinstance(items, list)
                    or not items
                ):
                    raise ValueError("Choose Cash on Delivery and enter your name, delivery address, and at least one product.")
                quantities: dict[int, int] = {}
                for item in items:
                    if not isinstance(item, dict):
                        raise ValueError("The cart contains an invalid product.")
                    raw_product_id = item.get("productId", 0)
                    raw_quantity = item.get("quantity", 0)
                    if isinstance(raw_product_id, bool) or isinstance(raw_quantity, bool):
                        raise ValueError("Choose a valid product quantity.")
                    try:
                        product_id_number, quantity_number = float(raw_product_id), float(raw_quantity)
                    except (TypeError, ValueError, OverflowError) as error:
                        raise ValueError("Choose a valid product quantity.") from error
                    if (
                        not math.isfinite(product_id_number)
                        or not math.isfinite(quantity_number)
                        or not product_id_number.is_integer()
                        or not quantity_number.is_integer()
                        or product_id_number > 9007199254740991
                        or quantity_number > 2147483647
                    ):
                        raise ValueError("Choose a valid product quantity.")
                    product_id, quantity = int(product_id_number), int(quantity_number)
                    if product_id < 1 or quantity < 1:
                        raise ValueError("Choose a valid product quantity.")
                    quantities[product_id] = quantities.get(product_id, 0) + quantity
                with connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    customer = db.execute("SELECT id FROM customers WHERE lower(email) = ?", (email,)).fetchone()
                    if customer:
                        customer_id = customer["id"]
                    else:
                        customer_id = db.execute(
                            "INSERT INTO customers (name, email, location, created_at) VALUES (?, ?, ?, ?)",
                            (name, email, location, datetime.now(timezone.utc).isoformat()),
                        ).lastrowid
                    order_items = []
                    total = 0.0
                    for product_id, quantity in quantities.items():
                        product = db.execute(
                            "SELECT id, name, price, stock FROM products WHERE id = ?",
                            (product_id,),
                        ).fetchone()
                        if not product:
                            raise ValueError("A product in your cart is no longer available.")
                        if product["stock"] < quantity:
                            raise ValueError(f"Only {product['stock']} units of {product['name']} are currently in stock.")
                        db.execute("UPDATE products SET stock = stock - ? WHERE id = ?", (quantity, product_id))
                        order_items.append({"name": product["name"], "quantity": quantity})
                        total += product["price"] * quantity
                    cursor = db.execute(
                        """INSERT INTO orders (customer_id, total, status, payment_method, items, created_at)
                           VALUES (?, ?, 'Pending', ?, ?, ?)""",
                        (customer_id, round(total, 2), payment_method, json.dumps(order_items), datetime.now(timezone.utc).isoformat()),
                    )
                    order = db.execute(
                        """SELECT o.id, o.total, o.status, o.payment_method, o.created_at, o.items, c.name AS customer, c.email
                           FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?""",
                        (cursor.lastrowid,),
                    ).fetchone()
                self.send_json(serialize(order), 201)
            else:
                self.send_json({"error": "API endpoint not found."}, 404)
        except CustomerAuthError as error:
            self.send_json({"error": str(error)}, error.status)
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
        except sqlite3.IntegrityError as error:
            message = "That SKU or email address is already in use."
            self.send_json({"error": message}, 409)
            logging.info("Rejected duplicate record: %s", error)
        except (sqlite3.Error, OSError):
            logging.exception("Request failed for %s", path)
            self.send_json({"error": "A database or server error occurred."}, 500)

    def do_PUT(self) -> None:
        path = urlparse(self.path).path
        try:
            if re.fullmatch(r"/api/orders/[0-9]+", path):
                order_id = int(path.rsplit("/", 1)[1])
                if order_id > 9007199254740991:
                    raise ValueError("Order number must be a positive whole number.")
                payload = self.read_json()
                status = payload.get("status")
                if status not in ("Pending", "Paid", "Shipped"):
                    raise ValueError("Choose a valid order status.")
                with connect() as db:
                    cursor = db.execute("UPDATE orders SET status = ? WHERE id = ?", (status, order_id))
                    if not cursor.rowcount:
                        self.send_json({"error": "Order not found."}, 404)
                        return
                    order = db.execute(
                        """SELECT o.id, o.total, o.status, o.payment_method, o.items, o.created_at,
                           c.name AS customer, c.email FROM orders o
                           JOIN customers c ON c.id = o.customer_id WHERE o.id = ?""",
                        (order_id,),
                    ).fetchone()
                self.send_json(serialize(order))
                return
            if not path.startswith("/api/products/"):
                self.send_json({"error": "API endpoint not found."}, 404)
                return
            product_id = int(path.rsplit("/", 1)[1])
            payload = self.read_json()
            name, category, sku = (str(payload.get(key, "")).strip() for key in ("name", "category", "sku"))
            price, stock_value = float(payload.get("price", -1)), float(payload.get("stock", -1))
            if (
                not name or not category or not sku or not math.isfinite(price) or price < 0
                or not math.isfinite(stock_value) or not stock_value.is_integer()
                or stock_value < 0 or stock_value > 2147483647
            ):
                raise ValueError("Enter a product name, category, SKU, valid price, and non-negative whole-number stock.")
            stock = int(stock_value)
            with connect() as db:
                cursor = db.execute(
                    "UPDATE products SET name=?, category=?, price=?, stock=?, sku=?, image=? WHERE id=?",
                    (name, category, price, stock, sku, str(payload.get("image") or "📦")[:2048], product_id),
                )
                if not cursor.rowcount:
                    self.send_json({"error": "Product not found."}, 404)
                    return
                product = dict(db.execute("SELECT * FROM products WHERE id=?", (product_id,)).fetchone())
            self.send_json(product)
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
        except sqlite3.IntegrityError:
            self.send_json({"error": "That SKU is already in use."}, 409)
        except (sqlite3.Error, OSError):
            logging.exception("Request failed for %s", path)
            self.send_json({"error": "A database or server error occurred."}, 500)

    def do_DELETE(self) -> None:
        path = urlparse(self.path).path
        try:
            if not path.startswith("/api/products/"):
                self.send_json({"error": "API endpoint not found."}, 404)
                return
            product_id = int(path.rsplit("/", 1)[1])
            with connect() as db:
                cursor = db.execute("DELETE FROM products WHERE id = ?", (product_id,))
            if not cursor.rowcount:
                self.send_json({"error": "Product not found."}, 404)
                return
            self.send_json({"success": True})
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
        except sqlite3.Error:
            logging.exception("Request failed for %s", path)
            self.send_json({"error": "The product could not be deleted."}, 500)

    def serve_static(self, request_path: str) -> None:
        relative = "index.html" if request_path == "/" else request_path.lstrip("/")
        target = (ROOT / relative).resolve()
        if ROOT not in target.parents and target != ROOT:
            self.send_json({"error": "Not found."}, 404)
            return
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            self.send_json({"error": "Not found."}, 404)
            return
        body = target.read_bytes()
        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        query = urlparse(self.path).query
        cache_control = "public, max-age=31536000, immutable" if query == "v=2" else "no-cache"
        self.send_body(body, content_type, cache_control=cache_control)

    def log_message(self, format_string: str, *args: object) -> None:
        logging.info("%s - %s", self.address_string(), format_string % args)


if __name__ == "__main__":
    initialize_database()
    server = ThreadingHTTPServer((HOST, PORT), SalesHandler)
    print(f"Sales system running at http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nSales system stopped.")
    finally:
        server.server_close()
