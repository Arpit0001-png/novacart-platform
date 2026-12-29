const { openDatabase } = require('./database');
const { loadConfig } = require('../config');
const { hashPassword } = require('../utils/crypto');

const SEED_PRODUCTS = [
  {
    sku: 'NC-ELC-101',
    name: 'AeroBook Pro 14 Workstation',
    category: 'Electronics',
    description: '14-inch 2.8K OLED developer ultrabook with 32GB unified memory and 1TB NVMe SSD.',
    price_inr: 114999,
    stock: 42,
    rating: 4.8,
    badge: 'Bestseller'
  },
  {
    sku: 'NC-ELC-102',
    name: 'NovaPad Air 11 Productivity Tablet',
    category: 'Electronics',
    description: '120Hz anti-glare tablet engineered for mobile engineering teams and digital workflows.',
    price_inr: 48999,
    stock: 65,
    rating: 4.6,
    badge: 'Popular'
  },
  {
    sku: 'NC-ELC-103',
    name: 'QuantumView 27 4K USB-C Monitor',
    category: 'Electronics',
    description: 'Factory-calibrated 4K IPS panel with 90W power delivery and integrated KVM hub.',
    price_inr: 34499,
    stock: 38,
    rating: 4.7,
    badge: 'Creator Pick'
  },
  {
    sku: 'NC-CLD-201',
    name: 'EdgeNode Mini Kubernetes Cluster Kit',
    category: 'Cloud Hardware',
    description: 'Pre-flashed 3-node ARM64 edge compute cluster with managed PoE switch for homelabs.',
    price_inr: 42500,
    stock: 19,
    rating: 4.9,
    badge: 'Pro Choice'
  },
  {
    sku: 'NC-CLD-202',
    name: 'MeshGate AX6000 Dual-WAN Enterprise Router',
    category: 'Cloud Hardware',
    description: 'Multi-region failover SD-WAN router with hardware WireGuard acceleration and QoS.',
    price_inr: 18999,
    stock: 54,
    rating: 4.7,
    badge: 'Low Latency'
  },
  {
    sku: 'NC-CLD-203',
    name: 'VaultDrive 4TB NVMe NAS Enclosure',
    category: 'Cloud Hardware',
    description: 'Silent 4-bay all-flash storage node with 10GbE uplink and automated snapshot sync.',
    price_inr: 29999,
    stock: 27,
    rating: 4.6,
    badge: 'High IOPS'
  },
  {
    sku: 'NC-SMH-301',
    name: 'LumenSense Smart Energy Meter & Plug',
    category: 'Smart Home',
    description: 'Real-time wattage telemetry smart plug with Matter support and overload cutoff.',
    price_inr: 2499,
    stock: 180,
    rating: 4.5,
    badge: 'Eco'
  },
  {
    sku: 'NC-SMH-302',
    name: 'AuraAir Purifier HEPA-13 Wi-Fi Edition',
    category: 'Smart Home',
    description: 'PM2.5 laser-sensor purifier delivering 400 m3/h CADR with ultra-quiet night mode.',
    price_inr: 12999,
    stock: 73,
    rating: 4.6,
    badge: 'Top Rated'
  },
  {
    sku: 'NC-SMH-303',
    name: 'SentinelCam 2K PoE Indoor Security Dome',
    category: 'Smart Home',
    description: 'Local-first encrypted RTSP camera with edge person detection and microSD redundancy.',
    price_inr: 5499,
    stock: 96,
    rating: 4.4,
    badge: 'Encrypted'
  },
  {
    sku: 'NC-WRB-401',
    name: 'PulseTrack Titanium GPS Multisport Watch',
    category: 'Wearables',
    description: 'Dual-band GPS smartwatch with 14-day battery, SpO2 sensor, and NFC payments.',
    price_inr: 21999,
    stock: 61,
    rating: 4.7,
    badge: 'New'
  },
  {
    sku: 'NC-WRB-402',
    name: 'SonicPods ANC Studio Wireless Earbuds',
    category: 'Wearables',
    description: '48dB hybrid active noise cancellation with multipoint Bluetooth 5.4 and LDAC.',
    price_inr: 7999,
    stock: 140,
    rating: 4.5,
    badge: 'Value'
  },
  {
    sku: 'NC-WRB-403',
    name: 'BioRing Sleep & Recovery Tracker',
    category: 'Wearables',
    description: 'Lightweight aerospace titanium health ring tracking HRV, skin temp, and sleep stages.',
    price_inr: 15999,
    stock: 34,
    rating: 4.6,
    badge: 'Limited'
  },
  {
    sku: 'NC-ACC-501',
    name: 'KeyForge Tactile Low-Profile Mechanical Keyboard',
    category: 'Accessories',
    description: 'Hot-swappable 75% anodized aluminum keyboard with QMK/VIA firmware and tri-mode wireless.',
    price_inr: 8999,
    stock: 85,
    rating: 4.8,
    badge: 'Developer Favorite'
  },
  {
    sku: 'NC-ACC-502',
    name: 'GaNVolt 140W 4-Port PD Fast Charger',
    category: 'Accessories',
    description: 'Compact Gallium Nitride power brick capable of charging two laptops simultaneously.',
    price_inr: 4299,
    stock: 210,
    rating: 4.7,
    badge: 'Bestseller'
  },
  {
    sku: 'NC-ACC-503',
    name: 'PrecisionGlide Ergonomic Vertical Mouse',
    category: 'Accessories',
    description: '8000 DPI optical sensor with magnetic scroll wheel and multi-host switching.',
    price_inr: 3999,
    stock: 112,
    rating: 4.5,
    badge: 'Ergonomic'
  },
  {
    sku: 'NC-ACC-504',
    name: 'ThunderDock 15-in-1 Thunderbolt 4 Hub',
    category: 'Accessories',
    description: 'Dual 4K60 display dock with 2.5GbE Ethernet, UHS-II SD reader, and 98W host power.',
    price_inr: 16499,
    stock: 48,
    rating: 4.8,
    badge: 'Essential'
  },
  {
    sku: 'NC-ELC-104',
    name: 'ClearCast 4K AI Studio Webcam',
    category: 'Electronics',
    description: 'Sony STARVIS 2 sensor webcam with hardware privacy shutter and dual beamforming mics.',
    price_inr: 9499,
    stock: 77,
    rating: 4.6,
    badge: 'Remote Ready'
  },
  {
    sku: 'NC-CLD-204',
    name: 'ZeroTrust FIDO2 Hardware Security Key (2-Pack)',
    category: 'Cloud Hardware',
    description: 'USB-C and NFC passkey token for phishing-resistant admin & cloud IAM login.',
    price_inr: 4999,
    stock: 155,
    rating: 4.9,
    badge: 'Security'
  }
];

