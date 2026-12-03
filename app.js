const state = {
  products: [],
  orders: [],
  customers: [],
  dashboard: null,
  loaded: { products: false, orders: false, customers: false, dashboard: false },
  pending: {}
};
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const fullDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const colors = ["#f4e5dc", "#eaf2e9", "#efecf7", "#f9efe1", "#eaf0f5", "#f4e9ec"];
let sellerToken = sessionStorage.getItem("seller_access_token");
const initials = name => String(name || "?").split(/\s+/).map(part => part[0] || "").slice(0, 2).join("").toUpperCase();
const dateFrom = value => new Date(value);
const formatDate = value => Number.isNaN(dateFrom(value).getTime()) ? "—" : fullDate.format(dateFrom(value));
const safe = value => String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(sellerToken ? { Authorization: `Bearer ${sellerToken}` } : {}),
      ...options.headers
    }
  });
  const data = await response.json();
  if (response.status === 401 && sellerToken) window.dispatchEvent(new Event("seller-session-expired"));
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

function productImageMarkup(image, className) {
  const value = String(image || "📦");
  const isImage = /^https:\/\/[^\s"'<>]+$/i.test(value) ||
    /^\/customer\/uploads\/[\w-]+\.(?:jpg|png|webp)$/i.test(value);
  return isImage
    ? `<img class="${className}" src="${safe(value)}" alt="" loading="lazy">`
    : `<span class="${className}">${safe(value)}</span>`;
}

async function uploadProductImage(file) {
  const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
  if (!allowedTypes.includes(file.type)) throw new Error("Choose a JPG, PNG, or WebP photo.");
  if (file.size > 3 * 1024 * 1024) throw new Error("Photos must be no larger than 3 MB.");

  const imageData = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("The photo could not be read."));
        return;
      }
      resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("The photo could not be read."));
    reader.readAsDataURL(file);
  });
  const result = await api("/api/product-images", {
    method: "POST",
    body: JSON.stringify({ mimeType: file.type, data: imageData })
  });
  return result.image;
}

