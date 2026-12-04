// One-time: create the Trenched '26 Metaplex Core collection.
// Usage: COLLECTION_AUTHORITY_SECRET=<base58 or JSON array> PUBLIC_URL=https://trenched.wtf node scripts/create-collection.js
// The authority wallet pays (~0.003 SOL) and becomes the collection's update authority.
// Then set COLLECTION_ADDRESS (printed below) and COLLECTION_AUTHORITY_SECRET on Render.
const { createUmi } = require('@metaplex-foundation/umi-bundle-defaults');
const { generateSigner, keypairIdentity } = require('@metaplex-foundation/umi');
const { mplCore, createCollection } = require('@metaplex-foundation/mpl-core');
const b58m = require('bs58'); const b58 = b58m.default || b58m;

(async () => {
  const raw = process.env.COLLECTION_AUTHORITY_SECRET;
  if (!raw) throw new Error('Set COLLECTION_AUTHORITY_SECRET');
  const base = (process.env.PUBLIC_URL || 'https://trenched.wtf').replace(/\/$/, '');
  const umi = createUmi(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com').use(mplCore());
  const bytes = raw.trim().startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : b58.decode(raw.trim());
  umi.use(keypairIdentity(umi.eddsa.createKeypairFromSecretKey(bytes)));
  const collection = generateSigner(umi);
  await createCollection(umi, { collection, name: "Trenched '26", uri: `${base}/api/collection.json` }).sendAndConfirm(umi);
  console.log('COLLECTION_ADDRESS=' + collection.publicKey.toString());
})().catch((e) => { console.error(e); process.exit(1); });
