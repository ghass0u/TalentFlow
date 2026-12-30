import { chromium } from 'playwright';
const [out, idsJson] = process.argv.slice(2);
const ids = JSON.parse(idsJson);
const B = 'http://localhost:3000';
const browser = await chromium.launch();
const errors = [];
async function session(email, h = 900) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: h }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${email}: ${e.message}`));
  if (email) {
    const r = await p.request.post(B + '/api/v1/auth/login', { headers: { 'x-requested-with': 'talentflow', origin: B, 'content-type': 'application/json' }, data: { email, password: process.env.DEMO_PW } });
    if (!r.ok()) throw new Error('login ' + email + ' ' + r.status());
  }
  return p;
}
const settle = async (p) => {
  await p.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await p.waitForLoadState('networkidle');
  await p.waitForFunction(() => !document.querySelector('.animate-pulse,[aria-busy="true"]'), null, { timeout: 15000 }).catch(() => errors.push('squelette encore visible: ' + p.url()));
  await p.waitForTimeout(1200);
};
const go = async (p, url) => { await p.goto(B + url, { waitUntil: 'networkidle' }); await settle(p); };
const tab = async (p, name) => { await p.getByRole('tab', { name }).first().click(); await settle(p); };
const shot = (p, name, full = false) => p.screenshot({ path: `${out}/${name}.png`, fullPage: full });
const card = (p, name) => p.getByRole('heading', { name, exact: true }).first().locator('xpath=ancestor::*[contains(@class,"rounded")][1]');

const k = await session('recruteur@demo.test');
await go(k, `/app/jobs/${ids.job}`); await shot(k, '01-pipeline');
await go(k, `/app/applications/${ids.emilie}`); await tab(k, /Évaluations/); await shot(k, '04-evaluations', true);
await go(k, `/app/applications/${ids.emilie}?tab=offer`); await shot(k, '05-proposition', true);
await go(k, `/app/applications/${ids.julien}`); await tab(k, 'Copilot IA'); await shot(k, '06-analyse-full', true);
await card(k, 'Lecture assistée du dossier').screenshot({ path: `${out}/06-analyse-card.png` });
await go(k, `/app/applications/${ids.rayan}`); await tab(k, 'Copilot IA'); await shot(k, '07-refus-full', true);
await card(k, 'Message de refus').screenshot({ path: `${out}/07-refus-card.png` });

const j = await session('manager@demo.test');
await go(j, `/app/jobs/${ids.job}`); await shot(j, '02-vue-manager');
await go(j, `/app/applications/${ids.julien}`); await shot(j, '02b-candidature-manager', true);

const pub = await session(null);
await go(pub, '/careers/demo'); await shot(pub, '03-page-carriere', true);

const t = await session('interviewer@demo.test');
await go(t, `/app/interviews/${ids.nicolasItv}`); await shot(t, '08-guide-full', true);
await card(t, 'Guide d’entretien').screenshot({ path: `${out}/08-guide-card.png` });

const s = await session('admin@demo.test');
await go(s, '/app/settings/integrations'); await shot(s, '09-integrations', true);
console.log('erreurs :', errors.length ? errors : 'aucune');
await browser.close();