function initialsMarkup(name, index = 0, extra = "") {
  return `<span class="mini-avatar ${extra}" style="background:${colors[index % colors.length]};color:#8d6b58">${safe(initials(name))}</span>`;
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function statusMarkup(status) {
  const safeStatus = ["Paid", "Pending", "Shipped"].includes(status) ? status : "Pending";
  return `<span class="status-badge status-${safeStatus.toLowerCase()}">${safe(safeStatus)}</span>`;
}

function orderStatusControl(order) {
  const statuses = ["Pending", "Paid", "Shipped"];
  const status = statuses.includes(order.status) ? order.status : "Pending";
  const orderNumber = String(order.id).padStart(4, "0");
  return `<select class="filter-select order-status-select status-${status.toLowerCase()}" data-order-status data-order-id="${safe(order.id)}" aria-label="Update status for order #${orderNumber}">
    ${statuses.map(option => `<option value="${option}" ${option === status ? "selected" : ""}>${option}</option>`).join("")}
  </select>`;
}

function renderChart(rows) {
  const element = document.getElementById("revenue-chart");
  const data = rows.length ? rows : [];
  const width = 620;
  const height = 136;
  const left = 31;
  const right = 601;
  const top = 10;
  const bottom = 107;
  const max = Math.max(100, ...data.map(row => row.revenue));
  const points = data.map((row, index) => ({
    x: data.length > 1 ? left + (right - left) * index / (data.length - 1) : (left + right) / 2,
    y: bottom - (row.revenue / max) * (bottom - top),
    row
  }));
  const line = points.map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`).join(" ");
  const area = points.length ? `${line} L ${right} ${bottom} L ${left} ${bottom} Z` : "";
  const labels = points.map(point => `<text class="chart-label" text-anchor="middle" x="${point.x}" y="130">${shortDate.format(dateFrom(`${point.row.date}T12:00:00`))}</text>`).join("");
  const circles = points.map((point, index) => `<circle class="chart-point" cx="${point.x}" cy="${point.y}" r="${index === points.length - 1 ? 4 : 2.5}"><title>${safe(point.row.date)}: ${currency.format(point.row.revenue)}</title></circle>`).join("");
  element.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily revenue for the past seven days">
    <defs><linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#ed9166" stop-opacity=".2"/><stop offset="100%" stop-color="#ed9166" stop-opacity=".01"/></linearGradient></defs>
    <path class="chart-grid" d="M${left} 27H${right}M${left} 65H${right}M${left} ${bottom}H${right}"/><path class="chart-fill" d="${area}"/><path class="chart-path" d="${line}"/>${circles}${labels}</svg>`;
}

function renderRecentOrders(orders) {
  const target = document.getElementById("recent-orders");
  if (!orders.length) {
    target.innerHTML = '<tr><td class="empty-row" colspan="5">Your first order is just around the corner.</td></tr>';
    return;
  }
  target.innerHTML = orders.map((order, index) => `<tr>
    <td class="order-number">#${String(order.id).padStart(4, "0")}</td>
    <td><span class="customer-cell">${initialsMarkup(order.customer, index)}${safe(order.customer)}</span></td>
    <td>${safe(formatDate(order.created_at))}</td><td>${currency.format(order.total)}</td><td>${statusMarkup(order.status)}</td>
  </tr>`).join("");
}

function renderDashboard() {
  const data = state.dashboard;
  if (!data) return;
  setText("stat-revenue", currency.format(data.revenue));
  setText("stat-orders", data.orderCount);
  setText("stat-customers", data.customerCount);
  setText("stat-products", data.productCount);
  setText("orders-count", data.orderCount);
  const weeklyTotal = data.weeklyRevenue.reduce((total, item) => total + item.revenue, 0);
  setText("week-revenue", currency.format(weeklyTotal));
  setText("low-stock-caption", data.lowStockCount ? `${data.lowStockCount} ${data.lowStockCount === 1 ? "product needs" : "products need"} a restock` : "products in your shop");
  document.getElementById("inventory-note").innerHTML = data.lowStockCount
    ? `<span class="note-icon">✦</span><span>${data.lowStockCount} ${data.lowStockCount === 1 ? "product could" : "products could"} use a little restock.</span>`
    : '<span class="note-icon">✦</span><span>Everything’s in stock. You’re doing great.</span>';
  renderChart(data.weeklyRevenue);
  renderRecentOrders(data.recentOrders);
  const products = data.topProducts;
  document.getElementById("top-products").innerHTML = products.length
    ? products.map(product => `<div class="product-row">${productImageMarkup(product.image, "product-emoji")}<span class="product-row-info"><strong>${safe(product.name)}</strong><span>${safe(product.stock)} in stock · ${safe(product.category)}</span></span><span class="product-row-price">${currency.format(product.price)}</span></div>`).join("")
    : '<div class="empty-row">Add your first product to get started.</div>';
}

function renderProducts() {
  const query = (document.getElementById("product-search")?.value || "").trim().toLowerCase();
  const products = state.products.filter(item => `${item.name} ${item.sku} ${item.category}`.toLowerCase().includes(query));
  setText("products-count", `${products.length} ${products.length === 1 ? "product" : "products"}`);
  const target = document.getElementById("products-table");
  if (!products.length) {
    target.innerHTML = `<tr><td class="empty-row" colspan="6">${state.products.length ? "No products found. Try another search." : "Add your first product and make this place yours."}</td></tr>`;
    return;
  }
  target.innerHTML = products.map(product => `<tr>
    <td><span class="product-table-cell">${productImageMarkup(product.image, "product-picture")}<span class="product-name-main">${safe(product.name)}<span class="product-subtext">Added ${safe(formatDate(product.created_at))}</span></span></span></td>
    <td>${safe(product.sku)}</td><td>${safe(product.category)}</td><td>${currency.format(product.price)}</td>
    <td><span class="stock-number ${product.stock <= 10 ? "stock-warning" : ""}">${safe(product.stock)}${product.stock <= 10 ? " · low" : ""}</span></td>
    <td><span class="row-actions"><button class="row-action sell-button" data-action="sell-product" data-id="${product.id}">Sell</button><button class="row-action" data-action="edit-product" data-id="${product.id}">Edit</button><button class="row-action" data-action="delete-product" data-id="${product.id}" aria-label="Delete ${safe(product.name)}">Delete</button></span></td>
  </tr>`).join("");
}

function renderOrders() {
  const query = (document.getElementById("order-search")?.value || "").trim().toLowerCase();
  const filter = document.getElementById("order-filter")?.value || "all";
  const paymentLabels = { cash_on_delivery: "Cash on delivery", in_person: "In person", not_specified: "Payment not recorded" };
  const orders = state.orders.filter(order =>
    (filter === "all" || order.status === filter) &&
    [order.customer, order.email, order.id, order.payment_method, ...order.items.map(item => item.name)].join(" ").toLowerCase().includes(query)
  );
  setText("orders-total", `${orders.length} ${orders.length === 1 ? "order" : "orders"}`);
  document.getElementById("orders-table").innerHTML = orders.length
    ? orders.map((order, index) => `<tr>
      <td class="order-number">#${String(order.id).padStart(4, "0")}</td>
      <td><span class="customer-cell">${initialsMarkup(order.customer, index)}<span>${safe(order.customer)}</span></span></td>
      <td>${order.items.map(item => `${safe(item.name)} × ${safe(item.quantity)}`).join(", ")}<span class="order-payment">${safe(paymentLabels[order.payment_method] || paymentLabels.not_specified)}</span></td>
      <td>${safe(formatDate(order.created_at))}</td><td>${currency.format(order.total)}</td><td>${orderStatusControl(order)}</td>
    </tr>`).join("")
    : '<tr><td class="empty-row" colspan="6">No orders found. Your next sale is closer than you think.</td></tr>';
}

function renderCustomers() {
  const query = (document.getElementById("customer-search")?.value || "").trim().toLowerCase();
  const customers = state.customers.filter(customer => `${customer.name} ${customer.email} ${customer.location}`.toLowerCase().includes(query));
  setText("customers-count", `${customers.length} ${customers.length === 1 ? "customer" : "customers"}`);
  document.getElementById("customers-table").innerHTML = customers.length
    ? customers.map((customer, index) => `<tr>
      <td><span class="customer-main">${initialsMarkup(customer.name, index, "customer-avatar")}<span><span class="customer-name">${safe(customer.name)}</span><span class="customer-email">${safe(customer.email)}</span></span></span></td>
      <td>${safe(customer.location)}</td><td>${safe(customer.orders)}</td><td>${currency.format(customer.spent)}</td><td>${safe(formatDate(customer.created_at))}</td>
    </tr>`).join("")
    : '<tr><td class="empty-row" colspan="5">No customers found yet.</td></tr>';
}

function loadResource(resource, force = false) {
  if (state.pending[resource]) return state.pending[resource];
  if (!force && state.loaded[resource]) return Promise.resolve();

  const paths = { dashboard: "/api/dashboard", products: "/api/products", orders: "/api/orders", customers: "/api/customers" };
  const request = api(paths[resource]).then(data => {
    state[resource] = data;
    state.loaded[resource] = true;
    const renderers = { dashboard: renderDashboard, products: renderProducts, orders: renderOrders, customers: renderCustomers };
    renderers[resource]();
  }).finally(() => {
    delete state.pending[resource];
  });
  state.pending[resource] = request;
  return request;
}

async function refreshData({ dashboard = false, products = false, orders = false, customers = false } = {}) {
  const resources = { dashboard, products, orders, customers };
  await Promise.all(
    Object.entries(resources)
      .filter(([, shouldLoad]) => shouldLoad)
      .map(([resource]) => loadResource(resource, true))
  );
}

const backdrop = document.getElementById("modal-backdrop");
const form = document.getElementById("modal-form");
function openModal({ title, eyebrow = "LET’S MAKE IT OFFICIAL", description = "", fields, submitLabel, onSubmit, errorLabel = "modal-error" }) {
  document.getElementById("modal-eyebrow").textContent = eyebrow;
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-description").textContent = description;
  form.innerHTML = `<div class="form-grid">${fields.map(field => `<div class="form-field ${field.full ? "full-width" : ""}"><label for="field-${safe(field.name)}">${safe(field.label)}</label>${field.options
    ? `<select id="field-${safe(field.name)}" name="${safe(field.name)}" ${field.required === false ? "" : "required"}>${field.options.map(option => `<option value="${safe(option.value)}" ${String(option.value) === String(field.value ?? "") ? "selected" : ""}>${safe(option.label)}</option>`).join("")}</select>`
    : `<input id="field-${safe(field.name)}" name="${safe(field.name)}" type="${safe(field.type || "text")}" ${field.accept ? `accept="${safe(field.accept)}"` : ""} ${field.required === false ? "" : "required"} ${field.min !== undefined ? `min="${field.min}"` : ""} ${field.step ? `step="${field.step}"` : ""} ${field.value !== undefined ? `value="${safe(field.value)}"` : ""} ${field.placeholder ? `placeholder="${safe(field.placeholder)}"` : ""} autocomplete="off">`}</div>`).join("")}</div>
    <div class="form-error" id="${safe(errorLabel)}" role="alert"></div>
    <div class="form-actions"><button class="button button-secondary" type="button" data-action="close-modal">Maybe later</button><button class="button button-primary" type="submit">${safe(submitLabel)}</button></div>`;
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    button.textContent = "Just a moment…";
    const values = Object.fromEntries(new FormData(form).entries());
    try {
      await onSubmit(values);
      closeModal();
    } catch (error) {
      const errorElement = document.getElementById(errorLabel);
      errorElement.textContent = error.message;
      errorElement.classList.add("visible");
      button.disabled = false;
      button.textContent = submitLabel;
    }
  };
  backdrop.hidden = false;
  document.body.style.overflow = "hidden";
  form.querySelector("input,select")?.focus();
}