function seedDatabase(db) {
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  const now = new Date().toISOString();

  if (userCount === 0) {
    const insertUser = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, region, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertUser.run('Aarav Sharma', 'customer@novacart.in', hashPassword('Customer@123'), 'customer', 'IN-WEST', now);
    insertUser.run('Priya Nair', 'ops@novacart.in', hashPassword('OpsTeam@123'), 'ops_engineer', 'IN-SOUTH', now);
    insertUser.run('Rohan Deshmukh', 'admin@novacart.in', hashPassword('Admin@123'), 'admin', 'IN-NORTH', now);
  }

  const productCount = db.prepare('SELECT COUNT(*) AS count FROM products').get().count;
  if (productCount === 0) {
    const insertProduct = db.prepare(`
      INSERT INTO products (sku, name, category, description, price_inr, stock, rating, badge, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    for (const item of SEED_PRODUCTS) {
      insertProduct.run(
        item.sku,
        item.name,
        item.category,
        item.description,
        item.price_inr,
        item.stock,
        item.rating,
        item.badge,
        now,
        now
      );
    }
  }

  const orderCount = db.prepare('SELECT COUNT(*) AS count FROM orders').get().count;
  if (orderCount === 0) {
    const customer = db.prepare('SELECT id FROM users WHERE email = ?').get('customer@novacart.in');
    const firstProduct = db.prepare('SELECT id, name, price_inr FROM products WHERE sku = ?').get('NC-ACC-501');
    const secondProduct = db.prepare('SELECT id, name, price_inr FROM products WHERE sku = ?').get('NC-ACC-502');
    if (customer && firstProduct && secondProduct) {
      const subtotal = firstProduct.price_inr + secondProduct.price_inr * 2;
      const tax = Math.round(subtotal * 0.18);
      const total = subtotal + tax;
      const result = db
        .prepare(
          `INSERT INTO orders (order_code, user_id, idempotency_key, region, status, subtotal_inr, tax_inr, total_inr, shipping_address, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'NC-2026-10001',
          customer.id,
          'seed-order-10001',
          'IN-WEST',
          'SHIPPED',
          subtotal,
          tax,
          total,
          '402 Tech Park Phase 2, Hinjewadi, Pune 411057',
          now
        );
      const insertItem = db.prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price_inr)
         VALUES (?, ?, ?, ?, ?)`
      );
      insertItem.run(result.lastInsertRowid, firstProduct.id, firstProduct.name, 1, firstProduct.price_inr);
      insertItem.run(result.lastInsertRowid, secondProduct.id, secondProduct.name, 2, secondProduct.price_inr);
    }
  }

  const auditCount = db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count;
  if (auditCount === 0) {
    db.prepare(
      `INSERT INTO audit_logs (actor_id, actor_email, actor_role, action, resource, request_id, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(3, 'admin@novacart.in', 'admin', 'SYSTEM_BOOTSTRAP', 'database:seed', 'seed-init-001', '127.0.0.1', now);
  }
}

if (require.main === module) {
  const cfg = loadConfig();
  const db = openDatabase(cfg.dbPath);
  seedDatabase(db);
  console.log(`Seeded NovaCart database at ${cfg.dbPath}`);
  db.close();
}

module.exports = { seedDatabase, SEED_PRODUCTS };
