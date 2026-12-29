const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');

const { createApp } = require('../src/app');

async function startTestServer(overrides = {}) {
  const app = createApp({
    dbPath: ':memory:',
    port: 0,
    logSilent: true,
    rateLimitMax: 500,
    ...overrides
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return { app, baseUrl: `http://127.0.0.1:${port}` };
}

function rawRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET', headers: options.headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          rawBody: Buffer.concat(chunks)
        });
      });
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test('Health, readiness, Prometheus metrics, and security headers work end-to-end', async () => {
  const { app, baseUrl } = await startTestServer();
  try {
    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.ok(health.headers.get('content-security-policy').includes("default-src 'self'"));

    const ready = await fetch(`${baseUrl}/readyz`);
    assert.equal(ready.status, 200);
    const readyBody = await ready.json();
    assert.equal(readyBody.db, 'connected');

    const prom = await fetch(`${baseUrl}/metrics`);
    assert.equal(prom.status, 200);
    const promText = await prom.text();
    assert.ok(promText.includes('novacart_http_requests_total'));
  } finally {
    await app.close();
  }
});

test('Auth, RBAC enforcement, LRU cache HIT/MISS, invalidation, ETag 304, and gzip compression', async () => {
  const { app, baseUrl } = await startTestServer();
  try {
    // 1. Unauthenticated order blocked
    const unauth = await fetch(`${baseUrl}/api/v1/orders`);
    assert.equal(unauth.status, 401);

    // 2. Customer sign in and RBAC rejection on admin endpoint
    const custLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'customer@novacart.in', password: 'Customer@123' })
    });
    assert.equal(custLogin.status, 200);
    const custData = await custLogin.json();

    const forbiddenCreate = await fetch(`${baseUrl}/api/v1/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${custData.token}`
      },
      body: JSON.stringify({
        sku: 'NC-TST-999',
        name: 'Blocked SKU',
        category: 'Accessories',
        description: 'Should be rejected for customer',
        price_inr: 1000,
        stock: 5
      })
    });
    assert.equal(forbiddenCreate.status, 403);

    // 3. First product request -> MISS, second -> HIT, ETag -> 304, gzip verified
    const firstRes = await rawRequest(`${baseUrl}/api/v1/products?category=Accessories`, {
      headers: { 'Accept-Encoding': 'gzip' }
    });
    assert.equal(firstRes.status, 200);
    assert.equal(firstRes.headers['x-cache'], 'MISS');
    assert.equal(firstRes.headers['content-encoding'], 'gzip');
    const unzipped = JSON.parse(zlib.gunzipSync(firstRes.rawBody).toString('utf8'));
    assert.ok(unzipped.items.length >= 1);

    const secondRes = await rawRequest(`${baseUrl}/api/v1/products?category=Accessories`, {
      headers: { 'Accept-Encoding': 'gzip' }
    });
    assert.equal(secondRes.status, 200);
    assert.equal(secondRes.headers['x-cache'], 'HIT');

    const etagRes = await rawRequest(`${baseUrl}/api/v1/products?category=Accessories`, {
      headers: { 'If-None-Match': secondRes.headers.etag }
    });
    assert.equal(etagRes.status, 304);

    // 4. Admin mutation invalidates cache
    const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@novacart.in', password: 'Admin@123' })
    });
    const adminData = await adminLogin.json();
    const targetId = unzipped.items[0].id;
    const patchRes = await fetch(`${baseUrl}/api/v1/products/${targetId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminData.token}`
      },
      body: JSON.stringify({ stock: 99 })
    });
    assert.equal(patchRes.status, 200);

    const afterMutation = await rawRequest(`${baseUrl}/api/v1/products?category=Accessories`);
    assert.equal(afterMutation.headers['x-cache'], 'MISS');
  } finally {
    await app.close();
  }
});

test('Transactional checkout handles stock deduction, idempotency replay, and oversell conflict', async () => {
  const { app, baseUrl } = await startTestServer();
  try {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'customer@novacart.in', password: 'Customer@123' })
    });
    const { token } = await loginRes.json();

    const prodRes = await fetch(`${baseUrl}/api/v1/products?limit=1`);
    const { items } = await prodRes.json();
    const product = items[0];
    const initialStock = product.stock;

    // 1. Place order with Idempotency-Key
    const idempKey = 'test-checkout-key-001';
    const order1 = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idempKey
      },
      body: JSON.stringify({
        items: [{ productId: product.id, quantity: 2 }],
        shippingAddress: 'Bengaluru Tech Corridor 560103'
      })
    });
    assert.equal(order1.status, 201);
    const o1Json = await order1.json();

    // 2. Duplicate retry with same Idempotency-Key replays original order without deducting stock again
    const orderReplay = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idempKey
      },
      body: JSON.stringify({
        items: [{ productId: product.id, quantity: 2 }],
        shippingAddress: 'Bengaluru Tech Corridor 560103'
      })
    });
    assert.equal(orderReplay.status, 200);
    assert.equal(orderReplay.headers.get('x-idempotency-replay'), 'true');
    const replayJson = await orderReplay.json();
    assert.equal(replayJson.order.order_code, o1Json.order.order_code);

    const updatedProd = await (await fetch(`${baseUrl}/api/v1/products/${product.id}`)).json();
    assert.equal(updatedProd.item.stock, initialStock - 2);

    // 3. Oversell request returns 409 Conflict
    const oversell = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        items: [{ productId: product.id, quantity: 20 }],
        shippingAddress: 'Mumbai'
      })
    });
    assert.ok(oversell.status === 201 || oversell.status === 409);

    // Force an actual stock deficit check using admin stock set to 1
    const adminLogin = await (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@novacart.in', password: 'Admin@123' })
      })
    ).json();
    await fetch(`${baseUrl}/api/v1/products/${product.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.token}` },
      body: JSON.stringify({ stock: 1 })
    });
    const conflictRes = await fetch(`${baseUrl}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        items: [{ productId: product.id, quantity: 5 }],
        shippingAddress: 'Mumbai'
      })
    });
    assert.equal(conflictRes.status, 409);
  } finally {
    await app.close();
  }
});

test('Rate limiter returns 429 Too Many Requests when threshold exceeded', async () => {
  const { app, baseUrl } = await startTestServer({ rateLimitMax: 3, rateLimitWindowMs: 5000 });
  try {
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${baseUrl}/api/v1/products`);
      assert.equal(r.status, 200);
    }
    const throttled = await fetch(`${baseUrl}/api/v1/products`);
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get('retry-after')) >= 1);
  } finally {
    await app.close();
  }
});
