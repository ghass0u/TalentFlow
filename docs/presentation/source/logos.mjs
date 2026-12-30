import { chromium } from 'playwright';
import fs from 'node:fs';
const dir = process.argv[2];
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const name of ['talentflow-logo-horizontal', 'talentflow-logo-horizontal-white']) {
  const svg = fs.readFileSync(`${dir}/${name}.svg`, 'utf8');
  await page.setContent(`<html><head><link href="https://fonts.googleapis.com/css2?family=Inter:wght@500&display=block" rel="stylesheet"><style>html,body{margin:0;background:transparent}svg{width:1280px;height:240px;display:block}</style></head><body>${svg}</body></html>`);
  await page.waitForLoadState('networkidle'); await page.evaluate(() => document.fonts.ready);
  await page.locator('svg').screenshot({ path: `${dir}/${name}.png`, omitBackground: true });
}
await browser.close();
