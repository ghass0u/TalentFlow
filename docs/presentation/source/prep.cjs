// Recadrages des captures réelles et rendu des logos (via Chromium pour la police Inter).
const sharp = require('sharp');
const path = require('path');
const fs = require('fs');
const S = (f) => path.join(__dirname, 'shots', f);
const A = (f) => path.join(__dirname, 'assets', f);
const fade = (w, h, px) =>
  Buffer.from(`<svg width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity="1"/></linearGradient></defs><rect x="0" y="${h - px}" width="${w}" height="${px}" fill="url(#g)"/></svg>`);
async function crop(src, out, { left = 0, top = 0, width, height, fadePx = 0 }) {
  let img = sharp(S(src)).extract({ left, top, width, height });
  if (fadePx) img = sharp(await img.png().toBuffer()).composite([{ input: fade(width, height, fadePx), top: 0, left: 0 }]);
  await img.png().toFile(A(out));
}
(async () => {
  await crop('pipeline-wide.png', 'laptop-pipeline.png', { width: 2592, height: 1620 });
  await crop('analytics-wide.png', 'laptop-analytics.png', { width: 2592, height: 1620 });
  await crop('pipeline-wide.png', 'kanban.png', { left: 420, top: 455, width: 2260, height: 780 });
  await crop('pipeline.png', 'solution.png', { width: 2160, height: 1350 });
  await crop('feedback-emilie.png', 'collaboration.png', { width: 2160, height: 1350 });
  await crop('analytics-wide.png', 'analytics-detail.png', { left: 400, top: 300, width: 1250, height: 700 });
  // Vignettes des étapes (zone de contenu, sans la barre latérale) — ratio 1,6.
  await crop('careers-job.png', 'step-create.png', { left: 460, top: 0, width: 1440, height: 900 });
  await crop('candidates.png', 'step-collect.png', { left: 400, top: 0, width: 1760, height: 1100 });
  await crop('copilot.png', 'step-evaluate.png', { left: 400, top: 0, width: 1760, height: 1100 });
  await crop('feedback-emilie.png', 'step-collaborate.png', { left: 400, top: 0, width: 1760, height: 1100 });
  await crop('offer.png', 'step-hire.png', { left: 400, top: 0, width: 1760, height: 1100 });
  // Panneaux Copilot (cartes de 1032 px de large).
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'crops.json'), 'utf8'));
  for (const [name, c] of Object.entries(cfg)) await crop(c.src, name, { left: 0, top: c.top, width: 1032, height: c.height, fadePx: 140 });
  console.log('recadrages ok');
})();
