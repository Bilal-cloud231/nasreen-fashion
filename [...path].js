import { randomUUID } from "node:crypto";

class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function config() {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
        throw new ApiError(500, "The server is missing its Supabase configuration.");
    }
    return { url: url.replace(/\/+$/, ""), key };
}

function authConfig() {
    const { url } = config();
    const key = process.env.SUPABASE_ANON_KEY;
    if (!key || !process.env.SELLER_USER_ID) {
        throw new ApiError(500, "Seller sign-in has not been configured.");
    }
    return { url, key };
}

function customerAuthConfig() {
    const { url } = config();
    const key = process.env.SUPABASE_ANON_KEY;
    if (!key) throw new ApiError(503, "Verified customer sign-in has not been configured.");
    return { url, key };
}

function readBody(req) {
    if (req.body && typeof req.body === "object") return req.body;
    if (typeof req.body === "string") {
        try {
            return JSON.parse(req.body);
        } catch {
            throw new ApiError(400, "The request body must be valid JSON.");
        }
    }
    return {};
}

function text(value) {
    return typeof value === "string" ? value.trim() : "";
}

function customerEmail(value) {
    const email = text(value).toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new ApiError(400, "Enter a valid email address.");
    }
    return email;
}

function customerCredentials(body) {
    const email = customerEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 8 || password.length > 72) {
        throw new ApiError(400, "Choose a password between 8 and 72 characters.");
    }
    return { email, password };
}

function customerSession(session) {
    if (!session.access_token || !session.refresh_token) {
        throw new ApiError(502, "Supabase did not return a complete customer session.");
    }
    const expiresIn = Number(session.expires_in);
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
        throw new ApiError(502, "Supabase returned an invalid session duration.");
    }
    return {
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: expiresIn
    };
}

function positiveInteger(value, label, maximum = Number.MAX_SAFE_INTEGER) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1 || number > maximum) {
        throw new ApiError(400, `${label} must be a positive whole number.`);
    }
    return number;
}

async function supabaseRequest(path, options = {}) {
    const { url, key } = config();
    const response = await fetch(`${url}/rest/v1/${path}`, {
        ...options,
        headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            ...(options.body ? { "Content-Type": "application/json" } : {}),
            ...(options.headers || {})
        }
    });
    const body = await response.text();
    let data = null;
    if (body) {
        try {
            data = JSON.parse(body);
        } catch {
            throw new ApiError(502, "The database returned an invalid response.");
        }
    }
    if (!response.ok) {
        if (response.status === 409) throw new ApiError(409, "That SKU or email address is already in use.");
        if (response.status === 404) throw new ApiError(404, "The requested record could not be found.");
        const message = data && typeof data.message === "string" ? data.message : "";
        if (message.startsWith("Only ") || message.includes("no longer available")) {
            throw new ApiError(400, message);
        }
        throw new ApiError(400, "The request could not be saved. Check the submitted information and try again.");
    }
    return data;
}

