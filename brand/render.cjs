const assert = require('node:assert/strict');
const { mkdir, readdir, readFile } = require('node:fs/promises');
const { join } = require('node:path');
const sharp = require('../web/node_modules/sharp');

const ink = '#0B0B0A';
const paper = '#F4F1E8';
const yellow = '#F0B90B';
const output = join(__dirname, 'png');

function canvas(width, height, background = ink) {
  return sharp({ create: { width, height, channels: 3, background } });
}

function raster(svg, width) {
  const [, w, h] = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  const height = Math.round(width * h / w);
  const sized = svg.replace('<svg ', `<svg width="${width}" height="${height}" `);
  return sharp(Buffer.from(sized));
}

function label(content) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="558" height="32">
    <text x="0" y="23" fill="${paper}" font-family="Menlo, monospace" font-size="20">${content}</text>
  </svg>`);
}

async function renderConcept(stem, index) {
  const [mark, lockup] = await Promise.all(['mark', 'lockup'].map(kind =>
    readFile(join(__dirname, `${stem}-${kind}.svg`), 'utf8')));
  const markPath = svg => svg.match(/<path[^>]+\/>/)[0];
  assert.equal(markPath(lockup), markPath(mark), stem);

  const panels = [];
  for (const [theme, background] of [['dark', ink], ['light', paper]]) {
    const onTheme = svg => theme === 'light' ? svg.replaceAll(yellow, ink).replaceAll(paper, ink) : svg;
    const logo = onTheme(lockup);
    await Promise.all([
      raster(onTheme(mark), 512).flatten({ background }).png()
        .toFile(join(output, `${stem}-mark-${theme}.png`)),
      raster(logo, 1000).png().toBuffer().then(input =>
        canvas(1200, 320, background).composite([{ input, left: 100, top: 75 }]).png()
          .toFile(join(output, `${stem}-lockup-${theme}.png`))),
    ]);
    const input = await raster(logo, 462).png().toBuffer();
    panels.push(await canvas(558, 124, background)
      .composite([{ input, left: 48, top: 23 }]).png().toBuffer());
  }

  const samples = await Promise.all([16, 32, 64].map(async (size, i) => {
    const native = await raster(mark, size).flatten({ background: ink }).png().toBuffer();
    const input = await sharp(native).resize(size * 4, size * 4, { kernel: 'nearest' }).png().toBuffer();
    return [{ input, left: [24, 124, 288][i], top: 256 - size * 4 },
      { input: label(`${size} px`), left: 0, top: 0 }];
  }));
  // Use narrow crops of the shared label SVG to place each caption under its sample.
  const strips = [];
  for (const [sample, caption] of samples) {
    const input = await sharp(caption.input).extract({ left: 0, top: 0, width: 66, height: 32 }).png().toBuffer();
    strips.push(sample, { input, left: sample.left, top: 265 });
  }
  const favicon = await canvas(558, 302).composite(strips).png().toBuffer();
  await sharp(favicon).toFile(join(output, `${stem}-favicon.png`));

  const left = 36 + index % 2 * 594;
  const top = 30 + Math.floor(index / 2) * 646;
  const [code, name] = stem.split('-', 2);
  return [
    { input: label(`${code.toUpperCase()} ${name}`), left, top },
    { input: panels[0], left, top: top + 46 },
    { input: panels[1], left, top: top + 182 },
    { input: favicon, left, top: top + 315 },
  ];
}

async function main() {
  await mkdir(output, { recursive: true });
  const files = (await readdir(__dirname)).sort();
  const stems = files.filter(name => /^c[1-4]-.+-mark\.svg$/.test(name))
    .map(name => name.replace('-mark.svg', ''));
  const revised = files.filter(name => /^r2[a-c]-.+-mark\.svg$/.test(name))
    .map(name => name.replace('-mark.svg', ''));
  assert.equal(stems.length, 4);
  assert.deepEqual(revised.map(stem => stem.split('-')[0]), ['r2a', 'r2b', 'r2c']);
  const [tiles, roundTwo] = await Promise.all([
    Promise.all(stems.map(renderConcept)),
    Promise.all(revised.map(renderConcept)),
  ]);
  const reference = tiles[0].map(tile => ({
    ...tile, left: tile.left + 594, top: tile.top + 646,
  }));
  reference[0].input = label('C1 punch (round 1)');
  await Promise.all([
    canvas(1224, 1308).composite(tiles.flat()).png().toFile(join(output, 'comparison.png')),
    canvas(1224, 1308).composite([...roundTwo.flat(), ...reference]).png()
      .toFile(join(output, 'comparison-r2.png')),
  ]);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
