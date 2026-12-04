// Card image + NFT mint (Metaplex Core). The holder's wallet pays and signs first;
// the server then adds the new asset's signature and submits.
const crypto = require('crypto');
const path = require('path');
const card = require('./card');

const SECRET = process.env.CARD_SECRET || crypto.createHash('sha256').update('trenched:' + (process.env.SOLANATRACKER_API_KEY || 'dev')).digest('hex');
const RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const MPL_CORE = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';

// ---------- signed card ids ----------
function encodeId(c) {
  const b = Buffer.from(card.pack(c), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(b).digest('base64url').slice(0, 10);
  return `${b}.${sig}`;
}
function decodeId(id) {
  const [b, sig] = String(id).split('.');
  if (!b || !sig) return null;
  const want = crypto.createHmac('sha256', SECRET).update(b).digest('base64url').slice(0, 10);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  return card.unpack(Buffer.from(b, 'base64url').toString('utf8'));
}

// ---------- PNG ----------
let Resvg;
const pngCache = new Map();
const FONTS = { display: "'Archivo Black'", body: "'Schibsted Grotesk'" };
function renderPng(c) { return svgToPng('card:' + card.pack(c), () => card.svg(c, FONTS), 1080); }
function renderOg(c) { return svgToPng('og:' + (c ? card.pack(c) : 'default'), () => card.ogSvg(c, { ...FONTS, ticker: process.env.TRENCHED_TICKER || '$TRENCHED' }), 1200); }
function renderFavicon(size) { return svgToPng('fav:' + size, () => card.favicon, size); }
function svgToPng(key, make, width) {
  if (pngCache.has(key)) return pngCache.get(key);
  Resvg = Resvg || require('@resvg/resvg-js').Resvg;
  const svg = make();
  const r = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: {
      fontFiles: [path.join(__dirname, '..', 'fonts', 'ArchivoBlack-Regular.ttf'), path.join(__dirname, '..', 'fonts', 'SchibstedGrotesk.ttf')],
      loadSystemFonts: false,
      defaultFontFamily: 'Schibsted Grotesk',
    },
  });
  const png = r.render().asPng();
  if (pngCache.size > 300) pngCache.delete(pngCache.keys().next().value);
  pngCache.set(key, png);
  return png;
}

function metadata(c, id, base) {
  const club = card.CLUBS[c.c];
  return {
    name: `Trenched '26 #${card.serial(c.w)}`,
    symbol: 'TRNCH',
    description: `${c.w}'s year in the Solana memecoin trenches. 2026 PnL ${card.usd(c.p, true)} across ${c.n} coins. Trench club: ${club.name}.`,
    image: `${base}/api/nft/${id}.png`,
    external_url: base,
    attributes: [
      { trait_type: 'Trench Club', value: club.name },
      { trait_type: '2026 PnL (USD)', value: c.p },
      { trait_type: 'Coins Aped', value: c.n },
      { trait_type: 'Win Rate', value: c.r },
      { trait_type: 'Best Coin', value: c.b || 'none' },
      { trait_type: 'Biggest Fumble', value: c.f || 'none' },
      { trait_type: 'Top Caller', value: c.k || 'none' },
      { trait_type: 'Dumped On By', value: c.x || 'nobody' },
    ],
    properties: { category: 'image', files: [{ uri: `${base}/api/nft/${id}.png`, type: 'image/png' }] },
  };
}

// ---------- mint ----------
let umiMods;
function mods() {
  if (!umiMods) {
    umiMods = {
      ...require('@metaplex-foundation/umi'),
      ...require('@metaplex-foundation/umi-bundle-defaults'),
      ...require('@metaplex-foundation/mpl-core'),
    };
  }
  return umiMods;
}
const pending = new Map(); // asset pubkey -> { signer, wallet, at }
const minted = new Map(); // wallet -> { asset, signature }

// Optional collection: set COLLECTION_ADDRESS + COLLECTION_AUTHORITY_SECRET (base58 or JSON array).
// Cards then mint into it (the server co-signs as collection authority), so holders can be
// snapshotted with Helius DAS getAssetsByGroup.
function collectionAuthority(umi) {
  const m = mods();
  const raw = process.env.COLLECTION_AUTHORITY_SECRET;
  if (!process.env.COLLECTION_ADDRESS || !raw) return null;
  const b58 = require('bs58');
  const bytes = raw.trim().startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : (b58.default || b58).decode(raw.trim());
  return m.createSignerFromKeypair(umi, umi.eddsa.createKeypairFromSecretKey(bytes));
}