function closeModal() {
  backdrop.hidden = true;
  document.body.style.overflow = "";
  form.onsubmit = null;
}

function productFields(product = {}) {
  return [
    { name: "name", label: "Product name", value: product.name || "", placeholder: "e.g. Your newest favorite", full: true },
    { name: "category", label: "Category", value: product.category || "", placeholder: "e.g. Accessories" },
    { name: "sku", label: "SKU", value: product.sku || "", placeholder: "e.g. AC-042" },
    { name: "price", label: "Price ($)", type: "number", min: "0", step: "0.01", value: product.price ?? "" },
    { name: "stock", label: "Quantity in stock", type: "number", min: "0", step: "1", value: product.stock ?? "" },
    { name: "imageFile", label: "Product photo (JPG, PNG, WebP; up to 3 MB)", type: "file", accept: "image/jpeg,image/png,image/webp", required: false, full: true }
  ];
}

function openProductModal(product = null) {
  const editing = Boolean(product);
  openModal({
    title: editing ? "A little update." : "Something lovely to sell.",
    eyebrow: editing ? "FRESHENING THINGS UP" : "LET’S ADD SOMETHING GOOD",
    description: editing ? "Update the details and we’ll take care of the rest." : "Give your next best-seller a home in your shop.",
    fields: productFields(product || {}),
    submitLabel: editing ? "Save changes" : "Add product",
    onSubmit: async values => {
      const imageFile = values.imageFile;
      const payload = {
        name: values.name,
        category: values.category,
        sku: values.sku,
        price: Number(values.price),
        stock: Number(values.stock),
        image: product?.image || "📦"
      };
      if (imageFile instanceof File && imageFile.size) payload.image = await uploadProductImage(imageFile);
      await api(editing ? `/api/products/${product.id}` : "/api/products", {
        method: editing ? "PUT" : "POST", body: JSON.stringify(payload)
      });
      await refreshData({ dashboard: true, products: true });
      showToast(editing ? "Your product has been updated." : "A new product! Your shop is growing.");
    }
  });
}

