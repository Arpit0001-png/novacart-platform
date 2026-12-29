const state = {
  user: JSON.parse(localStorage.getItem('nc_user') || 'null'),
  token: localStorage.getItem('nc_token') || '',
  cart: JSON.parse(localStorage.getItem('nc_cart') || '[]'),
  products: [],
  mode: 'optimized',
  activeView: 'store'
};

const el = {
  announcer: document.getElementById('status-announcer'),
  toast: document.getElementById('toast-banner'),
  modePill: document.getElementById('mode-pill'),
  cartCount: document.getElementById('cart-count'),
  openAuthBtn: document.getElementById('open-auth-btn'),
  openCartBtn: document.getElementById('open-cart-btn'),
  openAdminProductBtn: document.getElementById('open-admin-product-btn'),
  productGrid: document.getElementById('product-grid'),
  catalogMeta: document.getElementById('catalog-meta'),
  filterForm: document.getElementById('catalog-filter-form'),
  filterCategory: document.getElementById('filter-category'),
  authDialog: document.getElementById('auth-dialog'),
  cartDialog: document.getElementById('cart-dialog'),
  productDialog: document.getElementById('product-dialog'),
  loginForm: document.getElementById('login-form'),
  registerForm: document.getElementById('register-form'),
  checkoutForm: document.getElementById('checkout-form'),
  addProductForm: document.getElementById('add-product-form'),
  ordersContainer: document.getElementById('orders-container'),
  opsContent: document.getElementById('ops-content')
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInr(amount) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(amount);
}

