const zlib = require('node:zlib');
const { computeEtag } = require('../utils/crypto');

/**
 * Reads and parses a JSON request body safely with a strict byte limit.
 */
function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Request payload exceeds maximum allowed size.');
        err.statusCode = 413;
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Malformed JSON payload.');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', (err) => reject(err));
  });
}

/**
 * Sends a JSON or text response with optional gzip compression and ETag support.
 */
function sendResponse(req, res, statusCode, payload, options = {}) {
  const {
    contentType = 'application/json; charset=utf-8',
    cacheControl = 'no-cache',
    enableCompression = true,
    enableEtag = true,
    extraHeaders = {}
  } = options;

  const bodyBuf =
    Buffer.isBuffer(payload)
      ? payload
      : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8');

  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', cacheControl);

  if (enableEtag && statusCode === 200 && req.method === 'GET') {
    const etag = computeEtag(bodyBuf);
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      res.end();
      return { bytesSent: 0, bytesSaved: bodyBuf.length };
    }
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  let outBuf = bodyBuf;
  let bytesSaved = 0;

  if (enableCompression && bodyBuf.length >= 512) {
    if (acceptEncoding.includes('br')) {
      outBuf = zlib.brotliCompressSync(bodyBuf, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 }
      });
      res.setHeader('Content-Encoding', 'br');
      res.setHeader('Vary', 'Accept-Encoding');
      bytesSaved = Math.max(0, bodyBuf.length - outBuf.length);
    } else if (acceptEncoding.includes('gzip')) {
      outBuf = zlib.gzipSync(bodyBuf);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      bytesSaved = Math.max(0, bodyBuf.length - outBuf.length);
    }
  }

  res.setHeader('Content-Length', outBuf.length);
  res.writeHead(statusCode);
  res.end(outBuf);
  return { bytesSent: outBuf.length, bytesSaved };
}

function sendError(req, res, statusCode, code, message, requestId) {
  return sendResponse(
    req,
    res,
    statusCode,
    {
      error: {
        code,
        message,
        requestId
      }
    },
    { enableCompression: false, enableEtag: false, cacheControl: 'no-store' }
  );
}

module.exports = { readJsonBody, sendResponse, sendError };
