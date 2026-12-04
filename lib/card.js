// Shared by the browser (served at /card.js) and the server (PNG + NFT metadata).
// Builds the Trenched '26 collectible card as an SVG string.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrenchedCard = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const CLUBS = [
    { name: 'Professional Exit Liquidity', line: 'Callers needed someone to sell to. You raised your hand every single time.', c: ['#e8115b', '#ff4632', '#8d1b3d', '#f037a5'] },
    { name: 'Paper Hands Society', line: 'You found the winners. You just couldn’t sit through one red candle.', c: ['#ff9e1a', '#ffd23f', '#f037a5', '#ff4632'] },
    { name: 'Copytrade Cult', line: 'Your alpha source was a push notification.', c: ['#8d67ab', '#c4a6e6', '#f037a5', '#2d46b9'] },
    { name: 'The Speedrunner', line: 'In, out, in again. Your bot has a bot.', c: ['#00c2a8', '#1ed760', '#509bf5', '#cdf564'] },
    { name: 'Bagholder Supreme', line: 'Diamond hands, except the diamonds are rocks.', c: ['#ff4632', '#ff9e1a', '#f037a5', '#ffd23f'] },
    { name: 'Smart Money (Allegedly)', line: 'A 55%+ win rate in 2026. Suspicious. We’re watching your wallet now.', c: ['#1ed760', '#cdf564', '#00c2a8', '#0d7337'] },
    { name: 'The Tourist', line: 'You visited the trenches, took a few photos, and mostly made it out.', c: ['#2d46b9', '#509bf5', '#8d67ab', '#f037a5'] },
  ];

  const handle = (k) => (k ? (k.twitter ? '@' + k.twitter : k.name) : null);

  function clubIndex(d) {
    const s = d.stats || {};
    const avg = (s.trades || 0) / Math.max(1, s.tokens || 0);
    const bag = (d.bags || []).reduce((a, b) => a + (b.unrealized || 0), 0);
    const fumbleMiss = d.fumbles && d.fumbles[0] ? d.fumbles[0].missed : d.paper ? d.paper.missed : 0;
    if (d.villain && s.totalPnl < 0) return 0;
    if (fumbleMiss > Math.abs(s.totalPnl || 0) && fumbleMiss > 1000) return 1;
    if (d.topKol && d.topKol.followed && d.topKol.followed.length >= 3) return 2;
    if (d.fastest && d.fastest.holdTimeSecs < 30 && avg > 3) return 3;
    if (bag < -1000) return 4;
    if (s.winRate >= 55 && s.totalPnl > 0) return 5;
    return 6;
  }

  const short = (w) => (w && w.length > 12 ? w.slice(0, 4) + '…' + w.slice(-4) : w || '');
  function serial(str) { let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) | 0; return (Math.abs(h) % 9000) + 1000; }

  function usd(n, sign) {
    const a = Math.abs(n || 0), s = n < 0 ? '−' : sign && n > 0 ? '+' : '';
    let v;
    if (a >= 1e9) v = (a / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
    else if (a >= 1e6) v = (a / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
    else if (a >= 1e4) v = (a / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
    else v = Math.round(a).toLocaleString('en-US');
    return s + '$' + v;
  }

  // Compact, URL-safe card payload (kept small so the NFT metadata URI stays short).
  function cardData(d) {
    const s = d.stats || {};
    const f = d.fumbles && d.fumbles[0];
    const cut = (x, n) => (x ? String(x).slice(0, n) : '');
    return {
      w: short(d.wallet),
      p: Math.round(s.totalPnl || 0),
      n: s.tokens || 0,
      r: Math.round(s.winRate || 0),
      b: d.best && d.best.pnl > 0 ? cut(d.best.symbol, 12) : '',
      f: f ? cut(f.symbol, 12) : '',
      m: f ? Math.round(f.missed) : 0,
      k: cut(handle(d.topKol), 16),
      x: cut(handle(d.villain), 16),
      c: clubIndex(d),
    };
  }
  const KEYS = ['w', 'p', 'n', 'r', 'b', 'f', 'm', 'k', 'x', 'c'];
  const pack = (c) => KEYS.map((k) => String(c[k] ?? '').replace(/~/g, '')).join('~');
  function unpack(str) {
    const parts = String(str).split('~');
    if (parts.length !== KEYS.length) return null;
    const o = {};
    KEYS.forEach((k, i) => (o[k] = parts[i]));
    ['p', 'n', 'r', 'm', 'c'].forEach((k) => (o[k] = Number(o[k]) || 0));
    o.c = Math.min(CLUBS.length - 1, Math.max(0, o.c));
    return o;
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function wrap(text, max) {
    const words = text.split(' '), lines = [];
    let cur = '';
    for (const w of words) { if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
    if (cur) lines.push(cur);
    return lines;
  }

  // 1080x1350 portrait card.
  function svg(c, opts = {}) {
    const club = CLUBS[c.c] || CLUBS[6];
    const [b0, b1, b2, b3] = club.c;
    const D = opts.display || "Anybody, 'Archivo Black', Impact, sans-serif";
    const B = opts.body || "'Schibsted Grotesk', system-ui, sans-serif";
    const pos = c.p >= 0;
    const pnl = usd(c.p, true);
    const pnlSize = pnl.length > 8 ? 150 : 190;
    const clubLines = wrap(club.name.toUpperCase(), 14);
    const cs = clubLines.length > 2 ? 64 : 84;
    const no = serial(c.w);
    const stat = (x, y, w, label, value, accent) => `
      <g transform="translate(${x} ${y})">
        <rect width="${w}" height="118" rx="26" fill="#ffffff" fill-opacity="0.1" stroke="#ffffff" stroke-opacity="0.18"/>
        <text x="26" y="44" font-family="${B}" font-size="24" font-weight="600" fill="#ffffff" fill-opacity="0.72">${esc(label)}</text>
        <text x="26" y="92" font-family="${D}" font-size="${String(value).length > 13 ? 30 : 38}" font-weight="900" fill="${accent || '#ffffff'}">${esc(value)}</text>
      </g>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">
  <defs>
    <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="90"/></filter>
    <linearGradient id="holo" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#cdf564"/><stop offset=".33" stop-color="#f037a5"/><stop offset=".66" stop-color="#509bf5"/><stop offset="1" stop-color="#ffd23f"/>
    </linearGradient>
    <clipPath id="clip"><rect x="24" y="24" width="1032" height="1302" rx="56"/></clipPath>
  </defs>
  <rect width="1080" height="1350" rx="72" fill="url(#holo)"/>
  <g clip-path="url(#clip)">
    <rect width="1080" height="1350" fill="#0e0e10"/>
    <g filter="url(#soft)">
      <circle cx="160" cy="230" r="330" fill="${b0}"/>
      <circle cx="980" cy="560" r="360" fill="${b2}"/>
      <circle cx="300" cy="1180" r="380" fill="${b1}"/>
      <circle cx="900" cy="1250" r="260" fill="${b3}"/>
    </g>
    <rect width="1080" height="1350" fill="#0e0e10" fill-opacity="0.38"/>
    <text x="72" y="130" font-family="${D}" font-size="64" font-weight="900" fill="#ffffff" letter-spacing="-1">TRENCHED '26</text>
    <text x="1008" y="122" text-anchor="end" font-family="${B}" font-size="28" font-weight="700" fill="#ffffff" fill-opacity="0.8">No. ${no}</text>
    <text x="72" y="180" font-family="${B}" font-size="28" font-weight="600" fill="#ffffff" fill-opacity="0.72">${esc(c.w)} · year in the memecoin trenches</text>
    <text x="72" y="300" font-family="${B}" font-size="30" font-weight="700" fill="#ffffff" fill-opacity="0.8">2026 PnL</text>
    <text x="64" y="${300 + pnlSize * 0.92}" font-family="${D}" font-size="${pnlSize}" font-weight="900" letter-spacing="-6" fill="${pos ? '#cdf564' : '#ff6b8a'}">${esc(pnl)}</text>
    ${clubLines.map((l, i) => `<text x="72" y="${590 + i * cs}" font-family="${D}" font-size="${cs}" font-weight="900" fill="#ffffff" letter-spacing="-2">${esc(l)}</text>`).join('')}
    <text x="72" y="${606 + clubLines.length * cs}" font-family="${B}" font-size="26" font-weight="600" fill="#ffffff" fill-opacity="0.8">TRENCH CLUB</text>
    ${stat(72, 860, 444, 'Coins aped', c.n.toLocaleString('en-US'))}
    ${stat(564, 860, 444, 'Win rate', c.r + '%')}
    ${stat(72, 1000, 444, 'Best coin', c.b ? '$' + c.b : '—', '#cdf564')}
    ${stat(564, 1000, 444, 'Biggest fumble', c.f ? '$' + c.f + ' ' + usd(-c.m) : '—', '#ffd23f')}
    ${stat(72, 1140, 444, 'Top caller', c.k || 'none')}
    ${stat(564, 1140, 444, 'Dumped on by', c.x || 'nobody', '#ff9fb3')}
  </g>
</svg>`;
  }

  // 1200x630 social preview (X / Telegram / Discord). c = card data, or null for the site default.
  function ogSvg(c, opts = {}) {
    const D = opts.display || "Anybody, 'Archivo Black', Impact, sans-serif";
    const B = opts.body || "'Schibsted Grotesk', system-ui, sans-serif";
    const club = c ? CLUBS[c.c] || CLUBS[6] : CLUBS[6];
    const [b0, b1, b2, b3] = c ? club.c : ['#f037a5', '#ff4632', '#509bf5', '#cdf564'];
    const ticker = opts.ticker || '$TRENCHED';
    const bg = `
    <defs><filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="80"/></filter></defs>
    <rect width="1200" height="630" fill="#0e0e10"/>
    <g filter="url(#s)"><circle cx="140" cy="120" r="300" fill="${b0}"/><circle cx="1080" cy="160" r="280" fill="${b2}"/><circle cx="420" cy="640" r="320" fill="${b1}"/><circle cx="1050" cy="600" r="240" fill="${b3}"/></g>
    <rect width="1200" height="630" fill="#0e0e10" fill-opacity="0.35"/>`;
    if (!c) {
      return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">${bg}
      <text x="70" y="120" font-family="${B}" font-size="30" font-weight="700" fill="#ffffff" fill-opacity="0.85">The memecoin trenches · 2026 · 18+</text>
      <text x="64" y="300" font-family="${D}" font-size="150" font-weight="900" fill="#ffffff" letter-spacing="-4">Your 2026,</text>
      <text x="64" y="450" font-family="${D}" font-size="150" font-weight="900" fill="#cdf564" letter-spacing="-4">Trenched</text>
      <text x="70" y="545" font-family="${B}" font-size="32" font-weight="600" fill="#ffffff" fill-opacity="0.9">Paste your wallet. Get roasted. Mint the receipt.</text>
      <text x="1130" y="545" text-anchor="end" font-family="${D}" font-size="40" font-weight="900" fill="#cdf564">${esc(ticker)}</text></svg>`;
    }
    const pnl = usd(c.p, true);
    const pos = c.p >= 0;
    const ps = Math.min(170, Math.floor(680 / (pnl.length * 0.66)));
    const lines = wrap(club.name.toUpperCase(), 16);
    const row = (y, k, v, col) => `<text x="790" y="${y}" font-family="${B}" font-size="24" font-weight="600" fill="#ffffff" fill-opacity="0.7">${esc(k)}</text><text x="790" y="${y + 40}" font-family="${D}" font-size="${String(v).length > 15 ? 28 : 34}" font-weight="900" fill="${col || '#ffffff'}">${esc(v)}</text>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">${bg}
    <text x="64" y="92" font-family="${D}" font-size="40" font-weight="900" fill="#ffffff">Your 2026, <tspan fill="#cdf564">Trenched</tspan></text>
    <text x="66" y="134" font-family="${B}" font-size="26" font-weight="600" fill="#ffffff" fill-opacity="0.8">${esc(c.w)} · No. ${serial(c.w)}</text>
    <text x="66" y="200" font-family="${B}" font-size="26" font-weight="700" fill="#ffffff" fill-opacity="0.8">2026 PnL</text>
    <text x="58" y="${200 + ps * 0.88}" font-family="${D}" font-size="${ps}" font-weight="900" letter-spacing="-6" fill="${pos ? '#cdf564' : '#ff6b8a'}">${esc(pnl)}</text>
    ${lines.map((l, i) => `<text x="66" y="${440 + i * 62}" font-family="${D}" font-size="58" font-weight="900" fill="#ffffff" letter-spacing="-1">${esc(l)}</text>`).join('')}
    <text x="66" y="${452 + lines.length * 62}" font-family="${B}" font-size="22" font-weight="700" fill="#ffffff" fill-opacity="0.75">TRENCH CLUB · ${c.n.toLocaleString('en-US')} COINS · ${c.r}% WIN RATE</text>
    <rect x="760" y="60" width="2" height="510" fill="#ffffff" fill-opacity="0.2"/>
    ${row(110, 'Best coin', c.b ? '$' + c.b : '—', '#cdf564')}
    ${row(215, 'Biggest fumble', c.f ? '$' + c.f + ' ' + usd(-c.m) : '—', '#ffd23f')}
    ${row(320, 'Top caller', c.k || 'none')}
    ${row(425, 'Dumped on by', c.x || 'nobody', '#ff9fb3')}
    <text x="790" y="560" font-family="${D}" font-size="34" font-weight="900" fill="#cdf564">${esc(ticker)}</text>
    </svg>`;
  }

  const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><radialGradient id="g" cx="30%" cy="25%" r="90%"><stop offset="0" stop-color="#cdf564"/><stop offset=".5" stop-color="#f037a5"/><stop offset="1" stop-color="#2d46b9"/></radialGradient></defs><rect width="64" height="64" rx="16" fill="url(#g)"/><text x="32" y="45" text-anchor="middle" font-family="Archivo Black, Impact, sans-serif" font-size="36" font-weight="900" fill="#0e0e10">T</text></svg>`;

  return { CLUBS, clubIndex, cardData, pack, unpack, svg, ogSvg, favicon, usd, short, serial, handle };
});