function openSaleModal(product = null) {
  const available = state.products.filter(item => item.stock > 0);
  if (!available.length) {
    showToast("Add a product with stock before making a sale.", true);
    if (!state.products.length) showView("products");
    return;
  }
  const customers = state.customers;
  const fields = [
    { name: "customerId", label: "Your customer", full: true, options: customers.length ? customers.map(customer => ({ value: customer.id, label: `${customer.name} · ${customer.email}` })) : [{ value: "", label: "Add a customer first" }] },
    { name: "productId", label: "What did they buy?", full: true, value: product?.id ?? available[0].id, options: available.map(item => ({ value: item.id, label: `${item.image}  ${item.name} · ${currency.format(item.price)} · ${item.stock} available` })) },
    { name: "quantity", label: "How many?", type: "number", min: "1", step: "1", value: "1" }
  ];
  openModal({
    title: "Let’s celebrate a sale.",
    eyebrow: "SOMETHING GOOD JUST HAPPENED",
    description: "Choose a customer and product to record a paid order.",
    fields,
    submitLabel: "Record this sale",
    onSubmit: async values => {
      if (!customers.length) throw new Error("Add a customer before recording a sale.");
      const productChoice = available.find(item => String(item.id) === values.productId);
      const quantity = Number(values.quantity);
      if (!productChoice || quantity > productChoice.stock) throw new Error(`Only ${productChoice?.stock ?? 0} of this product are in stock.`);
      await api("/api/orders", { method: "POST", body: JSON.stringify({ customerId: Number(values.customerId), productId: Number(values.productId), quantity }) });
      await refreshData({ dashboard: true, products: true, orders: true, customers: true });
      showToast("Sale recorded! Your inventory is up to date.");
    }
  });
}

