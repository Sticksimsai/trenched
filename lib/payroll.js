// Shift payroll: every SHIFT_HOURS, claim $TRENCHED creator fees into the payout wallet, snapshot
// card holders, keep the ones still holding a minimum $TRENCHED bag, then split the pot:
//   ~70% to the top 10 card shares on X by impressions gained this shift (proportional),
//   ~30% to 3 random eligible holders (seeded by a Solana blockhash, so anyone can re-check the draw).
// Each holder counts once no matter how many cards they hold. The payout key lives only in env.
// Safety: PAYOUT_LIVE must be "true" to send anything; per-shift and per-winner caps; a SOL reserve.
const crypto = require('crypto');
const web3 = require('@solana/web3.js');
const bs58m = require('bs58');
const bs58 = bs58m.default || bs58m;
const store = require('./store');

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const cfg = () => ({
  enabled: env('PAYROLL_ENABLED', 'false') === 'true',
  live: env('PAYOUT_LIVE', 'false') === 'true',
  hours: Math.max(0.25, +env('SHIFT_HOURS', 2)),
  maxSol: +env('PAYOUT_MAX_SOL', 2), // hard cap per shift
  reserveSol: +env('PAYOUT_RESERVE_SOL', 0.05), // never spend below this
  maxWinnerFrac: +env('PAYOUT_MAX_WINNER_FRAC', 0.25), // no single wallet gets more than this share of a pot
  minPotSol: +env('PAYOUT_MIN_POT_SOL', 0.02),
  topN: +env('PAYOUT_TOP_N', 10),
  randN: +env('PAYOUT_RANDOM_N', 3),
  topShare: +env('PAYOUT_TOP_SHARE', 0.7),
  claim: env('CLAIM_FEES', 'true') === 'true',
  mint: env('TRENCHED_CA', ''),
  minHold: +env('MIN_HOLD', 0), // whole $TRENCHED tokens
  collection: env('COLLECTION_ADDRESS', ''),
  xToken: env('X_BEARER_TOKEN', ''),
  rpc: env('HELIUS_API_KEY', '') ? `https://mainnet.helius-rpc.com/?api-key=${env('HELIUS_API_KEY')}` : env('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com'),
});

function payoutKeypair() {
  const raw = env('PAYOUT_SECRET', '');
  if (!raw) return null;
  const bytes = raw.trim().startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw.trim());
  return web3.Keypair.fromSecretKey(bytes);
}

async function rpc(method, params) {
  const r = await fetch(cfg().rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}
const conn = () => new web3.Connection(cfg().rpc, { commitment: 'confirmed', fetch: (...a) => globalThis.fetch(...a) });

// ---------- 1. claim creator fees (PumpPortal local tx, signed here) ----------
async function claimFees(kp) {
  const r = await fetch('https://pumpportal.fun/api/trade-local', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ publicKey: kp.publicKey.toBase58(), action: 'collectCreatorFee', priorityFee: 0.00001 }),
  });
  if (r.status !== 200) throw new Error(`claim build ${r.status} ${r.statusText}`);
  const tx = web3.VersionedTransaction.deserialize(new Uint8Array(await r.arrayBuffer()));
  tx.sign([kp]);
  const c = conn();
  const sig = await c.sendRawTransaction(tx.serialize(), { maxRetries: 5 });
  await c.confirmTransaction(sig, 'confirmed');
  return sig;
}

// ---------- 2. holders ----------
async function snapshot() {
  const c = cfg();
  const assets = [];
  if (c.collection) {
    for (let page = 1; page < 50; page++) {
      const res = await rpc('getAssetsByGroup', { groupKey: 'collection', groupValue: c.collection, page, limit: 1000 });
      const items = res?.items || [];
      assets.push(...items);
      if (items.length < 1000) break;
    }
  } else {
    const ids = [...store.minted.values()].map((m) => m.asset).filter(Boolean);
    for (let i = 0; i < ids.length; i += 1000) assets.push(...((await rpc('getAssetBatch', { ids: ids.slice(i, i + 1000) })) || []).filter(Boolean));
  }
  const live = assets.filter((a) => a && !a.burnt && a.ownership?.owner);
  const ownerOf = new Map(live.map((a) => [a.id, a.ownership.owner]));
  const holders = new Map(); // owner -> card count
  for (const a of live) holders.set(a.ownership.owner, (holders.get(a.ownership.owner) || 0) + 1);
  return { ownerOf, holders, cards: live.length };
}

async function bagOf(owner, mint) {
  const res = await rpc('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed' }]);
  return (res?.value || []).reduce((s, a) => s + (a.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0);
}
async function eligibleOf(holders) {
  const c = cfg();
  const owners = [...holders.keys()];
  if (!c.mint || !c.minHold) return new Set(owners);
  const ok = new Set();
  let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (i < owners.length) {
      const o = owners[i++];
      try { if ((await bagOf(o, c.mint)) >= c.minHold) ok.add(o); } catch (e) { /* treat as not eligible this shift */ }
    }
  }));
  return ok;
}

