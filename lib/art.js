// Per-wallet AI poster via the Higgsfield API (https://docs.higgsfield.ai).
// Env: HIGGSFIELD_API_KEY ("<key id>:<key secret>") or HIGGSFIELD_KEY_ID + HIGGSFIELD_KEY_SECRET,
//      HIGGSFIELD_MODEL (default higgsfield-ai/soul/v2/standard), HF_DAILY_CAP (default 150), CACHE_DIR.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEY = process.env.HIGGSFIELD_API_KEY || (process.env.HIGGSFIELD_KEY_ID && process.env.HIGGSFIELD_KEY_SECRET ? `${process.env.HIGGSFIELD_KEY_ID}:${process.env.HIGGSFIELD_KEY_SECRET}` : '');
const MODEL = process.env.HIGGSFIELD_MODEL || 'higgsfield-ai/soul/v2/standard';
const CAP = +(process.env.HF_DAILY_CAP || 150);
const BASE = 'https://api.higgsfield.ai';
const DIR = process.env.CACHE_DIR ? path.join(process.env.CACHE_DIR, 'art') : '';
if (DIR) { try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) { /* memory only */ } }

const jobs = new Map(); // wallet -> { status, at, bytes?, type?, error? }
let day = '', used = 0;

const enabled = () => !!KEY;
const auth = { Authorization: `Key ${KEY}`, 'Content-Type': 'application/json' };
const file = (w) => DIR && path.join(DIR, w + '.img');
const clean = (s) => String(s || '').replace(/[^A-Za-z0-9 ]/g, '').slice(0, 14).toUpperCase();

function prompt(d) {
  const best = d.best && d.best.pnl > 0 ? clean(d.best.symbol) : '';
  const fum = d.fumbles && d.fumbles[0] ? clean(d.fumbles[0].symbol) : '';
  const up = (d.stats?.totalPnl || 0) >= 0;
  const scene = up
    ? `standing triumphant on a mountain of glowing gold coins, holding up one huge coin engraved with the letters "${best || 'W'}", confetti and lime-green light beams`
    : `standing in a rain of falling red candlestick shapes and broken coins, one cracked coin engraved "${fum || best || 'L'}" in hand, defiant grin hidden in shadow`;
  return `Cinematic hyperreal poster of an anonymous crypto trader seen from behind in a hoodie, face not visible, ${scene}, inside a neon-lit trench at night, hot pink, orange and electric blue rim light, smoke, dramatic low angle, film grain. Original scene, no real people, no brand logos.`;
}

async function hf(method, url, body) {
  const r = await fetch(url.startsWith('http') ? url : BASE + url, { method, headers: { ...auth, ...(method === 'POST' ? { 'Idempotency-Key': crypto.randomUUID() } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Higgsfield ${r.status}: ${JSON.stringify(j).slice(0, 200)}`), { status: r.status });
  return j;
}

async function run(wallet, d) {
  const job = jobs.get(wallet);
  try {
    let sub;
    try { sub = await hf('POST', '/' + MODEL, { prompt: prompt(d), aspect_ratio: '3:4' }); }
    catch (e) { if (e.status >= 400 && e.status < 500) sub = await hf('POST', '/' + MODEL, { prompt: prompt(d) }); else throw e; }
    const statusUrl = sub.status_url || `/requests/${sub.request_id}/status`;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const st = await hf('GET', statusUrl);
      if (st.status === 'completed') {
        const url = st.images?.[0]?.url || st.video?.url;
        if (!url) throw new Error('no image in result');
        const res = await fetch(url);
        const bytes = Buffer.from(await res.arrayBuffer());
        Object.assign(job, { status: 'ready', bytes, type: res.headers.get('content-type') || 'image/jpeg' });
        if (DIR) fs.promises.writeFile(file(wallet), bytes).catch(() => {});
        return;
      }
      if (['failed', 'nsfw', 'canceled'].includes(st.status)) throw new Error('generation ' + st.status);
    }
    throw new Error('timed out');
  } catch (e) {
    console.warn('[art]', wallet.slice(0, 6), e.message);
    Object.assign(job, { status: 'failed', error: e.message });
  }
}

// Start a generation for this wallet if none exists (respects the daily cap).
function ensure(wallet, d) {
  if (!enabled() || d.empty) return status(wallet);
  const have = jobs.get(wallet);
  if (have && (have.status !== 'failed' || Date.now() - have.at < 10 * 60e3)) return status(wallet);
  if (DIR && fs.existsSync(file(wallet))) {
    jobs.set(wallet, { status: 'ready', at: Date.now(), bytes: fs.readFileSync(file(wallet)), type: 'image/jpeg' });
    return status(wallet);
  }
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; used = 0; }
  if (used >= CAP) return { status: 'capped' };
  used++;
  jobs.set(wallet, { status: 'pending', at: Date.now() });
  run(wallet, d);
  return status(wallet);
}

function status(wallet) {
  if (!enabled()) return { status: 'off' };
  const j = jobs.get(wallet);
  if (!j) return { status: 'none' };
  return { status: j.status, url: j.status === 'ready' ? `/api/art/${wallet}.img` : null };
}
const image = (wallet) => { const j = jobs.get(wallet); return j && j.status === 'ready' ? j : null; };

module.exports = { enabled, ensure, status, image };
