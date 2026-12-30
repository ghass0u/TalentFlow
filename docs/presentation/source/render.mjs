import { chromium } from 'playwright';
const [html, outDir, pdf] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto('file://' + html, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
const n = await page.locator('section.slide').count();
for (let i = 0; i < n; i++) await page.locator('section.slide').nth(i).screenshot({ path: `${outDir}/slide-${String(i + 1).padStart(2, '0')}.png` });
// Fonts check
console.log('polices :', await page.evaluate(() => ['Manrope', 'Inter'].map((f) => `${f}=${document.fonts.check(`700 20px ${f}`)}`).join(' ')));
if (pdf) await page.pdf({ path: pdf, width: '1920px', height: '1080px', printBackground: true });
await browser.close();
