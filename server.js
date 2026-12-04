// Trenched '26 — zero-dependency Node server.
// Env: SOLANATRACKER_API_KEY (required for live data), PORT (default 3000)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { buildWrapped, kolLeaderboard } = require('./lib/wrapped');

const KEY = process.env.SOLANATRACKER_API_KEY || '';
const PORT = process.env.PORT || 3000;
const INDEX = path.join(__dirname, 'public', 'index.html');

const cache = new Map(); // key -> { at, data }
const TTL_WALLET = 30 * 60e3;
const TTL_KOLS = 6 * 3600e3;
const inflight = new Map();

function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data);
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().then((data) => { cache.set(key, { at: Date.now(), data }); return data; }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// Simple per-IP limiter: 6 wallet lookups / minute.
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60e3);
  list.push(now);
  hits.set(ip, list);
  return list.length > 6;
}

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

const WALLET_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/health') return send(res, 200, { ok: true, live: !!KEY });

    if (url.pathname === '/api/kols') {
      if (!KEY) return send(res, 503, { error: 'no_api_key' });
      return send(res, 200, await cached('kols', TTL_KOLS, () => kolLeaderboard(KEY)));
    }

    if (url.pathname === '/api/wrapped') {
      const wallet = (url.searchParams.get('wallet') || '').trim();
      if (!WALLET_RE.test(wallet)) return send(res, 400, { error: 'That is not a Solana wallet address.' });
      if (!KEY) return send(res, 503, { error: 'no_api_key' });
      const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0];
      if (limited(ip)) return send(res, 429, { error: 'Slow down, degen. Try again in a minute.' });
      return send(res, 200, await cached('w:' + wallet, TTL_WALLET, () => buildWrapped(KEY, wallet)));
    }

    if (url.pathname === '/' || url.pathname === '/index.html' || !url.pathname.startsWith('/api')) {
      const html = fs.readFileSync(INDEX, 'utf8').replace('window.TRENCHED_API = null;', `window.TRENCHED_API = ${KEY ? "''" : 'null'};`);
      return send(res, 200, html, 'text/html; charset=utf-8');
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, 502, { error: e.message || 'Upstream error' });
  }
}).listen(PORT, () => console.log(`Trenched '26 on :${PORT} (${KEY ? 'live' : 'demo only'})`));
