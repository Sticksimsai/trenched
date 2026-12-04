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
const art = require('./lib/art');
const store = require('./lib/store');
const payroll = require('./lib/payroll');
for (const m of store.minted.values()) nft.minted.set(m.wallet, { asset: m.asset, signature: m.signature });

const KEY = process.env.SOLANATRACKER_API_KEY || '';
const CA = (process.env.TRENCHED_CA || '').trim();
const TICKER = process.env.TRENCHED_TICKER || '$TRENCHED';
const CACHE_DIR = process.env.CACHE_DIR || ''; // point at a Render disk (e.g. /var/data/cache) to survive deploys
const PORT = process.env.PORT || 3000;
const INDEX = path.join(__dirname, 'public', 'index.html');
const CARD_JS = path.join(__dirname, 'lib', 'card.js');

const cache = new Map();
const inflight = new Map();
const TTL_WALLET = 6 * 3600e3;      // fresh for 6h
const STALE_WALLET = 7 * 86400e3;   // then served instantly while a refresh runs, up to 7 days
const TTL_KOLS = 6 * 3600e3;
const MAX_ENTRIES = 5000;
const diskPath = (key) => CACHE_DIR && path.join(CACHE_DIR, key.replace(/[^A-Za-z0-9]/g, '_') + '.json');
if (CACHE_DIR) { try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (e) { console.warn('[cache] disk off:', e.message); } }
function readDisk(key) { const f = diskPath(key); if (!f) return null; try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeDisk(key, v) { const f = diskPath(key); if (!f) return; fs.promises.writeFile(f, JSON.stringify(v)).catch(() => {}); }
function peek(key) { return cache.get(key) || readDisk(key); }
function cached(key, ttl, fn, stale = 0) {
  let hit = cache.get(key);
  if (!hit) { hit = readDisk(key); if (hit) cache.set(key, hit); }
  const age = hit ? Date.now() - hit.at : Infinity;
  const refresh = () => {
    if (inflight.has(key)) return inflight.get(key);
    const p = fn().then((data) => {
      const v = { at: Date.now(), data };
      cache.delete(key); cache.set(key, v); writeDisk(key, v);
      if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
      return data;
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };
  if (hit && age < ttl) return Promise.resolve(hit.data);
  if (hit && age < ttl + stale) { refresh().catch((e) => console.warn('[cache] refresh', key, e.message)); return Promise.resolve(hit.data); }
  return refresh();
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
const getWrapped = (wallet) => cached('w:' + wallet, TTL_WALLET, () => buildWrapped(KEY, wallet), STALE_WALLET);
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SITE_DESC = 'Paste your Solana wallet. Get your 2026 in the memecoin trenches: PnL, fumbles, the KOL you followed and the one who dumped on you. 18+.';
function pageHtml(req, url) {
  const base = baseUrl(req);
  const wallet = (url.searchParams.get('wallet') || '').trim();
  let c = null, id = url.searchParams.get('c') || '';
  if (id) c = nft.decodeId(id);
  if (!c && WALLET_RE.test(wallet)) {
    const hit = peek('w:' + wallet);
    if (hit && hit.data && !hit.data.empty) { c = card.cardData(hit.data); id = nft.encodeId(c); }
  }
  const title = c ? `${c.w}'s 2026, Trenched: ${card.usd(c.p, true)} · ${card.CLUBS[c.c].name}` : 'Your 2026, Trenched';
  const desc = c ? `${c.n.toLocaleString('en-US')} coins aped, ${c.r}% win rate${c.f ? `, fumbled $${c.f}` : ''}${c.x ? `, dumped on by ${c.x}` : ''}. Get yours. ${TICKER}` : SITE_DESC;
  const img = c ? `${base}/api/og/${id}.png` : `${base}/og.png`;
  const pageUrl = c && WALLET_RE.test(wallet) ? `${base}/?wallet=${wallet}&c=${id}` : base + '/';
  const meta = `
<meta property="og:type" content="website">
<meta property="og:site_name" content="Trenched '26">
<meta property="og:url" content="${esc(pageUrl)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(img)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(img)}">
<link rel="canonical" href="${esc(pageUrl)}">`;
  return fs.readFileSync(INDEX, 'utf8')
    .replace('<!--OG-->', meta)
    .replace('window.TRENCHED_API = null;', `window.TRENCHED_API = ${KEY ? "''" : 'null'}; window.TRENCHED_CA = ${JSON.stringify(CA)}; window.TRENCHED_TICKER = ${JSON.stringify(TICKER)};`);
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/health') return send(res, 200, { ok: true, live: !!KEY });
    if (p === '/favicon.svg') return send(res, 200, card.favicon, 'image/svg+xml', { 'cache-control': 'public, max-age=86400' });
    if (p === '/favicon.ico' || p === '/favicon.png' || p === '/apple-touch-icon.png') return send(res, 200, nft.renderFavicon(p === '/apple-touch-icon.png' ? 180 : 64), 'image/png', { 'cache-control': 'public, max-age=86400' });
    if (p === '/og.png') return send(res, 200, nft.renderOg(null), 'image/png', { 'cache-control': 'public, max-age=3600' });
    const og = p.match(/^\/api\/og\/([A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+)\.png$/);
    if (og) { const c = nft.decodeId(og[1]); if (!c) return send(res, 404, { error: 'Unknown card' }); return send(res, 200, nft.renderOg(c), 'image/png', { 'cache-control': 'public, max-age=31536000, immutable' }); }
    if (p === '/api/art') {
      const wallet = (url.searchParams.get('wallet') || '').trim();
      if (!WALLET_RE.test(wallet)) return send(res, 400, { error: 'bad wallet' });
      return send(res, 200, art.status(wallet));
    }
    const am = p.match(/^\/api\/art\/([1-9A-HJ-NP-Za-km-z]{32,44})\.img$/);
    if (am) { const j = art.image(am[1]); if (!j) return send(res, 404, { error: 'not ready' }); return send(res, 200, j.bytes, j.type, { 'cache-control': 'public, max-age=86400' }); }
    const cm = p.match(/^\/clips\/([a-z0-9\-]+\.mp4)$/);
    if (cm) {
      const f = path.join(__dirname, 'public', 'clips', cm[1]);
      if (!fs.existsSync(f)) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'content-type': 'video/mp4', 'cache-control': 'public, max-age=604800', 'content-length': fs.statSync(f).size, 'accept-ranges': 'bytes' });
      return fs.createReadStream(f).pipe(res);
    }
    const mk = p.match(/^\/market\/([a-z0-9\-]+\.jpg)$/);
    if (mk) {
      const f = path.join(__dirname, 'public', 'market', mk[1]);
      if (!fs.existsSync(f)) return send(res, 404, 'not found', 'text/plain');
      return send(res, 200, fs.readFileSync(f), 'image/jpeg', { 'cache-control': 'public, max-age=604800' });
    }
    if (p === '/card.js') return send(res, 200, fs.readFileSync(CARD_JS, 'utf8'), 'application/javascript; charset=utf-8', { 'cache-control': 'public, max-age=300' });

    if (p === '/api/collection.json') {
      const base = baseUrl(req);
      return send(res, 200, { name: "Trenched '26", symbol: 'TRENCHED', description: "Year-in-review cards for the Solana memecoin trenches. One card per wallet, minted by the wallet it's about.", image: `${base}/og.png`, external_url: base }, 'application/json', { 'cache-control': 'public, max-age=3600' });
    }

    if (p === '/api/payroll') return send(res, 200, payroll.publicView(), 'application/json', { 'cache-control': 'public, max-age=20' });

    if (p === '/api/shares' && req.method === 'POST') {
      if (limited('share:' + ipOf(req), 10)) return send(res, 429, { error: 'Slow down a bit.' });
      const { url, wallet } = await readBody(req);
      return send(res, 200, await payroll.submitShare(url, wallet));
    }

    if (p === '/api/payroll/run' && req.method === 'POST') {
      const admin = process.env.ADMIN_KEY;
      if (!admin || req.headers['x-admin-key'] !== admin) return send(res, 403, { error: 'Forbidden' });
      return send(res, 200, await payroll.runShift({ reason: 'manual' }));
    }

    if (p === '/payroll') {
      const f = path.join(__dirname, 'public', 'payroll.html');
      return send(res, 200, fs.readFileSync(f, 'utf8'), 'text/html; charset=utf-8', { 'cache-control': 'no-cache' });
    }

    if (p === '/api/minted') {
      const b = store.mintBoard(24);
      const view = (e) => ({ wallet: e.wallet, pnl: e.pnl, tokens: e.tokens, club: e.club, asset: e.asset, png: e.cardId ? `/api/nft/${e.cardId}.png` : null, at: e.at });
      return send(res, 200, { count: b.count, checked: b.checked, top: b.top.map(view), bottom: b.bottom.map(view), recent: b.recent.map(view) }, 'application/json', { 'cache-control': 'public, max-age=30' });
    }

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
        out.card = { id, png: `/api/nft/${id}.png`, og: `/api/og/${id}.png`, meta: `/api/nft/${id}.json` };
        out.art = art.ensure(wallet, w);
        const m = nft.minted.get(wallet);
        if (m) out.minted = m;
        const clubName = card.CLUBS[card.clubIndex(w)]?.name || '';
        if (!w.demo) store.recordCheck(w, clubName);
        const t = store.twin(wallet, w.stats.totalPnl, w.stats.tokens);
        if (t) out.twin = t;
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
      const r = await nft.finishMint(asset, tx);
      try {
        const w = await getWrapped(r.wallet);
        const c = card.cardData(w);
        store.recordMint({ wallet: r.wallet, asset: r.asset, signature: r.signature, cardId: nft.encodeId(c), pnl: w.stats.totalPnl, tokens: w.stats.tokens, club: card.CLUBS[card.clubIndex(w)]?.name || '' });
      } catch (e) { console.warn('[store] mint record', e.message); }
      return send(res, 200, r);
    }

    if (!p.startsWith('/api')) return send(res, 200, pageHtml(req, url), 'text/html; charset=utf-8');
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, e.status || 502, { error: e.message || 'Upstream error' });
  }
}).listen(PORT, () => { console.log(`Trenched '26 on :${PORT} (${KEY ? 'live' : 'demo only'})`); payroll.start(); });