function openCustomerModal() {
  openModal({
    title: "Someone new to cheer for.",
    eyebrow: "YOUR COMMUNITY IS GROWING",
    description: "Add a customer and their first order is right around the corner.",
    fields: [
      { name: "name", label: "Full name", placeholder: "e.g. Jamie Taylor", full: true },
      { name: "email", label: "Email address", type: "email", placeholder: "jamie@example.com", full: true },
      { name: "location", label: "City or location", placeholder: "e.g. Brooklyn, NY", full: true }
    ],
    submitLabel: "Add customer",
    onSubmit: async values => {
      await api("/api/customers", { method: "POST", body: JSON.stringify(values) });
      await refreshData({ dashboard: true, customers: true });
      showToast("A new customer! Welcome them to your shop.");
    }
  });
}

function showToast(message, isError = false) {
  const toast = document.createElement("div");
  toast.className = `toast${isError ? " error-toast" : ""}`;
  toast.textContent = message;
  document.getElementById("toast-region").append(toast);
  setTimeout(() => toast.remove(), 3400);
}

function showView(name) {
  if (!document.getElementById(`view-${name}`)) return;
  document.querySelectorAll(".view-section").forEach(section => section.classList.toggle("active", section.id === `view-${name}`));
  document.querySelectorAll(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.view === name));
  const labels = { overview: "Overview", products: "Products", orders: "Orders", customers: "Customers" };
  setText("breadcrumb-current", labels[name]);
  document.getElementById("sidebar").classList.remove("mobile-open");
  window.scrollTo({ top: 0, behavior: "smooth" });
  const resourceByView = { overview: "dashboard", products: "products", orders: "orders", customers: "customers" };
  loadResource(resourceByView[name]).catch(error => {
    showToast(`Couldn’t load ${name}: ${error.message}`, true);
  });
}