async function authenticate(accessToken) {
    if (!accessToken) throw new ApiError(401, "Please sign in to continue.");
    const { url, key } = authConfig();
    const response = await fetch(`${url}/auth/v1/user`, {
        headers: { apikey: key, Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) throw new ApiError(401, "Your sign-in has expired. Please sign in again.");
    const user = await response.json();
    if (user.id !== process.env.SELLER_USER_ID) {
        throw new ApiError(403, "This account is not permitted to access the seller dashboard.");
    }
    return { id: user.id, email: user.email };
}

async function authenticateCustomer(accessToken) {
    if (!accessToken) throw new ApiError(401, "Please sign in to view your orders.");
    const { url, key } = customerAuthConfig();
    const response = await fetch(`${url}/auth/v1/user`, {
        headers: { apikey: key, Authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) throw new ApiError(401, "Your sign-in has expired. Please request a new link.");
    const user = await response.json();
    if (!user.email_confirmed_at || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(user.email))) {
        throw new ApiError(403, "Verify your email address before viewing orders.");
    }
    return text(user.email).toLowerCase();
}

function orderView(order) {
    const customer = Array.isArray(order.customers) ? order.customers[0] : order.customers;
    return {
        id: order.id,
        total: Number(order.total),
        status: order.status,
        payment_method: order.payment_method || "not_specified",
        items: order.items,
        created_at: order.created_at,
        customer_id: order.customer_id,
        customer: customer ? customer.name : "",
        email: customer ? customer.email : ""
    };
}

async function placeOrder({ customerId = null, name = "", email = "", location = "", items, status, paymentMethod = "not_specified" }) {
    if (!Array.isArray(items) || items.length === 0 || items.length > 100) {
        throw new ApiError(400, "Add at least one product to your order.");
    }
    if (!["cash_on_delivery", "in_person", "not_specified"].includes(paymentMethod)) {
        throw new ApiError(400, "This payment method is not currently available.");
    }
    const normalizedItems = items.map(item => {
        if (!item || typeof item !== "object") throw new ApiError(400, "The cart contains an invalid product.");
        return {
            product_id: positiveInteger(item.productId, "Product"),
            quantity: positiveInteger(item.quantity, "Quantity", 2147483647)
        };
    });
    const body = {
        p_customer_id: customerId,
        p_customer_name: name,
        p_customer_email: email,
        p_customer_location: location,
        p_items: normalizedItems,
        p_status: status,
        p_payment_method: paymentMethod
    };
    return supabaseRequest("rpc/place_order", {
        method: "POST",
        body: JSON.stringify(body)
    });
}

async function dashboard() {
    const [products, rawOrders, customers] = await Promise.all([
        supabaseRequest("products?select=id,name,category,price,stock,sku,image&order=name.asc"),
        supabaseRequest("orders?select=id,total,status,payment_method,items,created_at,customer_id,customers(name,email)&order=created_at.desc"),
        supabaseRequest("customers?select=id")
    ]);
    const orders = rawOrders.map(orderView);
    const now = new Date();
    const weeklyRevenue = Array.from({ length: 7 }, (_, index) => {
        const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 6 + index));
        return { date: day.toISOString().slice(0, 10), revenue: 0 };
    });
    for (const order of orders) {
        if (order.status === "Pending") continue;
        const day = weeklyRevenue.find(row => row.date === order.created_at.slice(0, 10));
        if (day) day.revenue += order.total;
    }
    const paidOrders = orders.filter(order => order.status !== "Pending");
    const byInventory = [...products].sort((a, b) => b.price * b.stock - a.price * a.stock);
    return {
        revenue: paidOrders.reduce((total, order) => total + order.total, 0),
        orderCount: orders.length,
        customerCount: customers.length,
        productCount: products.length,
        lowStockCount: products.filter(product => product.stock <= 10).length,
        weeklyRevenue: weeklyRevenue.map(row => ({ ...row, revenue: Math.round(row.revenue * 100) / 100 })),
        recentOrders: orders.slice(0, 5),
        topProducts: byInventory.slice(0, 4)
    };
}

async function customerList() {
    const [customers, orders] = await Promise.all([
        supabaseRequest("customers?select=id,name,email,location,created_at&order=name.asc"),
        supabaseRequest("orders?select=customer_id,total,status")
    ]);
    return customers.map(customer => {
        const customerOrders = orders.filter(order => order.customer_id === customer.id);
        return {
            ...customer,
            orders: customerOrders.length,
            spent: customerOrders
                .filter(order => order.status !== "Pending")
                .reduce((total, order) => total + Number(order.total), 0)
        };
    });
}

function validateProduct(body) {
    const name = text(body.name);
    const category = text(body.category);
    const sku = text(body.sku);
    const price = Number(body.price);
    const stock = Number(body.stock);
    if (!name || !category || !sku || !Number.isFinite(price) || price < 0 ||
        !Number.isSafeInteger(stock) || stock < 0 || stock > 2147483647) {
        throw new ApiError(400, "Enter a product name, category, SKU, valid price, and non-negative whole-number stock.");
    }
    const image = text(body.image) || "📦";
    if (image.length > 2048) throw new ApiError(400, "The product image reference is too long.");
    return { name, category, sku, price, stock, image };
}

async function uploadProductImage(body) {
    const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
    const extension = extensions[body.mimeType];
    if (!extension || typeof body.data !== "string" ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.data)) {
        throw new ApiError(400, "Choose a JPG, PNG, or WebP image.");
    }
    const image = Buffer.from(body.data, "base64");
    if (!image.length || image.length > 3 * 1024 * 1024 || image.toString("base64") !== body.data) {
        throw new ApiError(400, "Images must be no larger than 3 MB.");
    }

    const { url, key } = config();
    const fileName = `${randomUUID()}.${extension}`;
    const response = await fetch(`${url}/storage/v1/object/product-images/${fileName}`, {
        method: "POST",
        headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            "Content-Type": body.mimeType,
            "x-upsert": "false"
        },
        body: image
    });
    if (!response.ok) {
        console.error("Supabase Storage upload failed:", response.status, await response.text());
        throw new ApiError(502, "The photo could not be saved. Check the Supabase Storage setup and try again.");
    }
    return `${url}/storage/v1/object/public/product-images/${fileName}`;
}

