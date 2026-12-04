# Trenched '26

Wrapped-style year-in-review for the Solana memecoin trenches. Paste a wallet → a tap-through story:

**Side A — the year (everyone sees this):** memecoin market cap −48%, zero new $1B memes, Pump.fun's $1B revenue and 0.26% graduation rate, a 12-track "2026 mixtape" timeline, top memes by market cap, and the live 2026 KOL leaderboard (top 5 by realized PnL + the biggest KOL loser).

**Side B — you:** coins aped, trades, 2026 PnL with a roast line, #1 coin, heavy rotation (top 5 most traded), worst coin, paper-hands award (what your sold tokens are worth today), bags still held, fastest flip / longest hold, **your #1 caller** (the KOL who bought before you most often), **the KOL who dumped on you hardest** (bought before you, sold after you bought, profited on coins you lost on), peak month + degen hour, your Trench Club, and a shareable summary card (save PNG / post on X).

## Data
All wallet and KOL numbers come from the [Solana Tracker PnL v2 API](https://docs.solanatracker.io/guides/pnl-v2/overview):
- `GET /v2/pnl/wallets/:wallet` and `/positions` (paged, stops at trades before 2026-01-01)
- `GET /v2/pnl/tokens/:mint/first-buyers` + `/traders` on your 10 biggest coins, filtered to wallets labelled `kol`
- `GET /v2/pnl/leaderboard/kols/period?start=2026-01-01` for the global leaderboard (cached 6h)

Year-recap facts are hard-coded with sources listed on the landing page.

Caveats: PnL for coins first bought in 2025 includes their 2025 PnL. "Dumped on you" is chart overlap, not proof of intent. Pump.fun follower counts aren't used — there's no documented public API for them.

## Run
```
SOLANATRACKER_API_KEY=xxx node server.js   # http://localhost:3000
```
No dependencies. Without a key the site runs the demo wallet only.

## Deploy (Render)
Push to GitHub → New Blueprint (uses `render.yaml`) → set `SOLANATRACKER_API_KEY`. A lookup costs roughly 3–25 API calls; results are cached 30 min per wallet and lookups are rate-limited to 6/min per IP.
