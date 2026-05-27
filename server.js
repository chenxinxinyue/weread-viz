const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = process.env.PORT || 3456;
const WEREAD_API = 'https://i.weread.qq.com/api/agent/gateway';
const WEREAD_API_KEY = process.env.WEREAD_API_KEY;

// Simple in-memory cache with TTL
const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

function cached(key, fn) {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.ts < CACHE_TTL) {
    return Promise.resolve(entry.data);
  }
  return fn().then(data => {
    cache.set(key, { data, ts: Date.now() });
    return data;
  });
}

function proxyToWeRead(apiName, params = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ api_name: apiName, skill_version: '1.0.3', ...params });
    const u = new URL(WEREAD_API);
    const opts = {
      hostname: u.hostname,
      port: 443,
      path: u.pathname,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${WEREAD_API_KEY}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 15000,
    };
    const req = https.request(opts, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('Invalid JSON: ' + data.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.write(body);
    req.end();
  });
}

// ── API routes ──
const apiHandlers = {
  '/api/overall': () => cached('overall', () => proxyToWeRead('/readdata/detail', { mode: 'overall' })),
  '/api/annual': () => cached('annual', () => proxyToWeRead('/readdata/detail', { mode: 'annually' })),
  '/api/monthly': () => cached('monthly', () => proxyToWeRead('/readdata/detail', { mode: 'monthly' })),
  '/api/shelf': () => cached('shelf', () => proxyToWeRead('/shelf/sync')),
  '/api/notebooks': () => cached('notebooks', () => proxyToWeRead('/user/notebooks', { count: 100 })),
  '/api/recommend': () => cached('recommend', () => proxyToWeRead('/book/recommend', { count: 20 })),
};

function handleApi(pathname) {
  const handler = apiHandlers[pathname];
  if (!handler) return null;
  return handler();
}

// ── MIME types ──
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveStatic(res, filePath) {
  const ext = path.extname(filePath);
  const mime = MIME[ext] || 'application/octet-stream';
  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    res.end(content);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }
}

// ── Bookmark proxy (on-demand, no cache) ──
async function handleBookmarks(searchParams) {
  const bookId = searchParams.bookId;
  if (!bookId) return { error: 'Missing bookId' };
  return await proxyToWeRead('/book/bookmarklist', { bookId });
}

// ── Server ──
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;

  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // API routes
  if (pathname.startsWith('/api/')) {
    try {
      let result;
      if (pathname === '/api/bookmarks') {
        result = await handleBookmarks(parsed.query);
      } else {
        result = await handleApi(pathname);
        if (result === null) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unknown API endpoint' }));
          return;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // Static files
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.join(__dirname, filePath);
  serveStatic(res, filePath);
});

server.listen(PORT, () => {
  console.log(`weread-viz server running at http://localhost:${PORT}`);
  if (!WEREAD_API_KEY) {
    console.warn('⚠ WEREAD_API_KEY not set! Export it before using.');
  }
});
