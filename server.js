// Trenched '26 — Node server.
// Env: SOLANATRACKER_API_KEY (live data), SOLANA_RPC_URL (minting; defaults to public mainnet RPC),
//      PUBLIC_URL (base URL baked into NFT metadata — set this to your final domain), PORT.
// If the host didn't run `npm ci` during build, install once at boot.
try { require.resolve('@metaplex-foundation/mpl-core'); require.resolve('@resvg/resvg-js'); }
catch (e) { console.log('[boot] installing dependencies…'); require('child_process').execSync('npm ci --omit=dev --no-audit --no-fund', { stdio: 'inherit', cwd: __dirname }); }
const http = require('http');
const fs = require('fs');
const path = require('path');
const { buildWrapped, kolLeaderboard } = require('./lib/wrapped');
const card = require('./lib/card');
const nft = require('./lib/nft');

const KEY = process.env.SOLANATRACKER_API_KEY || '';
const PORT = process.env.PORT || 3000;
const INDEX = path.join(__dirname, 'public', 'index.html');
const CARD_JS = path.join(__dirname, 'lib', 'card.js');

const cache = new Map();
const inflight = new Map();
const TTL_WALLET = 30 * 60e3;
const TTL_KOLS = 6 * 3600e3;
function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data);
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().then((data) => { cache.set(key, { at: Date.now(), data }); return data; }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const hits = new Map();
function limited(ip, n = 6) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60e3);
  list.push(now);
  hits.set(ip, list);
  return list.length > n;
}

const send = (res, code, body, type = 'application/json', extra = {}) => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve, reject) => {
  let b = '';
  req.on('data', (c) => { b += c; if (b.length > 200e3) { reject(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(e); } });
});
const baseUrl = (req) => process.env.PUBLIC_URL?.replace(/\/$/, '') || `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host}`;
const WALLET_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ipOf = (req) => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0];
const getWrapped = (wallet) => cached('w:' + wallet, TTL_WALLET, () => buildWrapped(KEY, wallet));

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/health') return send(res, 200, { ok: true, live: !!KEY });
    if (p === '/card.js') return send(res, 200, fs.readFileSync(CARD_JS, 'utf8'), 'application/javascript; charset=utf-8', { 'cache-control': 'public, max-age=300' });

    if (p === '/api/kols') {
      if (!KEY) return send(res, 503, { error: 'no_api_key' });
      return send(res, 200, await cached('kols', TTL_KOLS, () => kolLeaderboard(KEY)));
    }

    if (p === '/api/wrapped') {
      const wallet = (url.searchParams.get('wallet') || '').trim();
      if (!WALLET_RE.test(wallet)) return send(res, 400, { error: 'That is not a Solana wallet address.' });
      if (!KEY) return send(res, 503, { error: 'no_api_key' });
      if (!cache.has('w:' + wallet) && limited(ipOf(req))) return send(res, 429, { error: 'Slow down, degen. Try again in a minute.' });
      const w = await getWrapped(wallet);
      const out = { ...w };
      if (!w.empty) {
        const id = nft.encodeId(card.cardData(w));
        out.card = { id, png: `/api/nft/${id}.png`, meta: `/api/nft/${id}.json` };
        const m = nft.minted.get(wallet);
        if (m) out.minted = m;
      }
      return send(res, 200, out);
    }

    // NFT image + metadata (stateless: the card data lives in the signed id).
    let m = p.match(/^\/api\/nft\/([A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+)\.(png|json)$/);
    if (m) {
      const c = nft.decodeId(m[1]);
      if (!c) return send(res, 404, { error: 'Unknown card' });
      if (m[2] === 'png') return send(res, 200, nft.renderPng(c), 'image/png', { 'cache-control': 'public, max-age=31536000, immutable' });
      return send(res, 200, nft.metadata(c, m[1], baseUrl(req)), 'application/json', { 'cache-control': 'public, max-age=3600' });
    }

    if (p === '/api/mint/build' && req.method === 'POST') {
      const { wallet } = await readBody(req);
      if (!WALLET_RE.test(wallet || '')) return send(res, 400, { error: 'Bad wallet.' });
      if (!KEY) return send(res, 503, { error: 'Minting needs live data.' });
      if (limited('mint:' + ipOf(req), 8)) return send(res, 429, { error: 'Too many mint attempts. Wait a minute.' });
      const prev = nft.minted.get(wallet);
      if (prev) return send(res, 409, { error: 'This wallet already minted its card.', ...prev });
      const w = await getWrapped(wallet);
      if (w.empty) return send(res, 400, { error: 'No 2026 trades on this wallet — nothing to mint.' });
      const c = card.cardData(w);
      const id = nft.encodeId(c);
      const uri = `${baseUrl(req)}/api/nft/${id}.json`;
      const built = await nft.buildMint(wallet, uri, `Trenched '26 #${card.serial(c.w)}`);
      if (built.simError) {
        const logs = (built.simError.logs || []).join(' ');
        const msg = /insufficient|0x1\b|lamports/i.test(logs + JSON.stringify(built.simError.err)) ? 'Not enough SOL for the mint (~0.004 SOL).' : 'Mint simulation failed: ' + JSON.stringify(built.simError.err);
        return send(res, 400, { error: msg, logs: built.simError.logs });
      }
      return send(res, 200, { tx: built.tx, asset: built.asset, uri });
    }

    if (p === '/api/mint/send' && req.method === 'POST') {
      const { asset, tx } = await readBody(req);
      if (!asset || !tx) return send(res, 400, { error: 'Missing transaction.' });
      return send(res, 200, await nft.finishMint(asset, tx));
    }

    if (!p.startsWith('/api')) {
      const html = fs.readFileSync(INDEX, 'utf8').replace('window.TRENCHED_API = null;', `window.TRENCHED_API = ${KEY ? "''" : 'null'};`);
      return send(res, 200, html, 'text/html; charset=utf-8');
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, e.status || 502, { error: e.message || 'Upstream error' });
  }
}).listen(PORT, () => console.log(`Trenched '26 on :${PORT} (${KEY ? 'live' : 'demo only'})`));
