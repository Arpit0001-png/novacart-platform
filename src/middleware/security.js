const { verifyJwt } = require('../utils/crypto');

/**
 * Applies defensive HTTP security headers on every response.
 */
function applySecurityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
}

/**
 * Sliding-window in-memory rate limiter keyed by client IP.
 */
class RateLimiter {
  constructor({ windowMs = 60000, maxRequests = 300 } = {}) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.buckets = new Map();
  }

  check(ip) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    let timestamps = this.buckets.get(ip);
    if (!timestamps) {
      timestamps = [];
      this.buckets.set(ip, timestamps);
    }
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
    if (timestamps.length >= this.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((timestamps[0] + this.windowMs - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    timestamps.push(now);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
      retryAfterSec: 0
    };
  }
}

/**
 * Extracts and verifies Bearer JWT from the Authorization header.
 */
function authenticateRequest(req, jwtSecret) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  const claims = verifyJwt(token, jwtSecret);
  if (!claims || !claims.sub || !claims.role) {
    return null;
  }
  return {
    id: Number(claims.sub),
    email: claims.email,
    name: claims.name,
    role: claims.role,
    region: claims.region || 'IN-WEST'
  };
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120;
}

function sanitizeText(value, maxLen = 250) {
  if (typeof value !== 'string') return '';
  return value.replace(/[<>]/g, '').trim().slice(0, maxLen);
}

module.exports = {
  applySecurityHeaders,
  RateLimiter,
  authenticateRequest,
  isValidEmail,
  sanitizeText
};