// ---------- 3. X impressions ----------
const TWEET_RE = /(?:x|twitter)\.com\/(?:[A-Za-z0-9_]+|i\/web)\/status\/(\d{5,25})/;
async function xTweets(ids) {
  const out = new Map();
  const t = cfg().xToken;
  if (!t || !ids.length) return out;
  for (let i = 0; i < ids.length; i += 100) {
    const u = `https://api.x.com/2/tweets?ids=${ids.slice(i, i + 100).join(',')}&tweet.fields=public_metrics,created_at,entities,author_id&expansions=author_id&user.fields=username`;
    const r = await fetch(u, { headers: { authorization: `Bearer ${t}` } });
    if (!r.ok) throw new Error(`X API ${r.status}`);
    const j = await r.json();
    const users = new Map((j.includes?.users || []).map((x) => [x.id, x.username]));
    for (const tw of j.data || []) out.set(tw.id, { ...tw, username: users.get(tw.author_id) });
  }
  return out;
}

async function submitShare(url, walletHint) {
  const c = cfg();
  const m = String(url || '').match(TWEET_RE);
  if (!m) throw Object.assign(new Error('Paste a link to your post on X (x.com/…/status/…).'), { status: 400 });
  const id = m[1];
  if (store.shares.has(id)) return { ok: true, already: true, share: store.shares.get(id) };
  if (!c.xToken) throw Object.assign(new Error('Share tracking is not switched on yet.'), { status: 503 });
  const tw = (await xTweets([id])).get(id);
  if (!tw) throw Object.assign(new Error("Couldn't find that post. Is the account public?"), { status: 404 });
  const links = (tw.entities?.urls || []).map((u) => u.expanded_url || u.url || '');
  const wallets = links.map((l) => (l.match(/[?&]wallet=([1-9A-HJ-NP-Za-km-z]{32,44})/) || [])[1]).filter(Boolean);
  const wallet = wallets.find((w) => store.minted.has(w)) || (walletHint && wallets.includes(walletHint) ? walletHint : null);
  if (!wallet) throw Object.assign(new Error("That post needs to link your Trenched card (the link from 'Post on X'), and the card has to be minted."), { status: 400 });
  const recent = [...store.shares.values()].filter((x) => x.wallet === wallet && Date.now() - x.submittedAt < 864e5);
  if (recent.length >= 5) throw Object.assign(new Error('Max 5 posts per card per day.'), { status: 429 });
  const share = { tweetId: id, url: `https://x.com/${tw.username || 'i/web'}/status/${id}`, wallet, author: tw.username || null, submittedAt: Date.now(), createdAt: tw.created_at, lastImpr: 0, impr: tw.public_metrics?.impression_count || 0 };
  store.shares.set(id, share);
  store.save();
  return { ok: true, share };
}

// ---------- 4. the shift ----------
const LAMPORTS = web3.LAMPORTS_PER_SOL;
function seededPick(list, n, seedHex) {
  const arr = [...list].sort();
  const picks = [];
  let h = seedHex;
  while (picks.length < n && arr.length) {
    h = crypto.createHash('sha256').update(h).digest('hex');
    const idx = Number(BigInt('0x' + h.slice(0, 15)) % BigInt(arr.length));
    picks.push(arr.splice(idx, 1)[0]);
  }
  return picks;
}