document.querySelector(".primary-nav").addEventListener("click", event => {
  const button = event.target.closest("[data-view]");
  if (button) showView(button.dataset.view);
});
document.addEventListener("click", async event => {
  const navigate = event.target.closest("[data-navigate]");
  if (navigate) showView(navigate.dataset.navigate);
  const actionElement = event.target.closest("[data-action]");
  if (!actionElement) return;
  const { action, id } = actionElement.dataset;
  if (action === "close-modal") closeModal();
  if (action === "new-sale" || action === "sell-product") {
    try {
      await Promise.all([loadResource("products"), loadResource("customers")]);
      openSaleModal(action === "sell-product" ? state.products.find(item => item.id === Number(id)) : null);
    } catch (error) {
      showToast(`Couldn’t load sales information: ${error.message}`, true);
    }
  }
  if (action === "add-product") openProductModal();
  if (action === "add-customer") openCustomerModal();
  if (action === "edit-product") openProductModal(state.products.find(item => item.id === Number(id)));
  if (action === "delete-product") {
    const product = state.products.find(item => item.id === Number(id));
    if (!product || !window.confirm(`Remove “${product.name}” from your products?`)) return;
    try {
      await api(`/api/products/${id}`, { method: "DELETE" });
      await refreshData({ dashboard: true, products: true });
      showToast("Product removed from your shop.");
    } catch (error) {
      showToast(error.message, true);
    }
  }
});
document.getElementById("product-search").addEventListener("input", renderProducts);
document.getElementById("order-search").addEventListener("input", renderOrders);
document.getElementById("order-filter").addEventListener("change", renderOrders);
document.getElementById("orders-table").addEventListener("change", async event => {
  const select = event.target.closest("[data-order-status]");
  if (!select) return;
  const order = state.orders.find(item => item.id === Number(select.dataset.orderId));
  if (!order) return;
  const previousStatus = order.status;
  if (!["Pending", "Paid", "Shipped"].includes(select.value)) {
    select.value = previousStatus;
    showToast("Choose a valid order status.", true);
    return;
  }

  select.disabled = true;
  let statusSaved = false;
  try {
    const updated = await api(`/api/orders/${order.id}`, {
      method: "PUT",
      body: JSON.stringify({ status: select.value })
    });
    order.status = updated.status;
    statusSaved = true;
    await refreshData({ dashboard: true, orders: true, customers: true });
    showToast(`Order #${String(order.id).padStart(4, "0")} updated to ${updated.status}.`);
  } catch (error) {
    if (!statusSaved) select.value = previousStatus;
    showToast(statusSaved ? `Status saved, but the latest totals could not be refreshed: ${error.message}` : error.message, true);
  } finally {
    select.disabled = false;
  }
});
document.getElementById("customer-search").addEventListener("input", renderCustomers);
document.getElementById("modal-close").addEventListener("click", closeModal);
backdrop.addEventListener("click", event => { if (event.target === backdrop) closeModal(); });
document.addEventListener("keydown", event => { if (event.key === "Escape" && !backdrop.hidden) closeModal(); });
document.getElementById("mobile-menu").addEventListener("click", () => document.getElementById("sidebar").classList.toggle("mobile-open"));
document.getElementById("profile-button").addEventListener("click", () => showToast("You’re all set up as the owner of your shop."));
document.getElementById("today-label").textContent = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric" }).format(new Date());

const authScreen = document.getElementById("auth-screen");
const authForm = document.getElementById("auth-form");
const appShell = document.querySelector(".app-shell");
const logoutButton = document.getElementById("logout-button");
function showLogin(message = "") {
  appShell.hidden = true;
  authScreen.hidden = false;
  logoutButton.hidden = true;
  document.getElementById("auth-error").textContent = message;
}

function startDashboard() {
  authScreen.hidden = true;
  appShell.hidden = false;
  logoutButton.hidden = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  refreshData({ dashboard: true }).catch(error => {
    console.error("Could not load sales data:", error);
    showToast(`Couldn’t connect to your shop: ${error.message}`, true);
  });
}

function signOut(message = "") {
  sellerToken = null;
  sessionStorage.removeItem("seller_access_token");
  showLogin(message);
}

authForm.addEventListener("submit", async event => {
  event.preventDefault();
  const button = authForm.querySelector('[type="submit"]');
  const values = Object.fromEntries(new FormData(authForm).entries());
  const errorElement = document.getElementById("auth-error");
  button.disabled = true;
  button.textContent = "Signing in…";
  errorElement.textContent = "";
  try {
    const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify(values) });
    sellerToken = result.access_token;
    sessionStorage.setItem("seller_access_token", sellerToken);
    await api("/api/auth/me");
    startDashboard();
  } catch (error) {
    signOut(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Sign in";
  }
});
logoutButton.addEventListener("click", () => signOut());
window.addEventListener("seller-session-expired", () => signOut("Your session expired. Please sign in again."));

if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
  startDashboard();
} else if (sellerToken) {
  api("/api/auth/me").then(startDashboard).catch(error => signOut(error.message));
} else {
  showLogin();
}
