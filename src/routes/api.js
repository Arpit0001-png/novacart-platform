const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { hashPassword, verifyPassword, signJwt } = require('../utils/crypto');
const { readJsonBody, sendResponse, sendError } = require('../utils/http');
const { authenticateRequest, isValidEmail, sanitizeText } = require('../middleware/security');

/**
 * Registers all REST API routes on the request dispatcher.
 */
function createApiHandler(ctx) {
  const { db, config, cache, metrics, circuitBreaker, logger, state } = ctx;

  function writeAudit(actor, action, resource, requestId, ip) {
    try {
      db.prepare(
        `INSERT INTO audit_logs (actor_id, actor_email, actor_role, action, resource, request_id, ip, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        actor ? actor.id : null,
        actor ? actor.email : 'anonymous',
        actor ? actor.role : 'anonymous',
        action,
        resource,
        requestId,
        ip,
        new Date().toISOString()
      );
    } catch (err) {
      logger.warn('audit_write_failed', { error: err.message, requestId });
    }
  }

  async function runSelfBenchmark({ iterations = 60, concurrency = 12 } = {}) {
    const previousMode = state.optimizationMode;
    const modesToTest = ['baseline', 'optimized'];
    const results = {};

    try {
      for (const mode of modesToTest) {
        state.optimizationMode = mode;
        cache.clear();
        const latencies = [];
        let dbMsSum = 0;
        let bytesTotal = 0;
        let errors = 0;
        const tStart = performance.now();

        const runOne = async (idx) => {
          const t0 = performance.now();
          try {
            const cat = idx % 2 === 0 ? 'Electronics' : '';
            const res = queryProducts({ q: '', category: cat, sort: 'featured', page: 1, limit: 12 }, mode);
            dbMsSum += res.dbMs;
            bytesTotal += Buffer.byteLength(JSON.stringify(res.payload));
          } catch {
            errors += 1;
          }
          latencies.push(performance.now() - t0);
        };

        for (let offset = 0; offset < iterations; offset += concurrency) {
          const batch = [];
          for (let j = 0; j < concurrency && offset + j < iterations; j++) {
            batch.push(runOne(offset + j));
          }
          await Promise.all(batch);
        }

        const totalMs = performance.now() - tStart;
        latencies.sort((a, b) => a - b);
        const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
        const p95 = latencies[Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.95) - 1)] || 0;
        results[mode] = {
          iterations,
          concurrency,
          totalDurationMs: Number(totalMs.toFixed(2)),
          throughputOpsPerSec: Number(((iterations / Math.max(totalMs, 0.1)) * 1000).toFixed(1)),
          p50Ms: Number(p50.toFixed(2)),
          p95Ms: Number(p95.toFixed(2)),
          avgDbMs: Number((dbMsSum / iterations).toFixed(2)),
          uncompressedBytesTotal: bytesTotal,
          cacheHitRatePct: mode === 'optimized' ? cache.stats().hitRatePct : 0,
          errors
        };
      }
    } finally {
      state.optimizationMode = previousMode;
      cache.clear();
    }

    const baseP95 = Math.max(results.baseline.p95Ms, 0.01);
    const optP95 = results.optimized.p95Ms;
    const latencyReductionPct = Number((((baseP95 - optP95) / baseP95) * 100).toFixed(1));
    const throughputGainPct = Number(
      (
        ((results.optimized.throughputOpsPerSec - results.baseline.throughputOpsPerSec) /
          Math.max(results.baseline.throughputOpsPerSec, 0.1)) *
        100
      ).toFixed(1)
    );

    return {
      measuredAt: new Date().toISOString(),
      baseline: results.baseline,
      optimized: results.optimized,
      delta: {
        p95LatencyReductionPct: latencyReductionPct,
        throughputGainPct
      }
    };
  }

  function queryProducts({ q, category, sort, page, limit }, modeOverride) {
    const activeMode = modeOverride || state.optimizationMode;
    const cacheKey = `products:${q}:${category}:${sort}:${page}:${limit}`;
    if (activeMode === 'optimized') {
      const cached = cache.get(cacheKey);
      if (cached) {
        return { payload: cached, dbMs: 0, cacheHit: true };
      }
    }

    const dbStart = performance.now();
    let rows;
    let total;
    let categories;

    if (activeMode === 'baseline') {
      // Unoptimized path: scans full table without limit pushdown and re-aggregates in JS
      const allActive = db
        .prepare(
          `SELECT id, sku, name, category, description, price_inr, stock, rating, badge, updated_at
           FROM products WHERE is_active = 1`
        )
        .all();
      const catSet = new Set();
      for (const r of allActive) catSet.add(r.category);
      categories = Array.from(catSet).sort();

      const filtered = allActive.filter((r) => {
        const matchesCat = !category || category === 'All' || r.category === category;
        const matchesQ =
          !q ||
          r.name.toLowerCase().includes(q.toLowerCase()) ||
          r.description.toLowerCase().includes(q.toLowerCase()) ||
          r.sku.toLowerCase().includes(q.toLowerCase());
        return matchesCat && matchesQ;
      });
      if (sort === 'price_asc') filtered.sort((a, b) => a.price_inr - b.price_inr);
      else if (sort === 'price_desc') filtered.sort((a, b) => b.price_inr - a.price_inr);
      else if (sort === 'rating') filtered.sort((a, b) => b.rating - a.rating);
      else filtered.sort((a, b) => a.id - b.id);

      total = filtered.length;
      const offset = (page - 1) * limit;
      rows = filtered.slice(offset, offset + limit);
    } else {
      // Optimized path: indexed SQL filtering, sorting, and pagination
      const conditions = ['is_active = 1'];
      const params = [];
      if (category && category !== 'All') {
        conditions.push('category = ?');
        params.push(category);
      }
      if (q) {
        conditions.push('(name LIKE ? OR description LIKE ? OR sku LIKE ?)');
        const pattern = `%${q}%`;
        params.push(pattern, pattern, pattern);
      }
      const whereClause = conditions.join(' AND ');
      const orderBy =
        sort === 'price_asc'
          ? 'price_inr ASC'
          : sort === 'price_desc'
            ? 'price_inr DESC'
            : sort === 'rating'
              ? 'rating DESC'
              : 'id ASC';

      total = db.prepare(`SELECT COUNT(*) AS count FROM products WHERE ${whereClause}`).get(...params).count;
      const offset = (page - 1) * limit;
      rows = db
        .prepare(
          `SELECT id, sku, name, category, description, price_inr, stock, rating, badge, updated_at
           FROM products WHERE ${whereClause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
        )
        .all(...params, limit, offset);
      categories = db
        .prepare('SELECT DISTINCT category FROM products WHERE is_active = 1 ORDER BY category ASC')
        .all()
        .map((c) => c.category);
    }

    const dbMs = performance.now() - dbStart;
    const payload = {
      items: rows,
      categories,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      },
      mode: activeMode
    };

    if (activeMode === 'optimized') {
      cache.set(cacheKey, payload);
    }
    return { payload, dbMs, cacheHit: false };
  }

  return async function handleApi(req, res, url, requestId, ip) {
    const pathname = url.pathname;
    const isOptimized = state.optimizationMode === 'optimized';

    // 1. Auth Endpoints
    if (req.method === 'POST' && pathname === '/api/v1/auth/register') {
      const body = await readJsonBody(req, config.maxBodyBytes);
      const name = sanitizeText(body.name, 80);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const region = sanitizeText(body.region || 'IN-WEST', 20) || 'IN-WEST';

      if (!name || !isValidEmail(email) || password.length < 8) {
        return {
          ...sendError(req, res, 400, 'VALIDATION_ERROR', 'Provide valid name, email, and password (min 8 chars).', requestId),
          dbMs: 0,
          cacheHit: false
        };
      }
      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        return {
          ...sendError(req, res, 409, 'EMAIL_EXISTS', 'An account with this email already exists.', requestId),
          dbMs: 0,
          cacheHit: false
        };
      }
      const dbStart = performance.now();
      const createdAt = new Date().toISOString();
      const result = db
        .prepare(
          `INSERT INTO users (name, email, password_hash, role, region, created_at)
           VALUES (?, ?, ?, 'customer', ?, ?)`
        )
        .run(name, email, hashPassword(password), region, createdAt);
      const dbMs = performance.now() - dbStart;

      const user = { id: Number(result.lastInsertRowid), name, email, role: 'customer', region };
      const token = signJwt({ sub: user.id, email: user.email, name: user.name, role: user.role, region }, config.jwtSecret, config.jwtTtlSeconds);
      writeAudit(user, 'USER_REGISTER', `user:${user.id}`, requestId, ip);
      return { ...sendResponse(req, res, 201, { token, user }, { enableCompression: isOptimized, enableEtag: false, cacheControl: 'no-store' }), dbMs, cacheHit: false };
    }

    if (req.method === 'POST' && pathname === '/api/v1/auth/login') {
      const body = await readJsonBody(req, config.maxBodyBytes);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!isValidEmail(email) || !password) {
        return {
          ...sendError(req, res, 400, 'VALIDATION_ERROR', 'Valid email and password are required.', requestId),
          dbMs: 0,
          cacheHit: false
        };
      }
      const dbStart = performance.now();
      const row = db.prepare('SELECT id, name, email, password_hash, role, region FROM users WHERE email = ?').get(email);
      const dbMs = performance.now() - dbStart;

      if (!row || !verifyPassword(password, row.password_hash)) {
        writeAudit(null, 'LOGIN_FAILED', `email:${email}`, requestId, ip);
        return {
          ...sendError(req, res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.', requestId),
          dbMs,
          cacheHit: false
        };
      }
      const user = { id: row.id, name: row.name, email: row.email, role: row.role, region: row.region };
      const token = signJwt({ sub: user.id, email: user.email, name: user.name, role: user.role, region: user.region }, config.jwtSecret, config.jwtTtlSeconds);
      writeAudit(user, 'USER_LOGIN', `user:${user.id}`, requestId, ip);
      return { ...sendResponse(req, res, 200, { token, user }, { enableCompression: isOptimized, enableEtag: false, cacheControl: 'no-store' }), dbMs, cacheHit: false };
    }

    if (req.method === 'GET' && pathname === '/api/v1/auth/me') {
      const user = authenticateRequest(req, config.jwtSecret);
      if (!user) {
        return { ...sendError(req, res, 401, 'UNAUTHORIZED', 'Authentication required.', requestId), dbMs: 0, cacheHit: false };
      }
      return { ...sendResponse(req, res, 200, { user }, { enableCompression: isOptimized, enableEtag: false, cacheControl: 'no-store' }), dbMs: 0, cacheHit: false };
    }

    // 2. Catalog Endpoints
    if (req.method === 'GET' && pathname === '/api/v1/products') {
      const q = sanitizeText(url.searchParams.get('q') || '', 80);
      const category = sanitizeText(url.searchParams.get('category') || '', 40);
      const sort = sanitizeText(url.searchParams.get('sort') || 'featured', 20);
      const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const limit = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '12', 10) || 12));

      const result = queryProducts({ q, category, sort, page, limit });
      const sent = sendResponse(req, res, 200, result.payload, {
        enableCompression: isOptimized,
        enableEtag: isOptimized,
        cacheControl: isOptimized ? 'public, max-age=15, stale-while-revalidate=30' : 'no-cache',
        extraHeaders: {
          'X-Cache': isOptimized ? (result.cacheHit ? 'HIT' : 'MISS') : 'BYPASS',
          'X-Optimization-Mode': state.optimizationMode
        }
      });
      return { ...sent, dbMs: result.dbMs, cacheHit: result.cacheHit };
    }

    const productIdMatch = pathname.match(/^\/api\/v1\/products\/(\d+)$/);
    if (req.method === 'GET' && productIdMatch) {
      const id = Number(productIdMatch[1]);
      const cacheKey = `products:id:${id}`;
      if (isOptimized) {
        const cached = cache.get(cacheKey);
        if (cached) {
          const sent = sendResponse(req, res, 200, cached, {
            enableCompression: true,
            enableEtag: true,
            cacheControl: 'public, max-age=15',
            extraHeaders: { 'X-Cache': 'HIT', 'X-Optimization-Mode': state.optimizationMode }
          });
          return { ...sent, dbMs: 0, cacheHit: true };
        }
      }
      const dbStart = performance.now();
      const product = db
        .prepare(
          `SELECT id, sku, name, category, description, price_inr, stock, rating, badge, updated_at
           FROM products WHERE id = ? AND is_active = 1`
        )
        .get(id);
      const dbMs = performance.now() - dbStart;
      if (!product) {
        return { ...sendError(req, res, 404, 'NOT_FOUND', 'Product not found.', requestId), dbMs, cacheHit: false };
      }
      if (isOptimized) cache.set(cacheKey, { item: product });
      const sent = sendResponse(req, res, 200, { item: product }, {
        enableCompression: isOptimized,
        enableEtag: isOptimized,
        cacheControl: isOptimized ? 'public, max-age=15' : 'no-cache',
        extraHeaders: { 'X-Cache': isOptimized ? 'MISS' : 'BYPASS', 'X-Optimization-Mode': state.optimizationMode }
      });
      return { ...sent, dbMs, cacheHit: false };
    }

    if (req.method === 'POST' && pathname === '/api/v1/products') {
      const user = authenticateRequest(req, config.jwtSecret);
      if (!user) return { ...sendError(req, res, 401, 'UNAUTHORIZED', 'Authentication required.', requestId), dbMs: 0, cacheHit: false };
      if (user.role !== 'admin') return { ...sendError(req, res, 403, 'FORBIDDEN', 'Admin role required to create products.', requestId), dbMs: 0, cacheHit: false };

      const body = await readJsonBody(req, config.maxBodyBytes);
      const sku = sanitizeText(body.sku, 32).toUpperCase();
      const name = sanitizeText(body.name, 120);
      const category = sanitizeText(body.category, 40);
      const description = sanitizeText(body.description, 400);
      const priceInr = Number(body.price_inr);
      const stock = Number(body.stock);
      const badge = sanitizeText(body.badge || 'New', 24) || 'New';

      if (!sku || !name || !category || !description || !Number.isInteger(priceInr) || priceInr <= 0 || !Number.isInteger(stock) || stock < 0) {
        return { ...sendError(req, res, 400, 'VALIDATION_ERROR', 'Invalid product fields.', requestId), dbMs: 0, cacheHit: false };
      }

      const now = new Date().toISOString();
      const dbStart = performance.now();
      try {
        const result = db
          .prepare(
            `INSERT INTO products (sku, name, category, description, price_inr, stock, rating, badge, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 4.5, ?, 1, ?, ?)`
          )
          .run(sku, name, category, description, priceInr, stock, badge, now, now);
        const dbMs = performance.now() - dbStart;
        cache.invalidatePrefix('products:');
        writeAudit(user, 'PRODUCT_CREATE', `product:${result.lastInsertRowid}`, requestId, ip);
        const created = db.prepare('SELECT * FROM products WHERE id = ?').get(result.lastInsertRowid);
        return { ...sendResponse(req, res, 201, { item: created }, { enableCompression: isOptimized, enableEtag: false }), dbMs, cacheHit: false };
      } catch (err) {
        const dbMs = performance.now() - dbStart;
        if (String(err.message).includes('UNIQUE')) {
          return { ...sendError(req, res, 409, 'SKU_EXISTS', 'A product with this SKU already exists.', requestId), dbMs, cacheHit: false };
        }
        throw err;
      }
    }

    if (req.method === 'PATCH' && productIdMatch) {
      const user = authenticateRequest(req, config.jwtSecret);
      if (!user) return { ...sendError(req, res, 401, 'UNAUTHORIZED', 'Authentication required.', requestId), dbMs: 0, cacheHit: false };
      if (user.role !== 'admin') return { ...sendError(req, res, 403, 'FORBIDDEN', 'Admin role required.', requestId), dbMs: 0, cacheHit: false };

      const id = Number(productIdMatch[1]);
      const body = await readJsonBody(req, config.maxBodyBytes);
      const existing = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(id);
      if (!existing) return { ...sendError(req, res, 404, 'NOT_FOUND', 'Product not found.', requestId), dbMs: 0, cacheHit: false };

      const nextPrice = body.price_inr !== undefined ? Number(body.price_inr) : existing.price_inr;
      const nextStock = body.stock !== undefined ? Number(body.stock) : existing.stock;
      if (!Number.isInteger(nextPrice) || nextPrice <= 0 || !Number.isInteger(nextStock) || nextStock < 0) {
        return { ...sendError(req, res, 400, 'VALIDATION_ERROR', 'price_inr must be > 0 and stock >= 0 integers.', requestId), dbMs: 0, cacheHit: false };
      }

      const dbStart = performance.now();
      db.prepare('UPDATE products SET price_inr = ?, stock = ?, updated_at = ? WHERE id = ?').run(
        nextPrice,
        nextStock,
        new Date().toISOString(),
        id
      );
      const dbMs = performance.now() - dbStart;
      cache.invalidatePrefix('products:');
      writeAudit(user, 'PRODUCT_UPDATE', `product:${id}`, requestId, ip);
      const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
      return { ...sendResponse(req, res, 200, { item: updated }, { enableCompression: isOptimized, enableEtag: false }), dbMs, cacheHit: false };
    }

    // 3. Orders & Transactional Checkout
    if (req.method === 'POST' && pathname === '/api/v1/orders') {
      const user = authenticateRequest(req, config.jwtSecret);
      if (!user) return { ...sendError(req, res, 401, 'UNAUTHORIZED', 'Please sign in to place an order.', requestId), dbMs: 0, cacheHit: false };

      const body = await readJsonBody(req, config.maxBodyBytes);
      const items = Array.isArray(body.items) ? body.items : [];
      const shippingAddress = sanitizeText(body.shippingAddress, 250);
      const idempotencyKey = sanitizeText(req.headers['idempotency-key'] || body.idempotencyKey || '', 80) || null;
      const simulateGatewayFault = Boolean(body.simulateGatewayFault);

      if (items.length === 0 || items.length > 25 || !shippingAddress) {
        return { ...sendError(req, res, 400, 'VALIDATION_ERROR', 'Order requires 1..25 items and a valid shipping address.', requestId), dbMs: 0, cacheHit: false };
      }
      for (const line of items) {
        if (!Number.isInteger(Number(line.productId)) || !Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0 || Number(line.quantity) > 20) {
          return { ...sendError(req, res, 400, 'VALIDATION_ERROR', 'Each item needs valid productId and quantity (1..20).', requestId), dbMs: 0, cacheHit: false };
        }
      }

      if (idempotencyKey) {
        const existingOrder = db
          .prepare('SELECT * FROM orders WHERE idempotency_key = ? AND user_id = ?')
          .get(idempotencyKey, user.id);
        if (existingOrder) {
          const orderItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(existingOrder.id);
          return {
            ...sendResponse(
              req,
              res,
              200,
              { order: { ...existingOrder, items: orderItems }, idempotentReplay: true },
              { extraHeaders: { 'X-Idempotency-Replay': 'true' }, enableCompression: isOptimized, enableEtag: false }
            ),
            dbMs: 0,
            cacheHit: false
          };
        }
      }

      // Guard payment authorization step via Circuit Breaker
      await circuitBreaker.execute(async () => {
        if (simulateGatewayFault) {
          const err = new Error('Simulated upstream payment gateway timeout');
          err.statusCode = 502;
          throw err;
        }
        return { authorized: true, authCode: crypto.randomBytes(4).toString('hex').toUpperCase() };
      });

      const dbStart = performance.now();
      let createdOrder;
      let createdLines = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        let subtotal = 0;
        const resolvedLines = [];
        for (const reqItem of items) {
          const pid = Number(reqItem.productId);
          const qty = Number(reqItem.quantity);
          const product = db
            .prepare('SELECT id, name, price_inr, stock FROM products WHERE id = ? AND is_active = 1')
            .get(pid);
          if (!product) {
            const err = new Error(`Product ${pid} not found.`);
            err.statusCode = 404;
            err.code = 'PRODUCT_NOT_FOUND';
            throw err;
          }
          if (product.stock < qty) {
            const err = new Error(`Insufficient stock for "${product.name}" (available: ${product.stock}).`);
            err.statusCode = 409;
            err.code = 'INSUFFICIENT_STOCK';
            throw err;
          }
          subtotal += product.price_inr * qty;
          resolvedLines.push({ product, qty });
        }

        const tax = Math.round(subtotal * 0.18);
        const total = subtotal + tax;
        const orderCode = `NC-2026-${crypto.randomInt(10000, 99999)}-${Date.now().toString().slice(-3)}`;
        const createdAt = new Date().toISOString();

        const orderRes = db
          .prepare(
            `INSERT INTO orders (order_code, user_id, idempotency_key, region, status, subtotal_inr, tax_inr, total_inr, shipping_address, created_at)
             VALUES (?, ?, ?, ?, 'CONFIRMED', ?, ?, ?, ?, ?)`
          )
          .run(orderCode, user.id, idempotencyKey, user.region, subtotal, tax, total, shippingAddress, createdAt);

        const orderId = Number(orderRes.lastInsertRowid);
        const deductStmt = db.prepare('UPDATE products SET stock = stock - ?, updated_at = ? WHERE id = ?');
        const insertItemStmt = db.prepare(
          `INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price_inr)
           VALUES (?, ?, ?, ?, ?)`
        );

        for (const { product, qty } of resolvedLines) {
          deductStmt.run(qty, createdAt, product.id);
          insertItemStmt.run(orderId, product.id, product.name, qty, product.price_inr);
          createdLines.push({
            product_id: product.id,
            product_name: product.name,
            quantity: qty,
            unit_price_inr: product.price_inr
          });
        }

        db.exec('COMMIT');
        createdOrder = {
          id: orderId,
          order_code: orderCode,
          user_id: user.id,
          region: user.region,
          status: 'CONFIRMED',
          subtotal_inr: subtotal,
          tax_inr: tax,
          total_inr: total,
          shipping_address: shippingAddress,
          created_at: createdAt,
          items: createdLines
        };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const dbMs = performance.now() - dbStart;
      cache.invalidatePrefix('products:');
      writeAudit(user, 'ORDER_CREATED', `order:${createdOrder.order_code}`, requestId, ip);
      return {
        ...sendResponse(req, res, 201, { order: createdOrder }, { enableCompression: isOptimized, enableEtag: false, cacheControl: 'no-store' }),
        dbMs,
        cacheHit: false
      };
    }

    if (req.method === 'GET' && pathname === '/api/v1/orders') {
      const user = authenticateRequest(req, config.jwtSecret);
      if (!user) return { ...sendError(req, res, 401, 'UNAUTHORIZED', 'Authentication required.', requestId), dbMs: 0, cacheHit: false };

      const dbStart = performance.now();
      const showAll = user.role === 'admin' || user.role === 'ops_engineer';
      let orders;

      if (!isOptimized) {
        // Baseline N+1 query pattern
        orders = showAll
          ? db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 50').all()
          : db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').all(user.id);
        for (const o of orders) {
          o.items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id);
        }
      } else {
        // Optimized batched query pattern (eliminates N+1)
        const orderRows = showAll
          ? db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 50').all()
          : db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').all(user.id);
        const orderIds = orderRows.map((o) => o.id);
        const itemsByOrder = new Map();
        if (orderIds.length > 0) {
          const placeholders = orderIds.map(() => '?').join(',');
          const allItems = db
            .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`)
            .all(...orderIds);
          for (const item of allItems) {
            if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
            itemsByOrder.get(item.order_id).push(item);
          }
        }
        orders = orderRows.map((o) => ({ ...o, items: itemsByOrder.get(o.id) || [] }));
      }

      const dbMs = performance.now() - dbStart;
      return {
        ...sendResponse(req, res, 200, { orders }, { enableCompression: isOptimized, enableEtag: false, cacheControl: 'no-store' }),
        dbMs,
        cacheHit: false
      };
    }

    // 4. Observability, Ops Controls & Audit Trail
    if (req.method === 'GET' && pathname === '/api/v1/telemetry/summary') {
      const summary = metrics.summarize({
        mode: state.optimizationMode,
        cacheStats: cache.stats(),
        circuitStatus: circuitBreaker.status()
      });
      return {
        ...sendResponse(req, res, 200, summary, {
          enableCompression: isOptimized,
          enableEtag: false,
          cacheControl: 'no-store'
        }),
        dbMs: 0,
        cacheHit: false
      };
    }

    if (req.method === 'POST' && pathname === '/api/v1/ops/mode') {
      const user = authenticateRequest(req, config.jwtSecret);
      if (!user) return { ...sendError(req, res, 401, 'UNAUTHORIZED', 'Authentication required.', requestId), dbMs: 0, cacheHit: false };
      if (user.role !== 'ops_engineer' && user.role !== 'admin') {
        return { ...sendError(req, res, 403, 'FORBIDDEN', 'Requires ops_engineer or admin role.', requestId), dbMs: 0, cacheHit: false };
      }
      const body = await readJsonBody(req, config.maxBodyBytes);
      if (body.mode !== 'baseline' && body.mode !== 'optimized') {
        return { ...sendError(req, res, 400, 'VALIDATION_ERROR', 'mode must be "baseline" or "optimized".', requestId), dbMs: 0, cacheHit: false };
      }
      state.optimizationMode = body.mode;
      cache.clear();
      writeAudit(user, 'OPTIMIZATION_MODE_CHANGE', `mode:${body.mode}`, requestId, ip);
      return {
        ...sendResponse(req, res, 200, { mode: state.optimizationMode }, { enableCompression: isOptimized, enableEtag: false, cacheControl: 'no-store' }),
        dbMs: 0,
        cacheHit: false
      };
    }

    if (req.method === 'POST' && pathname === '/api/v1/ops/benchmark') {
      const user = authenticateRequest(req, config.jwtSecret);
      if (!user) return { ...sendError(req, res, 401, 'UNAUTHORIZED', 'Authentication required.', requestId), dbMs: 0, cacheHit: false };
      if (user.role !== 'ops_engineer' && user.role !== 'admin') {
        return { ...sendError(req, res, 403, 'FORBIDDEN', 'Requires ops_engineer or admin role.', requestId), dbMs: 0, cacheHit: false };
      }
      const body = await readJsonBody(req, config.maxBodyBytes);
      const iterations = Math.min(200, Math.max(10, Number(body.iterations || 60)));
      const report = await runSelfBenchmark({ iterations, concurrency: 12 });
      writeAudit(user, 'OPS_SELF_BENCHMARK', `iterations:${iterations}`, requestId, ip);
      return {
        ...sendResponse(req, res, 200, report, { enableCompression: isOptimized, enableEtag: false, cacheControl: 'no-store' }),
        dbMs: 0,
        cacheHit: false
      };
    }

    if (req.method === 'GET' && pathname === '/api/v1/ops/audit-logs') {
      const user = authenticateRequest(req, config.jwtSecret);
      if (!user) return { ...sendError(req, res, 401, 'UNAUTHORIZED', 'Authentication required.', requestId), dbMs: 0, cacheHit: false };
      if (user.role !== 'ops_engineer' && user.role !== 'admin') {
        return { ...sendError(req, res, 403, 'FORBIDDEN', 'Requires ops_engineer or admin role.', requestId), dbMs: 0, cacheHit: false };
      }
      const dbStart = performance.now();
      const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 40').all();
      const dbMs = performance.now() - dbStart;
      return {
        ...sendResponse(req, res, 200, { logs }, { enableCompression: isOptimized, enableEtag: false, cacheControl: 'no-store' }),
        dbMs,
        cacheHit: false
      };
    }

    return null;
  };
}

module.exports = { createApiHandler };