let running = false;
async function runShift({ reason = 'schedule' } = {}) {
  if (running) throw Object.assign(new Error('A shift is already running.'), { status: 409 });
  running = true;
  const c = cfg();
  const id = `S${Date.now().toString(36).toUpperCase()}`;
  const shift = { id, at: Date.now(), reason, dry: !c.live, notes: [], winners: [], txs: [], pot: 0, paid: 0 };
  try {
    const kp = payoutKeypair();
    if (!kp) shift.notes.push('No payout wallet configured.');
    const cn = conn();
    if (kp && c.live && c.claim) {
      try { shift.claimTx = await claimFees(kp); } catch (e) { shift.notes.push('Fee claim skipped: ' + e.message); }
    }
    const bal = kp ? (await cn.getBalance(kp.publicKey)) / LAMPORTS : 0;
    shift.balance = +bal.toFixed(6);
    shift.pot = +Math.max(0, Math.min(bal - c.reserveSol - 0.002, c.maxSol)).toFixed(6);

    const snap = await snapshot();
    const eligible = await eligibleOf(snap.holders);
    shift.cards = snap.cards; shift.holders = snap.holders.size; shift.eligible = eligible.size;

    // Top shares by impressions gained since last shift. Payee = current owner of that wallet's card.
    const shares = [...store.shares.values()].filter((s) => Date.now() - s.submittedAt < 14 * 864e5);
    let tweets = new Map();
    try { tweets = await xTweets(shares.map((s) => s.tweetId)); } catch (e) { shift.notes.push(e.message); }
    const scored = [];
    for (const s of shares) {
      const tw = tweets.get(s.tweetId);
      if (!tw) continue;
      const now = tw.public_metrics?.impression_count || 0;
      s.impr = now;
      const gained = Math.max(0, now - (s.lastImpr || 0));
      const asset = store.minted.get(s.wallet)?.asset;
      const owner = asset && snap.ownerOf.get(asset);
      if (gained > 0 && owner && eligible.has(owner)) scored.push({ s, owner, gained });
    }
    scored.sort((a, b) => b.gained - a.gained);
    const top = [];
    const seenOwner = new Set();
    for (const x of scored) { if (seenOwner.has(x.owner)) continue; seenOwner.add(x.owner); top.push(x); if (top.length >= c.topN) break; }

    const bh = await cn.getLatestBlockhash('finalized');
    shift.seed = crypto.createHash('sha256').update(bh.blockhash + id).digest('hex');
    shift.blockhash = bh.blockhash;
    const randomPool = [...eligible].filter((o) => !seenOwner.has(o));
    const lucky = seededPick(randomPool.length >= c.randN ? randomPool : [...eligible], c.randN, shift.seed);

    if (shift.pot >= c.minPotSol) {
      const cap = shift.pot * c.maxWinnerFrac;
      const topPot = top.length ? shift.pot * c.topShare : 0;
      const totalGain = top.reduce((s, x) => s + x.gained, 0) || 1;
      for (const x of top) shift.winners.push({ kind: 'top', to: x.owner, card: x.s.wallet, tweet: x.s.url, author: x.s.author, impr: x.gained, sol: Math.min(cap, topPot * x.gained / totalGain) });
      const randPot = lucky.length ? shift.pot * (1 - c.topShare) : 0;
      for (const o of lucky) shift.winners.push({ kind: 'random', to: o, sol: Math.min(cap, randPot / lucky.length) });
      for (const w of shift.winners) w.sol = Math.floor(w.sol * 1e6) / 1e6;
      if (!top.length) shift.notes.push('No eligible shares this shift; the 70% rolls over.');
      if (!lucky.length) shift.notes.push('No eligible holders this shift; the 30% rolls over.');
    } else shift.notes.push(`Pot below ${c.minPotSol} SOL; rolls over.`);

    // Pay (merged per address, 8 transfers per tx).
    const pay = new Map();
    for (const w of shift.winners) if (w.sol > 0) pay.set(w.to, (pay.get(w.to) || 0) + w.sol);
    shift.paid = +[...pay.values()].reduce((a, b) => a + b, 0).toFixed(6);
    if (shift.paid > shift.pot + 1e-9) throw new Error('Payout exceeded pot; aborted.');
    if (c.live && kp && pay.size) {
      const entries = [...pay.entries()];
      for (let i = 0; i < entries.length; i += 8) {
        const tx = new web3.Transaction();
        for (const [to, sol] of entries.slice(i, i + 8)) tx.add(web3.SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: new web3.PublicKey(to), lamports: Math.floor(sol * LAMPORTS) }));
        try {
          const sig = await web3.sendAndConfirmTransaction(cn, tx, [kp], { commitment: 'confirmed', maxRetries: 5 });
          shift.txs.push(sig);
          for (const [to] of entries.slice(i, i + 8)) for (const w of shift.winners) if (w.to === to) w.tx = sig;
        } catch (e) { shift.notes.push('Payout batch failed: ' + e.message); }
      }
    }
    // Impressions counted this shift don't count again next shift.
    for (const s of shares) if (tweets.has(s.tweetId)) s.lastImpr = s.impr;
    store.meta.lastShiftAt = shift.at;
    store.shifts.push(shift);
    store.save();
    console.log(`[payroll] ${id} ${shift.dry ? 'DRY' : 'LIVE'} pot=${shift.pot} paid=${shift.paid} winners=${shift.winners.length} ${shift.notes.join(' | ')}`);
    return shift;
  } finally { running = false; }
}

function start() {
  const c = cfg();
  if (!c.enabled) { console.log('[payroll] off (set PAYROLL_ENABLED=true)'); return; }
  console.log(`[payroll] on · every ${c.hours}h · ${c.live ? 'LIVE payouts' : 'DRY RUN (set PAYOUT_LIVE=true to pay)'}`);
  setInterval(() => {
    if (Date.now() - (store.meta.lastShiftAt || 0) >= cfg().hours * 3600e3 && !running) runShift().catch((e) => console.warn('[payroll] shift failed', e.message));
  }, 5 * 60e3).unref();
}

function publicView() {
  const c = cfg();
  const kp = (() => { try { return payoutKeypair(); } catch { return null; } })();
  return {
    enabled: c.enabled, live: c.live, hours: c.hours, maxSol: c.maxSol, topShare: c.topShare, topN: c.topN, randN: c.randN,
    minHold: c.minHold, mint: c.mint || null, payoutWallet: kp ? kp.publicKey.toBase58() : null,
    nextShiftAt: c.enabled ? (store.meta.lastShiftAt || Date.now()) + c.hours * 3600e3 : null,
    shifts: store.shifts.slice(-50).reverse(),
  };
}

module.exports = { runShift, submitShare, start, publicView, seededPick, _cfg: cfg };
