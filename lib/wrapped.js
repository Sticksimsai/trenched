// Builds a personal "Trenched '26" recap for one Solana wallet using the
// Solana Tracker PnL v2 API (https://docs.solanatracker.io/guides/pnl-v2/overview).
// Every number shown to the user comes from these responses.

const BASE = 'https://data.solanatracker.io';
const YEAR_START = Date.UTC(2026, 0, 1);
const YEAR_END = Date.UTC(2027, 0, 1);

function client(apiKey) {
  return async function get(path, params = {}) {
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, v);
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(url, { headers: { 'x-api-key': apiKey, accept: 'application/json' } });
      if (res.status === 429 || (res.status >= 500 && attempt === 0)) { await sleep(800 * (attempt + 1)); continue; }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`Solana Tracker ${res.status} on ${url.pathname}: ${body.slice(0, 200)}`);
        err.status = res.status;
        throw err;
      }
      return res.json();
    }
    throw new Error('Solana Tracker rate limit, try again in a minute');
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; try { out[idx] = await fn(items[idx], idx); } catch (e) { console.warn("[pool]", e.message); out[idx] = null; } }
  }));
  return out;
}

const kolName = (id) => id?.name || id?.kol?.name || null;
const kolTwitter = (id) => (id?.twitter || id?.kol?.twitter || '').replace(/^@+/, '').replace(/^https?:\/\/(x|twitter)\.com\//, '') || null;
const isKol = (id) => !!id && (id.type === 'kol' || (Array.isArray(id.tags) && id.tags.includes('kol')) || !!id.kol);

function tokenView(p) {
  return {
    mint: p.token,
    symbol: p.meta?.symbol || p.token.slice(0, 4),
    name: p.meta?.name || '',
    image: p.meta?.image || null,
    pnl: round(p.pnl?.total ?? 0),
    realized: round(p.pnl?.realized ?? 0),
    invested: round(p.invested ?? 0),
    proceeds: round(p.proceeds ?? 0),
    roi: p.roi ?? null,
    trades: p.counts?.total ?? 0,
    holdTimeSecs: p.timing?.holdTimeSecs ?? null,
    firstBuy: p.timing?.firstBuy ?? p.timing?.firstTrade ?? null,
  };
}
const round = (n) => Math.round(n * 100) / 100;

// Solana Tracker sometimes 500s on heavy position queries; step down to lighter ones.
const POSITION_QUERIES = [
  { sort: 'last_trade', direction: 'desc', limit: 100 },
  { sort: 'last_trade', direction: 'desc', limit: 50 },
  { limit: 50 },
  { limit: 25, period: '90d' },
];

async function positionsPage(get, wallet, cursor, state) {
  for (let i = state.q; i < POSITION_QUERIES.length; i++) {
    try {
      const r = await get(`/v2/pnl/wallets/${wallet}/positions`, { ...POSITION_QUERIES[i], cursor });
      state.q = i;
      return r;
    } catch (e) {
      console.warn(`[positions] query ${i} failed for ${wallet}: ${e.message}`);
      if (e.status && e.status < 500 && e.status !== 408) throw e;
      if (cursor) return null; // keep what we have rather than restarting pagination
    }
  }
  throw Object.assign(new Error('Solana Tracker could not load positions for this wallet right now. Try again in a minute.'), { status: 502 });
}

async function fetchPositions(get, wallet) {
  const all = [];
  const state = { q: 0 };
  let cursor;
  for (let page = 0; page < 12; page++) {
    const r = await positionsPage(get, wallet, cursor, state);
    if (!r) break;
    if (page === 0) console.log(`[positions] ${wallet} using query ${state.q}, keys: ${Object.keys(r).join(',')}`);
    const list = r.positions || r.data || [];
    const sorted = !!POSITION_QUERIES[state.q].sort;
    let reachedOld = false;
    for (const p of list) {
      const last = p.timing?.lastTrade ?? 0;
      if (last < YEAR_START) { if (sorted) { reachedOld = true; break; } continue; }
      if (last < YEAR_END) all.push(p);
    }
    cursor = r.pagination?.nextCursor;
    if (reachedOld || !r.pagination?.hasMore || !cursor) break;
  }
  return all;
}

// Pulls the KOLs who traded a token: earliest buyers + top traders by PnL.
async function kolsOnToken(get, mint) {
  const [first, top] = await Promise.all([
    get(`/v2/pnl/tokens/${mint}/first-buyers`, { sort: 'first_trade', direction: 'asc', limit: 100 }).catch(() => null),
    get(`/v2/pnl/tokens/${mint}/traders`, { sort: 'pnl', direction: 'desc', limit: 100 }).catch(() => null),
  ]);
  const seen = new Map();
  const allT = [...(first?.traders || first?.buyers || []), ...(top?.traders || [])];
  if (!kolsOnToken.logged) {
    kolsOnToken.logged = true;
    console.log(`[kols] ${mint} first keys: ${first ? Object.keys(first).join(',') : 'null'} | top keys: ${top ? Object.keys(top).join(',') : 'null'}`);
    const sample = allT.find((t) => isKol(t.identity)) || allT.find((t) => t.identity);
    console.log(`[kols] sample identity: ${JSON.stringify(sample ? sample.identity : null).slice(0, 600)}`);
  }
  console.log(`[kols] ${mint}: ${allT.length} traders, ${allT.filter((t) => isKol(t.identity)).length} kol-tagged`);
  for (const t of allT) {
    if (!t?.wallet || seen.has(t.wallet) || !isKol(t.identity)) continue;
    seen.set(t.wallet, {
      wallet: t.wallet,
      name: kolName(t.identity) || t.wallet.slice(0, 6),
      twitter: kolTwitter(t.identity),
      avatar: t.identity?.avatar || null,
      firstTrade: t.timing?.firstTrade ?? null,
      lastTrade: t.timing?.lastTrade ?? null,
      tokenPnl: t.pnl?.token?.total ?? t.pnl?.total ?? 0,
      tokenRealized: t.pnl?.token?.realized ?? t.pnl?.realized ?? 0,
    });
  }
  return [...seen.values()];
}

async function buildWrapped(apiKey, wallet) {
  const get = client(apiKey);
  const [summaryRes, positions] = await Promise.all([
    get(`/v2/pnl/wallets/${wallet}`).catch((e) => { if (e.status === 404) return null; throw e; }),
    fetchPositions(get, wallet),
  ]);

  if (!positions.length) {
    return { wallet, empty: true, identity: summaryRes?.identity || null };
  }

  const tokens = positions.map(tokenView);
  const totalPnl = round(tokens.reduce((s, t) => s + t.pnl, 0));
  const invested = round(tokens.reduce((s, t) => s + t.invested, 0));
  const proceeds = round(tokens.reduce((s, t) => s + t.proceeds, 0));
  const trades = positions.reduce((s, p) => s + (p.counts?.total || 0), 0);
  const buys = positions.reduce((s, p) => s + (p.counts?.buys || 0), 0);
  const sells = positions.reduce((s, p) => s + (p.counts?.sells || 0), 0);
  const winners = tokens.filter((t) => t.pnl > 0).length;
  const losers = tokens.filter((t) => t.pnl < 0).length;

  const byPnl = [...tokens].sort((a, b) => b.pnl - a.pnl);
  const best = byPnl[0];
  const worst = byPnl[byPnl.length - 1];
  const mostTraded = [...tokens].sort((a, b) => b.trades - a.trades).slice(0, 5);

  // Paper hands: what the tokens you sold would be worth at today's price.
  let paper = null;
  for (const p of positions) {
    const sold = p.volume?.tokensSold || 0;
    const price = p.meta?.price || p.current?.price || 0;
    const sellUsd = p.volume?.sellUsd || 0;
    const nowWorth = sold * price;
    const missed = nowWorth - sellUsd;
    if (missed > 0 && (!paper || missed > paper.missed)) {
      paper = { ...tokenView(p), soldFor: round(sellUsd), nowWorth: round(nowWorth), missed: round(missed) };
    }
  }

  // Bags still held, deepest underwater.
  const bags = positions
    .filter((p) => (p.current?.balance || 0) > 0 && (p.pnl?.unrealized || 0) < 0)
    .map((p) => ({ ...tokenView(p), value: round(p.current?.value || 0), unrealized: round(p.pnl?.unrealized || 0) }))
    .sort((a, b) => a.unrealized - b.unrealized)
    .slice(0, 3);

  // Fastest round trip with a loss (the "speedrun") and longest hold.
  const timed = tokens.filter((t) => t.holdTimeSecs != null && t.holdTimeSecs > 0);
  const fastest = [...timed].sort((a, b) => a.holdTimeSecs - b.holdTimeSecs)[0] || null;
  const longest = [...timed].sort((a, b) => b.holdTimeSecs - a.holdTimeSecs)[0] || null;

  // Activity by month and hour (UTC), from each position's first buy.
  const months = new Array(12).fill(0);
  const hours = new Array(24).fill(0);
  for (const t of tokens) {
    if (!t.firstBuy || t.firstBuy < YEAR_START) continue;
    const d = new Date(t.firstBuy);
    months[d.getUTCMonth()]++;
    hours[d.getUTCHours()]++;
  }

  // KOL analysis on the 10 tokens you put the most money into.
  const focus = [...tokens].filter((t) => t.firstBuy).sort((a, b) => b.invested - a.invested).slice(0, 10);
  const kolLists = await pool(focus, 4, (t) => kolsOnToken(get, t.mint));
  const kolMap = new Map();
  focus.forEach((t, i) => {
    for (const k of kolLists[i] || []) {
      const entry = kolMap.get(k.wallet) || { wallet: k.wallet, name: k.name, twitter: k.twitter, avatar: k.avatar, shared: [], followed: [], dumpedOn: [], dumpProfit: 0, yourLossThere: 0 };
      entry.shared.push(t.symbol);
      const before = k.firstTrade && k.firstTrade < t.firstBuy;
      if (before && t.firstBuy - k.firstTrade < 7 * 864e5) entry.followed.push(t.symbol);
      if (before && t.pnl < 0 && k.tokenRealized > 0 && k.lastTrade && k.lastTrade > t.firstBuy) {
        entry.dumpedOn.push({ symbol: t.symbol, kolProfit: round(k.tokenRealized), yourPnl: t.pnl });
        entry.dumpProfit += k.tokenRealized;
        entry.yourLossThere += t.pnl;
      }
      kolMap.set(k.wallet, entry);
    }
  });
  const kols = [...kolMap.values()];
  const topKol = kols.filter((k) => k.followed.length).sort((a, b) => b.followed.length - a.followed.length || b.shared.length - a.shared.length)[0] || null;
  const villain = kols.filter((k) => k.dumpedOn.length).sort((a, b) => b.dumpProfit - a.dumpProfit)[0] || null;
  const kolCrowd = kols.sort((a, b) => b.shared.length - a.shared.length).slice(0, 5).map(slimKol);

  return {
    wallet,
    live: true,
    identity: summaryRes?.identity || null,
    stats: { totalPnl, invested, proceeds, trades, buys, sells, tokens: tokens.length, winners, losers, winRate: tokens.length ? round((winners / tokens.length) * 100) : 0 },
    best, worst, mostTraded, paper, bags, fastest, longest, months, hours,
    topKol: topKol && slimKol(topKol),
    villain: villain && { ...slimKol(villain), dumpProfit: round(villain.dumpProfit), yourLossThere: round(villain.yourLossThere), dumpedOn: villain.dumpedOn },
    kolCrowd,
    kolTokensChecked: focus.length,
    generatedAt: new Date().toISOString(),
  };
}

const slimKol = (k) => ({ wallet: k.wallet, name: k.name, twitter: k.twitter, avatar: k.avatar, shared: k.shared, followed: k.followed });

async function kolLeaderboard(apiKey) {
  const get = client(apiKey);
  const params = { start: '2026-01-01', end: new Date().toISOString().slice(0, 10), sort: 'realized', limit: 10 };
  const [top, bottom] = await Promise.all([
    get('/v2/pnl/leaderboard/kols/period', { ...params, direction: 'desc' }),
    get('/v2/pnl/leaderboard/kols/period', { ...params, direction: 'asc', limit: 3 }),
  ]);
  console.log(`[kols-lb] keys: ${Object.keys(top).join(',')} | entry: ${JSON.stringify((top.traders || [])[0] || null).slice(0, 1200)}`);
  const map = (t) => ({
    wallet: t.wallet,
    name: kolName(t.identity) || t.wallet.slice(0, 6),
    twitter: kolTwitter(t.identity),
    avatar: t.identity?.avatar || null,
    realized: round(t.pnl?.realized ?? 0),
    winRate: t.winRate ?? null,
    trades: t.counts?.trades ?? null,
  });
  return { top: (top.traders || []).map(map), bottom: (bottom.traders || []).map(map), period: params, fetchedAt: new Date().toISOString() };
}

module.exports = { buildWrapped, kolLeaderboard };