function categoryIconSvg(category) {
  const icons = {
    Electronics: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M2 19h20"/>',
    'Cloud Hardware': '<rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><circle cx="7" cy="7" r="1"/><circle cx="7" cy="17" r="1"/>',
    'Smart Home': '<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    Wearables: '<rect x="7" y="6" width="10" height="12" rx="2.5"/><path d="M9 6V3h6v3M9 18v3h6v-3"/>',
    Accessories: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 11h2M11 11h2M15 11h2M8 14h8"/>'
  };
  const paths = icons[category] || icons.Accessories;
  return `<svg aria-hidden="true" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#0f4c5c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

function announce(message) {
  el.announcer.textContent = message;
  el.toast.textContent = message;
  if (typeof el.toast.showPopover === 'function') {
    try {
      el.toast.showPopover();
      setTimeout(() => {
        try { el.toast.hidePopover(); } catch {}
      }, 3200);
    } catch {}
  }
}

async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const err = new Error(data.error?.message || `Request failed (${response.status})`);
    err.status = response.status;
    throw err;
  }
  return { data, headers: response.headers };
}

function saveSession(token, user) {
  state.token = token;
  state.user = user;
  if (token && user) {
    localStorage.setItem('nc_token', token);
    localStorage.setItem('nc_user', JSON.stringify(user));
  } else {
    localStorage.removeItem('nc_token');
    localStorage.removeItem('nc_user');
  }
  updateSessionUi();
}

function saveCart() {
  localStorage.setItem('nc_cart', JSON.stringify(state.cart));
  const totalQty = state.cart.reduce((sum, item) => sum + item.quantity, 0);
  el.cartCount.textContent = String(totalQty);
}

function updateSessionUi() {
  if (state.user) {
    el.openAuthBtn.textContent = `${state.user.name.split(' ')[0]} (${state.user.role}) · Sign Out`;
    el.openAdminProductBtn.classList.toggle('hidden', state.user.role !== 'admin');
  } else {
    el.openAuthBtn.textContent = 'Sign In';
    el.openAdminProductBtn.classList.add('hidden');
  }
}

function updateModeUi(mode) {
  state.mode = mode;
  const isOpt = mode === 'optimized';
  el.modePill.textContent = isOpt ? 'Optimized' : 'Baseline';
  el.modePill.className = `pill ${isOpt ? 'pill-ok' : 'pill-warn'}`;
  const toggleBtn = document.getElementById('toggle-mode-btn');
  if (toggleBtn) {
    toggleBtn.textContent = isOpt ? 'Switch to Baseline Mode' : 'Switch to Optimized Mode';
  }
}

function wireDialogLightDismiss(dialog) {
  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
  });
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e)) dialog.close();
    });
  }
}

async function loadProducts() {
  const formData = new FormData(el.filterForm);
  const params = new URLSearchParams();
  for (const [k, v] of formData.entries()) {
    if (String(v).trim()) params.set(k, String(v).trim());
  }
  params.set('limit', '24');

  const { data, headers } = await apiFetch(`/api/v1/products?${params.toString()}`);
  state.products = data.items || [];
  updateModeUi(data.mode || state.mode);

  const selectedCat = formData.get('category') || '';
  if (el.filterCategory.options.length <= 1 && Array.isArray(data.categories)) {
    for (const cat of data.categories) {
      const opt = document.createElement('option');
      opt.value = cat;
      opt.textContent = cat;
      if (cat === selectedCat) opt.selected = true;
      el.filterCategory.appendChild(opt);
    }
  }

  const cacheStatus = headers.get('x-cache') || 'MISS';
  el.catalogMeta.textContent = `Showing ${state.products.length} of ${data.pagination.total} items · Edge Cache: ${cacheStatus}`;
  renderProductGrid();
}

function renderProductGrid() {
  if (state.products.length === 0) {
    el.productGrid.innerHTML = '<p class="muted-text">No matching products found.</p>';
    return;
  }
  el.productGrid.innerHTML = state.products
    .map(
      (p) => `
      <article class="product-card">
        <div>
          <div class="card-visual">
            ${categoryIconSvg(p.category)}
            <div class="card-top">
              <span class="pill pill-neutral">${escapeHtml(p.category)}</span>
              <span class="pill ${p.stock > 10 ? 'pill-ok' : p.stock > 0 ? 'pill-warn' : 'pill-danger'}">
                ${escapeHtml(p.badge)}
              </span>
            </div>
          </div>
          <h2 class="card-title">${escapeHtml(p.name)}</h2>
          <span class="card-sku mono">${escapeHtml(p.sku)} &middot; ★ ${p.rating}</span>
        </div>
        <p class="card-desc">${escapeHtml(p.description)}</p>
        <div class="card-footer">
          <div>
            <span class="price-tag">${formatInr(p.price_inr)}</span>
            <span class="stock-note">${p.stock > 0 ? `${p.stock} units available` : 'Out of stock'}</span>
          </div>
          <button type="button" class="btn btn-primary add-to-cart-btn" data-id="${p.id}" ${p.stock <= 0 ? 'disabled' : ''}>
            ${p.stock > 0 ? 'Add to Bag' : 'Sold Out'}
          </button>
        </div>
      </article>`
    )
    .join('');
}

function renderCart() {
  const listEl = document.getElementById('cart-items-list');
  const summaryEl = document.getElementById('cart-summary');
  const submitBtn = document.getElementById('checkout-submit-btn');

  if (state.cart.length === 0) {
    listEl.innerHTML = '<p class="muted-text">Your bag is empty. Add items from the catalog.</p>';
    summaryEl.innerHTML = '';
    submitBtn.disabled = true;
    submitBtn.textContent = 'Place Order';
    return;
  }

  submitBtn.disabled = false;
  let subtotal = 0;
  listEl.innerHTML = state.cart
    .map((item) => {
      subtotal += item.price_inr * item.quantity;
      return `
        <div class="cart-row">
          <div>
            <strong>${escapeHtml(item.name)}</strong>
            <div class="card-sku num">${formatInr(item.price_inr)} &times; ${item.quantity}</div>
          </div>
          <div>
            <button type="button" class="btn btn-sm btn-secondary cart-dec-btn" data-id="${item.productId}" aria-label="Decrease quantity of ${escapeHtml(item.name)}">-</button>
            <button type="button" class="btn btn-sm btn-secondary cart-inc-btn" data-id="${item.productId}" aria-label="Increase quantity of ${escapeHtml(item.name)}">+</button>
          </div>
        </div>`;
    })
    .join('');

  const tax = Math.round(subtotal * 0.18);
  const total = subtotal + tax;
  summaryEl.innerHTML = `
    <div>Subtotal: <strong class="num">${formatInr(subtotal)}</strong></div>
    <div>GST (18%): <strong class="num">${formatInr(tax)}</strong></div>
    <div>Total Payable: <strong class="num">${formatInr(total)}</strong></div>
  `;
  submitBtn.textContent = `Pay ${formatInr(total)} & Confirm`;
}

async function loadOrders() {
  if (!state.token) {
    el.ordersContainer.innerHTML = '<div class="panel-card"><p>Sign in to view your order ledger.</p></div>';
    return;
  }
  const { data } = await apiFetch('/api/v1/orders');
  const orders = data.orders || [];
  if (orders.length === 0) {
    el.ordersContainer.innerHTML = '<div class="panel-card"><p>No orders placed yet.</p></div>';
    return;
  }
  el.ordersContainer.innerHTML = orders
    .map(
      (o) => `
      <article class="order-card">
        <div class="card-top">
          <div>
            <strong class="mono">${escapeHtml(o.order_code)}</strong>
            <span class="card-sku"> &middot; ${escapeHtml(o.created_at)} &middot; ${escapeHtml(o.region)}</span>
          </div>
          <span class="pill pill-ok">${escapeHtml(o.status)}</span>
        </div>
        <p class="muted-text">Delivery: ${escapeHtml(o.shipping_address)}</p>
        <ul>
          ${(o.items || []).map((it) => `<li>${escapeHtml(it.product_name)} &times; ${it.quantity} (${formatInr(it.unit_price_inr)})</li>`).join('')}
        </ul>
        <strong class="num">Total Paid: ${formatInr(o.total_inr)}</strong>
      </article>`
    )
    .join('');
}

async function refreshTelemetrySnapshot() {
  try {
    const { data } = await apiFetch('/api/v1/telemetry/summary');
    document.getElementById('hero-p95').textContent = `${data.window.p95Ms} ms`;
    document.getElementById('hero-cache').textContent = `${data.cache ? data.cache.hitRatePct : 0}%`;
    document.getElementById('hero-avail').textContent = `${data.window.availabilityPct}%`;
    updateModeUi(data.mode);
  } catch {}
}

async function openOpsView() {
  const opsModule = await import('/ops.js');
  const summary = await opsModule.renderOpsConsole({
    container: el.opsContent,
    token: state.token,
    apiFetch: async (url, opts) => (await apiFetch(url, opts)).data,
    escapeHtml
  });
  updateModeUi(summary.mode);
}

function switchView(viewName) {
  state.activeView = viewName;
  const titles = {
    store: 'Catalog | NovaCart Digital India',
    orders: 'Order Ledger | NovaCart Digital India',
    ops: 'Ops & Telemetry | NovaCart Digital India'
  };
  document.title = titles[viewName] || titles.store;
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.getElementById('view-store').classList.toggle('hidden', viewName !== 'store');
  document.getElementById('view-orders').classList.toggle('hidden', viewName !== 'orders');
  document.getElementById('view-ops').classList.toggle('hidden', viewName !== 'ops');

  if (viewName === 'orders') loadOrders();
  if (viewName === 'ops') openOpsView();
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

el.openAuthBtn.addEventListener('click', () => {
  if (state.user) {
    saveSession('', null);
    announce('Signed out.');
    if (state.activeView === 'orders' || state.activeView === 'ops') switchView(state.activeView);
    return;
  }
  document.getElementById('login-error').textContent = '';
  el.authDialog.showModal();
});

document.querySelectorAll('.demo-fill').forEach((btn) => {
  btn.addEventListener('click', () => {
    el.registerForm.classList.add('hidden');
    el.loginForm.classList.remove('hidden');
    document.getElementById('login-email').value = btn.dataset.email;
    document.getElementById('login-password').value = btn.dataset.pass;
    document.getElementById('login-submit-btn').focus();
  });
});

document.getElementById('switch-to-register-btn').addEventListener('click', () => {
  el.loginForm.classList.add('hidden');
  el.registerForm.classList.remove('hidden');
  document.getElementById('auth-dialog-title').textContent = 'Create Customer Account';
  document.getElementById('reg-name').focus();
});

document.getElementById('switch-to-login-btn').addEventListener('click', () => {
  el.registerForm.classList.add('hidden');
  el.loginForm.classList.remove('hidden');
  document.getElementById('auth-dialog-title').textContent = 'Sign In to NovaCart';
  document.getElementById('login-email').focus();
});

el.loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const submitBtn = document.getElementById('login-submit-btn');
  const errEl = document.getElementById('login-error');
  errEl.textContent = '';
  submitBtn.disabled = true;
  try {
    const fd = new FormData(el.loginForm);
    const { data } = await apiFetch('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') })
    });
    saveSession(data.token, data.user);
    el.authDialog.close();
    announce(`Signed in as ${data.user.name} (${data.user.role}).`);
    if (state.activeView === 'orders' || state.activeView === 'ops') switchView(state.activeView);
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    submitBtn.disabled = false;
  }
});

el.registerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const submitBtn = document.getElementById('register-submit-btn');
  const errEl = document.getElementById('register-error');
  errEl.textContent = '';
  submitBtn.disabled = true;
  try {
    const fd = new FormData(el.registerForm);
    const { data } = await apiFetch('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: fd.get('name'),
        email: fd.get('email'),
        password: fd.get('password'),
        region: fd.get('region')
      })
    });
    saveSession(data.token, data.user);
    el.authDialog.close();
    announce(`Account created and signed in as ${data.user.name}.`);
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    submitBtn.disabled = false;
  }
});

el.filterForm.addEventListener('submit', (e) => {
  e.preventDefault();
  loadProducts().then(refreshTelemetrySnapshot);
});

el.productGrid.addEventListener('click', (e) => {
  const btn = e.target.closest('.add-to-cart-btn');
  if (!btn) return;
  const pid = Number(btn.dataset.id);
  const product = state.products.find((p) => p.id === pid);
  if (!product) return;
  const existing = state.cart.find((c) => c.productId === pid);
  if (existing) {
    if (existing.quantity < product.stock) existing.quantity += 1;
  } else {
    state.cart.push({ productId: pid, name: product.name, price_inr: product.price_inr, quantity: 1 });
  }
  saveCart();
  announce(`Added ${product.name} to bag.`);
});

el.openCartBtn.addEventListener('click', () => {
  document.getElementById('checkout-error').textContent = '';
  renderCart();
  el.cartDialog.showModal();
});

document.getElementById('cart-items-list').addEventListener('click', (e) => {
  const incBtn = e.target.closest('.cart-inc-btn');
  const decBtn = e.target.closest('.cart-dec-btn');
  if (incBtn) {
    const item = state.cart.find((c) => c.productId === Number(incBtn.dataset.id));
    if (item) item.quantity += 1;
    saveCart();
    renderCart();
  } else if (decBtn) {
    const idx = state.cart.findIndex((c) => c.productId === Number(decBtn.dataset.id));
    if (idx >= 0) {
      state.cart[idx].quantity -= 1;
      if (state.cart[idx].quantity <= 0) state.cart.splice(idx, 1);
      saveCart();
      renderCart();
    }
  }
});

document.getElementById('clear-cart-btn').addEventListener('click', () => {
  state.cart = [];
  saveCart();
  renderCart();
});

el.checkoutForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('checkout-error');
  const submitBtn = document.getElementById('checkout-submit-btn');
  errEl.textContent = '';
  if (!state.token) {
    el.cartDialog.close();
    el.authDialog.showModal();
    announce('Please sign in first to complete checkout.');
    return;
  }
  submitBtn.disabled = true;
  try {
    const fd = new FormData(el.checkoutForm);
    const idempotencyKey = crypto.randomUUID();
    const { data } = await apiFetch('/api/v1/orders', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({
        items: state.cart.map((c) => ({ productId: c.productId, quantity: c.quantity })),
        shippingAddress: fd.get('shippingAddress')
      })
    });
    state.cart = [];
    saveCart();
    el.cartDialog.close();
    announce(`Order ${data.order.order_code} confirmed!`);
    await loadProducts();
    await refreshTelemetrySnapshot();
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    submitBtn.disabled = false;
  }
});

el.openAdminProductBtn.addEventListener('click', () => {
  document.getElementById('product-error').textContent = '';
  el.productDialog.showModal();
});

el.addProductForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('product-error');
  const submitBtn = document.getElementById('product-submit-btn');
  errEl.textContent = '';
  submitBtn.disabled = true;
  try {
    const fd = new FormData(el.addProductForm);
    await apiFetch('/api/v1/products', {
      method: 'POST',
      body: JSON.stringify({
        sku: fd.get('sku'),
        name: fd.get('name'),
        category: fd.get('category'),
        price_inr: Number(fd.get('price_inr')),
        stock: Number(fd.get('stock')),
        description: fd.get('description')
      })
    });
    el.addProductForm.reset();
    el.productDialog.close();
    announce('New SKU published and catalog cache invalidated.');
    await loadProducts();
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    submitBtn.disabled = false;
  }
});

document.getElementById('refresh-orders-btn').addEventListener('click', loadOrders);

document.getElementById('toggle-mode-btn').addEventListener('click', async () => {
  if (!state.token) {
    el.authDialog.showModal();
    announce('Sign in as Ops Engineer or Admin to toggle mode.');
    return;
  }
  const nextMode = state.mode === 'optimized' ? 'baseline' : 'optimized';
  try {
    const { data } = await apiFetch('/api/v1/ops/mode', {
      method: 'POST',
      body: JSON.stringify({ mode: nextMode })
    });
    updateModeUi(data.mode);
    announce(`Switched server optimization mode to ${data.mode}.`);
    await openOpsView();
    await refreshTelemetrySnapshot();
  } catch (err) {
    announce(err.message);
  }
});

document.getElementById('run-benchmark-btn').addEventListener('click', async () => {
  if (!state.token) {
    el.authDialog.showModal();
    announce('Sign in as Ops Engineer or Admin to execute live benchmark.');
    return;
  }
  const btn = document.getElementById('run-benchmark-btn');
  btn.disabled = true;
  btn.textContent = 'Running...';
  try {
    const { data } = await apiFetch('/api/v1/ops/benchmark', {
      method: 'POST',
      body: JSON.stringify({ iterations: 80 })
    });
    const opsModule = await import('/ops.js');
    await openOpsView();
    const target = document.getElementById('benchmark-output');
    if (target) opsModule.renderBenchmarkCard(target, data);
    announce(`Benchmark complete: p95 latency reduced by ${data.delta.p95LatencyReductionPct}%.`);
  } catch (err) {
    announce(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run Before/After Benchmark';
  }
});

[el.authDialog, el.cartDialog, el.productDialog].forEach(wireDialogLightDismiss);
updateSessionUi();
saveCart();
loadProducts().then(refreshTelemetrySnapshot);
