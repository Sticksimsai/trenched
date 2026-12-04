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

// Runs fn over items with a concurrency limit; stops starting new work after `deadline` (ms epoch).
async function pool(items, limit, fn, deadline = Infinity) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && Date.now() < deadline) { const idx = i++; try { out[idx] = await fn(items[idx], idx); } catch (e) { console.warn("[pool]", e.message); out[idx] = null; } }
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

const EXTRAS_BUDGET_MS = 5500; // KOL + fumble lookups stop starting new work after this
const REPLAY_BUDGET_MS = 4000;
const MAX_PAGES = 15; // 1,500 most recent positions; heavier wallets are summarised from those
async function fetchPositions(get, wallet) {
  const all = [];
  const state = { q: 0 };
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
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
    if (page === MAX_PAGES - 1) all.truncated = true;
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
  for (const t of allT) {
    if (!t?.wallet || seen.has(t.wallet) || !isKol(t.identity)) continue;
    seen.set(t.wallet, {
      wallet: t.wallet,
      name: kolName(t.identity) || t.wallet.slice(0, 6),
      twitter: kolTwitter(t.identity),
      avatar: t.identity?.avatar || null,
      followers: t.identity?.followers ?? t.identity?.kol?.followers ?? t.identity?.twitterFollowers ?? null,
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
    .slice(0, 5);

  // Fastest round trip with a loss (the "speedrun") and longest hold.
  const timed = tokens.filter((t) => t.holdTimeSecs != null && t.holdTimeSecs > 0);
  const fastest = [...timed].sort((a, b) => a.holdTimeSecs - b.holdTimeSecs)[0] || null;
  const longest = [...timed].sort((a, b) => b.holdTimeSecs - a.holdTimeSecs)[0] || null;
  // What the tokens you sold would be worth at today's price ("if you'd just held").
  const ifHeld = (t) => {
    const p = t && positions.find((x) => x.token === t.mint);
    if (!p) return t;
    const sold = p.volume?.tokensSold || 0, price = p.meta?.price || p.current?.price || 0, sellUsd = p.volume?.sellUsd || 0;
    if (!sold || !price) return t;
    return { ...t, soldFor: round(sellUsd), heldWorth: round(sold * price) };
  };
  const fastestX = ifHeld(fastest), longestX = ifHeld(longest);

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
  const t0 = Date.now();
  const budget = t0 + EXTRAS_BUDGET_MS;
  const boardP = kolBoard(get).catch(() => new Map());
  const [kolLists, fumblesRes] = await Promise.all([
    pool(focus, 6, (t) => kolsOnToken(get, t.mint), budget),
    findFumbles(get, positions, budget).catch((e) => { console.warn('[fumbles]', e.message); return []; }),
  ]);
  const kolMap = new Map();
  focus.forEach((t, i) => {
    for (const k of kolLists[i] || []) {
      const entry = kolMap.get(k.wallet) || { wallet: k.wallet, name: k.name, twitter: k.twitter, avatar: k.avatar, followers: k.followers, shared: [], followed: [], follows: [], dumpedOn: [], dumpProfit: 0, yourLossThere: 0 };
      entry.shared.push(t.symbol);
      const before = k.firstTrade && k.firstTrade < t.firstBuy;
      if (before && t.firstBuy - k.firstTrade < 7 * 864e5) { entry.followed.push(t.symbol); entry.follows.push({ symbol: t.symbol, image: t.image, lagMs: t.firstBuy - k.firstTrade, yourPnl: t.pnl, kolPnl: round(k.tokenPnl || 0) }); }
      if (before && t.pnl < 0 && k.tokenRealized > 0 && k.lastTrade && k.lastTrade > t.firstBuy) {
        entry.dumpedOn.push({ symbol: t.symbol, image: t.image, kolProfit: round(k.tokenRealized), yourPnl: t.pnl });
        entry.dumpProfit += k.tokenRealized;
        entry.yourLossThere += t.pnl;
      }
      kolMap.set(k.wallet, entry);
    }
  });
  const kols = [...kolMap.values()];

  // Fumbles and trade replays.
  const fumbles = fumblesRes || [];
  const byMint = new Map(positions.map((p) => [p.token, p]));
  const replayPicks = [];
  if (fumbles[0]) replayPicks.push(['fumble', byMint.get(fumbles[0].mint), fumbles[0]]);
  if (best && best.pnl > 0 && (!fumbles[0] || best.mint !== fumbles[0].mint)) replayPicks.push(['best', byMint.get(best.mint), null]);
  if (!replayPicks.length && mostTraded[0]) replayPicks.push(['rotation', byMint.get(mostTraded[0].mint), null]);
  if (worst && worst.pnl < 0 && !replayPicks.some(([, p]) => p && p.token === worst.mint)) replayPicks.push(['worst', byMint.get(worst.mint), null]);
  const withTimeout = (pr, ms) => Promise.race([pr, new Promise((r) => setTimeout(() => r(null), ms))]);
  const replays = (await Promise.all(replayPicks.filter(([, pos]) => pos).map(([kind, pos, f]) =>
    withTimeout(buildReplay(get, wallet, pos, kind, f).catch((e) => { console.warn('[replay]', e.message); return null; }), REPLAY_BUDGET_MS)))).filter(Boolean);
  console.log(`[timing] ${wallet.slice(0, 6)} positions=${positions.length} extras=${Date.now() - t0}ms`);
  // Prefer well-known KOLs: 2026 leaderboard rank (and follower count when the label carries it).
  const board = await withTimeout(boardP, 1500) || new Map();
  const fame = (k) => {
    const r = board.get(k.wallet);
    return (r != null ? 1 + (100 - r) / 25 : 0) + (k.followers ? Math.log10(k.followers + 1) / 2 : 0);
  };
  for (const k of kols) { k.fame = fame(k); k.rank = board.has(k.wallet) ? board.get(k.wallet) + 1 : null; }
  const callerScore = (k) => k.followed.length * (1 + k.fame) + k.shared.length * 0.25;
  const callers = kols.filter((k) => k.followed.length).sort((a, b) => callerScore(b) - callerScore(a));
  const topKol = callers[0] || null;
  const villain = kols.filter((k) => k.dumpedOn.length).sort((a, b) => b.dumpProfit * (1 + b.fame / 2) - a.dumpProfit * (1 + a.fame / 2))[0] || null;
  const kolCrowd = kols.sort((a, b) => b.shared.length - a.shared.length).slice(0, 5).map(slimKol);

  return {
    wallet,
    live: true,
    identity: summaryRes?.identity || null,
    stats: { totalPnl, invested, proceeds, trades, buys, sells, tokens: tokens.length, winners, losers, winRate: tokens.length ? round((winners / tokens.length) * 100) : 0 },
    best, worst, mostTraded, paper, bags, fumbles, replays, fastest: fastestX, longest: longestX, months, hours,
    topKol: topKol && { ...slimKol(topKol), follows: topKol.follows.slice(0, 6) },
    kolRunners: callers.slice(1, 4).map((k) => ({ ...slimKol(k), n: k.followed.length })),
    villain: villain && { ...slimKol(villain), dumpProfit: round(villain.dumpProfit), yourLossThere: round(villain.yourLossThere), dumpedOn: villain.dumpedOn },
    kolCrowd,
    kolTokensChecked: focus.length,
    partial: !!positions.truncated,
    generatedAt: new Date().toISOString(),
  };
}

// ---------- charts, trades, fumbles, replays ----------
const CANDLE_TYPES = [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600], ['4h', 14400], ['1d', 86400]];
async function chart(get, mint, fromMs, toMs, maxCandles = 300) {
  const span = Math.max(60, (toMs - fromMs) / 1000);
  const [type] = CANDLE_TYPES.find(([, sec]) => span / sec <= maxCandles) || CANDLE_TYPES[CANDLE_TYPES.length - 1];
  const r = await get(`/chart/${mint}`, { type, time_from: Math.floor(fromMs / 1000), time_to: Math.floor(toMs / 1000) });
  const arr = Array.isArray(r) ? r : r?.oclhv || r?.ohlcv || r?.data || r?.candles || [];
  if (!chart.logged) { chart.logged = true; console.log(`[chart] ${mint} ${type} keys=${Array.isArray(r) ? 'array' : Object.keys(r || {}).join(',')} n=${arr.length} sample=${JSON.stringify(arr[0] || null)}`); }
  return arr
    .map((c) => ({ t: c.time > 1e12 ? c.time : c.time * 1000, h: +c.high, c: +c.close }))
    .filter((c) => isFinite(c.c) && c.c > 0)
    .sort((a, b) => a.t - b.t);
}

async function walletTrades(get, mint, wallet) {
  const r = await get(`/trades/${mint}/by-wallet/${wallet}`);
  const arr = Array.isArray(r) ? r : r?.trades || r?.data || [];
  if (!walletTrades.logged) { walletTrades.logged = true; console.log(`[trades] keys=${Array.isArray(r) ? 'array' : Object.keys(r || {}).join(',')} n=${arr.length} sample=${JSON.stringify(arr[0] || null).slice(0, 700)}`); }
  return arr.map((t) => {
    let side = t.type;
    if (side !== 'buy' && side !== 'sell') {
      const toAddr = t.to?.address || t.to?.token?.address;
      side = toAddr === mint ? 'buy' : 'sell';
    }
    const time = Number(t.time || t.timestamp || t.blockTime || 0);
    const usd = Number(t.volume?.usd ?? t.volume ?? t.volumeUsd ?? (t.amount && t.priceUsd ? t.amount * t.priceUsd : 0)) || 0;
    return { t: time > 1e12 ? time : time * 1000, side, usd: round(usd), price: Number(t.priceUsd ?? t.price?.usd ?? 0) || null };
  }).filter((t) => t.t > 0).sort((a, b) => a.t - b.t);
}

// Coins you sold that kept running: tokens sold × highest close after your last sell.
async function findFumbles(get, positions, deadline = Infinity) {
  const now = Date.now();
  const sold = positions
    .filter((p) => (p.volume?.tokensSold || 0) > 0 && (p.timing?.lastSell || 0) >= YEAR_START && (p.volume?.sellUsd || 0) >= 20)
    .sort((a, b) => (b.volume.sellUsd || 0) - (a.volume.sellUsd || 0))
    .slice(0, 10);
  const out = await pool(sold, 8, async (p) => {
    const from = p.timing.lastSell;
    // Only candles that open after your last sell (a candle's bucket can start before it).
    const candles = (await chart(get, p.token, from, now, 300)).filter((c) => c.t > from);
    if (!candles.length) return null;
    const peak = candles.reduce((m, c) => (c.c > m.c ? c : m), candles[0]);
    const avgSell = p.volume.sellUsd / p.volume.tokensSold;
    const multiple = peak.c / avgSell;
    const peakWorth = p.volume.tokensSold * peak.c;
    if (!(multiple > 1.3) || multiple > 2000) return null;
    return {
      ...tokenView(p),
      soldFor: round(p.volume.sellUsd),
      peakWorth: round(peakWorth),
      missed: round(peakWorth - p.volume.sellUsd),
      multiple: Math.round(multiple * 10) / 10,
      peakAt: peak.t,
      lastSell: from,
      nowWorth: round(p.volume.tokensSold * (p.meta?.price || 0)),
    };
  }, deadline);
  return out.filter(Boolean).sort((a, b) => b.missed - a.missed).slice(0, 5);
}

// Chart + your buys/sells on one coin, for the animated replay.
async function buildReplay(get, wallet, pos, kind, fumble) {
  let trades = [];
  try { trades = await walletTrades(get, pos.token, wallet); } catch (e) { console.warn('[replay] trades', e.message); }
  trades = trades.filter((t) => t.t >= (pos.timing?.firstTrade || 0) - 60e3);
  if (!trades.length) {
    // Fall back to the position's first buy / last sell.
    const tm = pos.timing || {};
    if (tm.firstBuy) trades.push({ t: tm.firstBuy, side: 'buy', usd: round(pos.volume?.buyUsd || pos.invested || 0) });
    if (tm.lastSell) trades.push({ t: tm.lastSell, side: 'sell', usd: round(pos.volume?.sellUsd || pos.proceeds || 0) });
  }
  if (!trades.length) return null;
  const first = trades[0].t, last = trades[trades.length - 1].t;
  const span = Math.max(last - first, 30 * 60e3);
  const from = first - span * 0.2;
  let to = fumble ? Math.max(fumble.peakAt + span * 0.15, last + span * 0.3) : last + span * 0.5;
  to = Math.min(to, Date.now());
  const candles = await chart(get, pos.token, from, to, 240);
  if (candles.length < 4) return null;
  // Merge trades that land on the same spot so markers stay readable.
  const merged = [];
  const gap = (to - from) / 70;
  for (const t of trades) {
    const prev = merged[merged.length - 1];
    if (prev && prev.side === t.side && t.t - prev.t < gap) { prev.usd = round(prev.usd + t.usd); prev.n++; }
    else merged.push({ ...t, n: 1 });
  }
  const v = tokenView(pos);
  return {
    kind, mint: pos.token, symbol: v.symbol, image: v.image, pnl: v.pnl,
    candles: candles.map((c) => [c.t, c.c]),
    trades: merged.slice(0, 40),
    fumble: fumble ? { multiple: fumble.multiple, peakAt: fumble.peakAt, missed: fumble.missed, peakWorth: fumble.peakWorth, soldFor: fumble.soldFor } : null,
  };
}

const slimKol = (k) => ({ wallet: k.wallet, name: k.name, twitter: k.twitter, avatar: k.avatar, followers: k.followers || null, rank: k.rank || null, shared: k.shared, followed: k.followed });

// 2026 KOL leaderboard by volume -> Map(wallet -> rank index). Cached in-process for 6h.
let boardCache = null;
async function kolBoard(get) {
  if (boardCache && Date.now() - boardCache.at < 6 * 3600e3) return boardCache.map;
  const params = { start: '2026-01-01', end: new Date().toISOString().slice(0, 10), sort: 'volume', direction: 'desc' };
  let r = null;
  for (const limit of [100, 50]) { r = await get('/v2/pnl/leaderboard/kols/period', { ...params, limit }).catch(() => null); if (r?.traders?.length) break; }
  const map = new Map((r?.traders || []).map((t, i) => [t.wallet, i]));
  if (map.size) boardCache = { at: Date.now(), map };
  return map;
}

async function kolLeaderboard(apiKey) {
  const get = client(apiKey);
  const params = { start: '2026-01-01', end: new Date().toISOString().slice(0, 10), sort: 'realized', limit: 10 };
  const [top, bottom] = await Promise.all([
    get('/v2/pnl/leaderboard/kols/period', { ...params, direction: 'desc' }),
    get('/v2/pnl/leaderboard/kols/period', { ...params, direction: 'asc', limit: 3 }),
  ]);
  const map = (t) => ({
    wallet: t.wallet,
    name: kolName(t.identity) || t.wallet.slice(0, 6),
    twitter: kolTwitter(t.identity),
    avatar: t.identity?.avatar || null,
    realized: round(t.period?.realized ?? t.pnl?.realized ?? 0),
    volume: round(t.period?.volume ?? 0),
    tradingDays: t.period?.tradingDays ?? null,
    winRate: t.winRate ?? null,
    trades: t.counts?.trades ?? null,
  });
  return { top: (top.traders || []).map(map), bottom: (bottom.traders || []).map(map), period: params, fetchedAt: new Date().toISOString() };
}

module.exports = { buildWrapped, kolLeaderboard };
