// Small persistent store: wallets that have been checked (for "trench twin" matching)
// and cards that have been minted (for the homepage leaderboard).
// Lives in memory; also saved to CACHE_DIR/store.json when CACHE_DIR is set (Render disk).
const fs = require('fs');
const path = require('path');

const DIR = process.env.CACHE_DIR || '';
const FILE = DIR && path.join(DIR, 'store.json');
const MAX_CHECKED = 20000;

const checked = new Map(); // wallet -> { wallet, pnl, tokens, winRate, club, top, at }
const minted = new Map(); // wallet -> { wallet, asset, signature, cardId, pnl, tokens, club, at }
const shares = new Map(); // tweetId -> { tweetId, url, wallet, author, submittedAt, lastImpr, verified }
const shifts = []; // newest last: { id, at, pot, seed, winners:[...], txs:[...], dry, notes }
const meta = { lastShiftAt: 0 };

if (FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    for (const c of j.checked || []) checked.set(c.wallet, c);
    for (const m of j.minted || []) minted.set(m.wallet, m);
    for (const x of j.shares || []) shares.set(x.tweetId, x);
    for (const x of j.shifts || []) shifts.push(x);
    Object.assign(meta, j.meta || {});
    console.log(`[store] loaded ${checked.size} checked, ${minted.size} minted`);
  } catch { /* first run */ }
}

let saveT = null;
function save() {
  if (!FILE || saveT) return;
  saveT = setTimeout(() => {
    saveT = null;
    const body = JSON.stringify({ checked: [...checked.values()], minted: [...minted.values()], shares: [...shares.values()], shifts: shifts.slice(-500), meta });
    fs.promises.writeFile(FILE + '.tmp', body).then(() => fs.promises.rename(FILE + '.tmp', FILE)).catch((e) => console.warn('[store] save', e.message));
  }, 2000);
}

function recordCheck(w, club) {
  if (!w || w.empty || !w.stats) return;
  const s = w.stats;
  checked.set(w.wallet, {
    wallet: w.wallet, pnl: s.totalPnl, tokens: s.tokens, winRate: s.winRate, club,
    top: w.mostTraded?.[0]?.symbol || null, at: Date.now(),
  });
  if (checked.size > MAX_CHECKED) {
    const oldest = [...checked.values()].sort((a, b) => a.at - b.at).slice(0, checked.size - MAX_CHECKED);
    for (const o of oldest) checked.delete(o.wallet);
  }
  save();
}

// Closest other wallet by PnL (log-ish scale, same sign preferred), tie-broken by coin count.
function twin(wallet, pnl, tokens) {
  const sc = (v) => Math.sign(v) * Math.log10(1 + Math.abs(v));
  let best = null, bestD = Infinity;
  for (const c of checked.values()) {
    if (c.wallet === wallet) continue;
    const d = Math.abs(sc(c.pnl) - sc(pnl)) + (Math.sign(c.pnl) !== Math.sign(pnl) ? 2 : 0) + Math.abs(Math.log10((c.tokens || 1) / (tokens || 1))) * 0.3;
    if (d < bestD) { bestD = d; best = c; }
  }
  return best ? { ...best, closeness: bestD } : null;
}

function recordMint(entry) {
  minted.set(entry.wallet, { ...entry, at: Date.now() });
  save();
}

function mintBoard(limit = 24) {
  const all = [...minted.values()];
  const top = [...all].sort((a, b) => b.pnl - a.pnl).slice(0, limit);
  const bottom = [...all].sort((a, b) => a.pnl - b.pnl).slice(0, limit);
  const recent = [...all].sort((a, b) => b.at - a.at).slice(0, limit);
  return { count: all.length, checked: checked.size, top, bottom, recent };
}

module.exports = { checked, minted, shares, shifts, meta, save, recordCheck, twin, recordMint, mintBoard };