async function handle(req, res) {
    const path = new URL(req.url, "http://localhost").pathname.replace(/\/+$/, "") || "/";
    const method = req.method || "GET";

    if (path === "/api/customer/auth/signup" && method === "POST") {
        const { email, password } = customerCredentials(readBody(req));
        const { url, key } = customerAuthConfig();
        const redirect = process.env.CUSTOMER_REDIRECT_URL;
        const endpoint = redirect ? `signup?redirect_to=${encodeURIComponent(redirect)}` : "signup";
        const response = await fetch(`${url}/auth/v1/${endpoint}`, {
            method: "POST",
            headers: { apikey: key, "Content-Type": "application/json" },
            body: JSON.stringify({ email, password })
        });
        if (response.status === 429) throw new ApiError(429, "Too many account requests. Please wait and try again.");
        if (!response.ok) {
            console.error("Could not create customer account:", response.status);
            throw new ApiError(400, "The account could not be created. If this email is already registered, sign in or reset its password.");
        }
        const result = await response.json();
        if (result.access_token) {
            res.status(201).json({ session: customerSession(result) });
        } else {
            res.status(200).json({ message: "Check your email to confirm your account, then sign in with your password." });
        }
        return;
    }

    if (path === "/api/customer/auth/login" && method === "POST") {
        const credentials = customerCredentials(readBody(req));
        const { url, key } = customerAuthConfig();
        const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
            method: "POST",
            headers: { apikey: key, "Content-Type": "application/json" },
            body: JSON.stringify(credentials)
        });
        if (response.status === 429) throw new ApiError(429, "Too many sign-in attempts. Please wait and try again.");
        if (!response.ok) throw new ApiError(401, "The email or password is incorrect. Confirm your email if you just created an account.");
        res.status(200).json({ session: customerSession(await response.json()) });
        return;
    }

    if (path === "/api/customer/auth/refresh" && method === "POST") {
        const refreshToken = text(readBody(req).refresh_token);
        if (refreshToken.length < 16 || refreshToken.length > 4096) {
            throw new ApiError(400, "The customer session is invalid. Please sign in again.");
        }
        const { url, key } = customerAuthConfig();
        const response = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
            method: "POST",
            headers: { apikey: key, "Content-Type": "application/json" },
            body: JSON.stringify({ refresh_token: refreshToken })
        });
        if (!response.ok) throw new ApiError(401, "Your saved sign-in has expired. Please sign in again.");
        res.status(200).json({ session: customerSession(await response.json()) });
        return;
    }

    if (path === "/api/customer/auth/recover" && method === "POST") {
        const email = customerEmail(readBody(req).email);
        const { url, key } = customerAuthConfig();
        const redirect = process.env.CUSTOMER_REDIRECT_URL;
        const endpoint = redirect ? `recover?redirect_to=${encodeURIComponent(redirect)}` : "recover";
        const response = await fetch(`${url}/auth/v1/${endpoint}`, {
            method: "POST",
            headers: { apikey: key, "Content-Type": "application/json" },
            body: JSON.stringify({ email })
        });
        if (response.status === 429) throw new ApiError(429, "Too many reset requests. Please wait and try again.");
        if (!response.ok) {
            console.error("Could not request customer password reset:", response.status);
            throw new ApiError(502, "A password reset email could not be sent. Check the email setup and try again.");
        }
        res.status(200).json({ message: "If an account exists for this email, password reset instructions have been sent." });
        return;
    }

    if (path === "/api/customer/auth/password" && (method === "PATCH" || method === "POST")) {
        const password = readBody(req).password;
        if (typeof password !== "string" || password.length < 8 || password.length > 72) {
            throw new ApiError(400, "Choose a password between 8 and 72 characters.");
        }
        const accessToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        if (!accessToken) throw new ApiError(401, "Open the password reset link from your email first.");
        const { url, key } = customerAuthConfig();
        const response = await fetch(`${url}/auth/v1/user`, {
            method: "PATCH",
            headers: { apikey: key, Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({ password })
        });
        if (!response.ok) throw new ApiError(401, "The reset link has expired. Request a new password reset email.");
        res.status(200).json({ success: true });
        return;
    }

    if (path === "/api/customer/auth/link" && method === "POST") {
        const body = readBody(req);
        const email = text(body.email).toLowerCase();
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            throw new ApiError(400, "Enter a valid email address.");
        }
        const { url, key } = customerAuthConfig();
        const otpRequest = { email, create_user: true };
        if (process.env.CUSTOMER_REDIRECT_URL) {
            otpRequest.options = { emailRedirectTo: process.env.CUSTOMER_REDIRECT_URL };
        }
        const response = await fetch(`${url}/auth/v1/otp`, {
            method: "POST",
            headers: { apikey: key, "Content-Type": "application/json" },
            body: JSON.stringify(otpRequest)
        });
        if (response.status === 429) {
            throw new ApiError(429, "Too many sign-in requests. Please wait a moment and try again.");
        }
        if (!response.ok) {
            console.error("Could not send customer sign-in link:", response.status, await response.text());
            throw new ApiError(502, "A sign-in link could not be sent. Check the email configuration and try again.");
        }
        res.status(200).json({ message: "If this email can receive sign-in links, one has been sent." });
        return;
    }

    if (path === "/api/customer/auth/logout" && method === "POST") {
        const accessToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        if (!accessToken) {
            res.status(200).json({ success: true });
            return;
        }
        const { url, key } = customerAuthConfig();
        const response = await fetch(`${url}/auth/v1/logout`, {
            method: "POST",
            headers: { apikey: key, Authorization: `Bearer ${accessToken}` }
        });
        if (!response.ok) throw new ApiError(401, "Your session has expired. You have been signed out on this device.");
        res.status(200).json({ success: true });
        return;
    }

    if (path === "/api/customer/orders" && method === "GET") {
        const accessToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        const email = await authenticateCustomer(accessToken);
        const customers = await supabaseRequest(`customers?select=id&email=eq.${encodeURIComponent(email)}&limit=1`);
        if (!customers.length) {
            res.status(200).json({ email, orders: [] });
            return;
        }
        const customerId = positiveInteger(customers[0].id, "Customer");
        const orders = await supabaseRequest(
            `orders?select=id,total,status,payment_method,items,created_at&customer_id=eq.${customerId}&order=created_at.desc`
        );
        res.status(200).json({
            email,
            orders: orders.map(order => ({ ...order, total: Number(order.total) }))
        });
        return;
    }

    if (path === "/api/auth/login" && method === "POST") {
        const { url, key } = authConfig();
        const body = readBody(req);
        const email = text(body.email);
        const password = typeof body.password === "string" ? body.password : "";
        if (!email || !password) throw new ApiError(400, "Enter your email and password.");
        const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
            method: "POST",
            headers: { apikey: key, "Content-Type": "application/json" },
            body: JSON.stringify({ email, password })
        });
        const session = await response.json();
        if (!response.ok || !session.access_token) {
            throw new ApiError(401, "The email or password is incorrect.");
        }
        if (session.user.id !== process.env.SELLER_USER_ID) {
            throw new ApiError(403, "This account is not permitted to access the seller dashboard.");
        }
        res.status(200).json({ access_token: session.access_token });
        return;
    }

    if (path === "/api/storefront/products" && method === "GET") {
        await authenticateCustomer((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
        const products = await supabaseRequest("products?select=id,name,category,price,stock,sku,image&stock=gt.0&order=name.asc");
        res.status(200).json(products);
        return;
    }

    if (path === "/api/storefront/orders" && method === "POST") {
        const body = readBody(req);
        const name = text(body.name);
        const email = await authenticateCustomer((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
        const location = text(body.location);
        const paymentMethod = body.paymentMethod;
        if (!name || !location) {
            throw new ApiError(400, "Enter your name and delivery address.");
        }
        if (paymentMethod !== "cash_on_delivery") {
            throw new ApiError(400, "Choose an available payment method.");
        }
        const order = await placeOrder({
            name,
            email,
            location,
            items: body.items,
            status: "Pending",
            paymentMethod
        });
        res.status(201).json(order);
        return;
    }

    if (path === "/api/storefront/orders/track" && method === "POST") {
        const body = readBody(req);
        const authenticatedEmail = await authenticateCustomer((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
        const rawOrderId = body.orderId;
        if (
            typeof rawOrderId === "boolean" ||
            !["number", "string"].includes(typeof rawOrderId) ||
            (typeof rawOrderId === "string" && !/^[0-9]{1,16}$/.test(rawOrderId))
        ) {
            throw new ApiError(400, "Enter a valid order number and checkout email.");
        }
        const orderId = positiveInteger(body.orderId, "Order number");
        const email = text(body.email).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email !== authenticatedEmail) {
            throw new ApiError(400, "Enter a valid order number and checkout email.");
        }
        const orders = await supabaseRequest(
            `orders?select=id,total,status,payment_method,items,created_at,customers(email)&id=eq.${orderId}&limit=1`
        );
        const customer = orders.length
            ? (Array.isArray(orders[0].customers) ? orders[0].customers[0] : orders[0].customers)
            : null;
        if (!orders.length || !customer || customer.email.toLowerCase() !== email) {
            throw new ApiError(404, "No order was found with those details.");
        }
        const order = orders[0];
        res.status(200).json({
            id: order.id,
            total: Number(order.total),
            status: order.status,
            payment_method: order.payment_method || "not_specified",
            items: order.items,
            created_at: order.created_at
        });
        return;
    }

    const accessToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (path === "/api/auth/me" && method === "GET") {
        res.status(200).json(await authenticate(accessToken));
        return;
    }
    await authenticate(accessToken);

    if (path === "/api/dashboard" && method === "GET") {
        res.status(200).json(await dashboard());
    } else if (path === "/api/products" && method === "GET") {
        res.status(200).json(await supabaseRequest("products?select=*&order=id.desc"));
    } else if (path === "/api/products" && method === "POST") {
        const product = await supabaseRequest("products", {
            method: "POST",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify(validateProduct(readBody(req)))
        });
        res.status(201).json(product[0]);
    } else if (path === "/api/product-images" && method === "POST") {
        const image = await uploadProductImage(readBody(req));
        res.status(201).json({ image });
    } else if (/^\/api\/products\/\d+$/.test(path) && method === "PUT") {
        const id = positiveInteger(path.split("/").pop(), "Product");
        const product = await supabaseRequest(`products?id=eq.${id}`, {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify(validateProduct(readBody(req)))
        });
        if (!product.length) throw new ApiError(404, "Product not found.");
        res.status(200).json(product[0]);
    } else if (/^\/api\/products\/\d+$/.test(path) && method === "DELETE") {
        const id = positiveInteger(path.split("/").pop(), "Product");
        const product = await supabaseRequest(`products?id=eq.${id}&select=id`, {
            method: "DELETE",
            headers: { Prefer: "return=representation" }
        });
        if (!product.length) throw new ApiError(404, "Product not found.");
        res.status(200).json({ success: true });
    } else if (path === "/api/orders" && method === "GET") {
        const orders = await supabaseRequest("orders?select=id,total,status,payment_method,items,created_at,customer_id,customers(name,email)&order=created_at.desc");
        res.status(200).json(orders.map(orderView));
    } else if (/^\/api\/orders\/\d+$/.test(path) && method === "PUT") {
        const orderId = positiveInteger(path.split("/").pop(), "Order number");
        const { status } = readBody(req);
        if (!["Pending", "Paid", "Shipped"].includes(status)) {
            throw new ApiError(400, "Choose a valid order status.");
        }
        const updated = await supabaseRequest(`orders?id=eq.${orderId}&select=id,total,status,payment_method,items,created_at,customer_id,customers(name,email)`, {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify({ status })
        });
        if (!updated.length) throw new ApiError(404, "Order not found.");
        res.status(200).json(orderView(updated[0]));
    } else if (path === "/api/orders" && method === "POST") {
        const body = readBody(req);
        const order = await placeOrder({
            customerId: positiveInteger(body.customerId, "Customer"),
            items: [{ productId: body.productId, quantity: body.quantity }],
            status: "Paid",
            paymentMethod: "in_person"
        });
        res.status(201).json(order);
    } else if (path === "/api/customers" && method === "GET") {
        res.status(200).json(await customerList());
    } else if (path === "/api/customers" && method === "POST") {
        const body = readBody(req);
        const name = text(body.name);
        const email = text(body.email).toLowerCase();
        const location = text(body.location);
        if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !location) {
            throw new ApiError(400, "Enter the customer's name, a valid email, and location.");
        }
        const customer = await supabaseRequest("customers", {
            method: "POST",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify({ name, email, location })
        });
        res.status(201).json(customer[0]);
    } else {
        throw new ApiError(404, "API endpoint not found.");
    }
}

export default async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    try {
        await handle(req, res);
    } catch (error) {
        if (error instanceof ApiError) {
            res.status(error.status).json({ error: error.message });
            return;
        }
        console.error("API request failed:", error);
        res.status(500).json({ error: "A server error occurred. Please try again." });
    }
}