async function buildMint(wallet, uri, name) {
  const m = mods();
  const umi = m.createUmi(RPC).use(m.mplCore());
  const owner = m.publicKey(wallet);
  umi.use(m.signerIdentity(m.createNoopSigner(owner)));
  const asset = m.generateSigner(umi);
  const auth = collectionAuthority(umi);
  const args = { asset, name, uri, owner };
  if (auth) {
    args.collection = await m.fetchCollection(umi, m.publicKey(process.env.COLLECTION_ADDRESS));
    args.authority = m.createNoopSigner(auth.publicKey);
  }
  const tx = await m.create(umi, args).buildWithLatestBlockhash(umi);
  // Simulate so the holder sees a clear error (e.g. not enough SOL) before signing.
  let simError = null;
  try {
    const bytes = umi.transactions.serialize(tx);
    const sim = await rpc('simulateTransaction', [Buffer.from(bytes).toString('base64'), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true }]);
    if (sim?.value?.err) simError = { err: sim.value.err, logs: (sim.value.logs || []).slice(-6) };
  } catch (e) { /* simulation is advisory */ }
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60e3) pending.delete(k);
  pending.set(asset.publicKey.toString(), { signer: asset, wallet, at: Date.now() });
  return { tx: Buffer.from(umi.transactions.serialize(tx)).toString('base64'), asset: asset.publicKey.toString(), simError };
}

async function finishMint(assetKey, signedB64) {
  const p = pending.get(assetKey);
  if (!p) throw Object.assign(new Error('Mint expired — press mint again.'), { status: 410 });
  const m = mods();
  const umi = m.createUmi(RPC).use(m.mplCore());
  let tx = umi.transactions.deserialize(new Uint8Array(Buffer.from(signedB64, 'base64')));
  const keys = tx.message.accounts.map((a) => a.toString());
  if (!keys.includes(assetKey) || !keys.includes(MPL_CORE) || keys[0] !== p.wallet) throw Object.assign(new Error('That transaction does not match this mint.'), { status: 400 });
  // Only the owner of the unwrapped wallet can mint its card: their signature must already be on
  // this exact transaction (they are fee payer + asset owner) before we add the asset co-signature.
  if (!ownerSigned(tx, p.wallet)) throw Object.assign(new Error('Only the owner of this wallet can mint its card.'), { status: 403 });
  tx = await p.signer.signTransaction(tx);
  const auth = collectionAuthority(umi);
  if (auth && keys.includes(auth.publicKey.toString())) tx = await auth.signTransaction(tx);
  const raw = Buffer.from(umi.transactions.serialize(tx)).toString('base64');
  const signature = await rpc('sendTransaction', [raw, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 }]);
  pending.delete(assetKey);
  // Wait for confirmation (best effort, ~40s).
  let status = 'sent';
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const st = await rpc('getSignatureStatuses', [[signature]]).catch(() => null);
    const s = st?.value?.[0];
    if (s?.err) throw Object.assign(new Error('Mint failed on-chain: ' + JSON.stringify(s.err)), { status: 502 });
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) { status = 'confirmed'; break; }
  }
  minted.set(p.wallet, { asset: assetKey, signature });
  return { signature, asset: assetKey, status, wallet: p.wallet };
}

function ownerSigned(tx, wallet) {
  try {
    const crypto = require('crypto');
    const b58 = require('bs58'); const dec = (b58.default || b58).decode;
    const pk = Buffer.from(dec(wallet));
    const sig = tx.signatures?.[0];
    if (!sig || pk.length !== 32 || sig.every((b) => b === 0)) return false;
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pk.toString('base64url') }, format: 'jwk' });
    return crypto.verify(null, Buffer.from(tx.serializedMessage), key, Buffer.from(sig));
  } catch (e) { console.warn('[mint] sig check', e.message); return false; }
}

async function rpc(method, params) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw Object.assign(new Error(j.error.message || 'RPC error'), { status: 502 });
  return j.result;
}

module.exports = { encodeId, decodeId, renderPng, renderOg, renderFavicon, metadata, buildMint, finishMint, minted };
