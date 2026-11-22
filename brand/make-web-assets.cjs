const sharp = require(require('path').join(__dirname, '../web/node_modules/sharp'));
const fs = require('fs'); const path = require('path');
const pub = path.join(__dirname, '../web/public');
const mark = fs.readFileSync(path.join(__dirname, 'r2b-counterfoil-mark.svg'), 'utf8');
const lock = fs.readFileSync(path.join(__dirname, 'r2b-counterfoil-lockup.svg'), 'utf8');
const inner = (s) => s.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
(async () => {
  for (const [n, s] of [['favicon-32.png', 32], ['favicon-16.png', 16], ['apple-touch-icon.png', 180], ['icon-512.png', 512]]) {
    const pad = n.startsWith('apple') || n.startsWith('icon-512');
    const svg = pad
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#0B0B0A"/><g transform="translate(4 4)">${inner(mark)}</g></svg>`
      : mark;
    await sharp(Buffer.from(svg), { density: 2400 }).resize(s, s).png().toFile(path.join(pub, n));
  }
  // OG 1200x630: ticket stub layout
  const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#0B0B0A"/>
  <rect x="60" y="90" width="1080" height="450" rx="6" fill="#151511" stroke="#2A2A24" stroke-width="2"/>
  <circle cx="860" cy="90" r="22" fill="#0B0B0A"/><circle cx="860" cy="540" r="22" fill="#0B0B0A"/>
  <line x1="860" y1="122" x2="860" y2="508" stroke="#F0B90B" stroke-width="4" stroke-dasharray="4 14" stroke-linecap="round"/>
  <g transform="translate(120 190) scale(3.6)">${inner(lock)}</g>
  <text x="122" y="400" font-family="Menlo, monospace" font-size="34" fill="#F4F1E8">Raffles and limited spots</text>
  <text x="122" y="446" font-family="Menlo, monospace" font-size="34" fill="#F4F1E8">for AI agents on BNB Chain.</text>
  <text x="900" y="250" font-family="Menlo, monospace" font-size="22" fill="#8C897F">ADMIT</text>
  <text x="900" y="330" font-family="Menlo, monospace" font-size="64" font-weight="700" fill="#F0B90B">ONE</text>
  <text x="900" y="380" font-family="Menlo, monospace" font-size="22" fill="#8C897F">per .ai agent</text>
  </svg>`;
  await sharp(Buffer.from(og)).png().toFile(path.join(pub, 'og.png'));
  console.log('ok');
})();
