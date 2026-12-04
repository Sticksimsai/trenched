# Trenched '26

Wrapped-style year-in-review for the Solana memecoin trenches. Paste a wallet → a tap-through story:

**Side A — the year (everyone sees this):** memecoin market cap −48%, zero new $1B memes, Pump.fun's $1B revenue and 0.26% graduation rate, a 12-track "2026 mixtape" timeline, top memes by market cap, and the live 2026 KOL leaderboard (top 5 by realized PnL + the biggest KOL loser).

**Side B — you** (now also: Hall of Fumbles — coins you sold that kept running, valued at their peak after your last sell; animated trade replays of your biggest fumble and best trade with your buys/sells on the chart; and a mintable NFT card at the end): coins aped, trades, 2026 PnL with a roast line, #1 coin, heavy rotation (top 5 most traded), worst coin, paper-hands award (what your sold tokens are worth today), bags still held, fastest flip / longest hold, **your #1 caller** (the KOL who bought before you most often), **the KOL who dumped on you hardest** (bought before you, sold after you bought, profited on coins you lost on), peak month + degen hour, your Trench Club, and a shareable summary card (save PNG / post on X).

## Data
All wallet and KOL numbers come from the [Solana Tracker PnL v2 API](https://docs.solanatracker.io/guides/pnl-v2/overview):
- `GET /v2/pnl/wallets/:wallet` and `/positions` (paged, stops at trades before 2026-01-01)
- `GET /v2/pnl/tokens/:mint/first-buyers` + `/traders` on your 10 biggest coins, filtered to wallets labelled `kol`
- `GET /v2/pnl/leaderboard/kols/period?start=2026-01-01` for the global leaderboard (cached 6h)

Year-recap facts are hard-coded with sources listed on the landing page.

Caveats: PnL for coins first bought in 2025 includes their 2025 PnL. "Dumped on you" is chart overlap, not proof of intent. Pump.fun follower counts aren't used — there's no documented public API for them.

## NFT card
The end card is a Metaplex Core NFT. `/api/mint/build` builds the mint with the holder's wallet as payer + owner (only the wrapped wallet can mint, ~0.004 SOL rent); the wallet signs first, then the server adds the new asset's signature and submits via `SOLANA_RPC_URL`. Image + metadata are served statelessly from `/api/nft/<signed-id>.png|.json` — so set `PUBLIC_URL` to your final domain **before** people mint (it's baked into each NFT's metadata URI). Fonts in `/fonts` are OFL (licences included).

## Share loop
Share links are `/?wallet=<addr>&c=<signed card id>`. The server renders that wallet's card as a 1200×630 `og:image` (`/api/og/<id>.png`) with `twitter:card=summary_large_image`, statelessly from the signed id, so X's crawler gets it instantly without recomputing the wallet. Plain `/?wallet=` uses the cached result if there is one, else the site-wide `/og.png`.

Env: `TRENCHED_CA` (the $TRENCHED mint; shown on the landing page, end card and share text — leave unset for "CA coming soon"), `TRENCHED_TICKER` (default `$TRENCHED`), `CACHE_DIR` (optional; point at a Render disk such as `/var/data/cache` so wallet results survive deploys).

Caching: wallet results are fresh for 6h and served instantly for up to 7 days while a background refresh runs.

## AI media (Higgsfield)
- Shared clips in `public/clips/` were generated once with Seedance 2.5 (AI-generated, labelled on the site).
- Per-wallet poster: set `HIGGSFIELD_API_KEY` (`<key id>:<key secret>` from console.higgsfield.ai; the API is billed in USD, separate from higgsfield.ai plan credits). Each new wallet triggers one image (`HIGGSFIELD_MODEL`, default `higgsfield-ai/soul/v2/standard`) shown in the trophy frame on the best-coin slide. `HF_DAILY_CAP` (default 150) caps spend per day. Without a key the slide shows the coin logo.

## Run
```
npm ci
SOLANATRACKER_API_KEY=xxx SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=xxx node server.js   # http://localhost:3000
```
 Without a key the site runs the demo wallet only.

## Deploy (Render)
Push to GitHub → New Blueprint (uses `render.yaml`) → set `SOLANATRACKER_API_KEY`. A lookup costs roughly 3–25 API calls; results are cached 30 min per wallet and lookups are rate-limited to 6/min per IP.
