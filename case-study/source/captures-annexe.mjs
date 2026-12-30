import { chromium } from 'playwright';
const [out, idsJson] = process.argv.slice(2);
const I = JSON.parse(idsJson);
const B = 'http://localhost:3000';
const browser = await chromium.launch();
const errors = [];
const sessions = {};
async function as(email) {
  if (sessions[email]) return sessions[email];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${email}: ${e.message}`));
  if (email !== 'public') {
    const r = await p.request.post(B + '/api/v1/auth/login', { headers: { 'x-requested-with': 'talentflow', origin: B, 'content-type': 'application/json' }, data: { email, password: process.env.DEMO_PW } });
    if (!r.ok()) throw new Error('login ' + email);
  }
  return (sessions[email] = p);
}
const settle = async (p) => {
  await p.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await p.waitForLoadState('networkidle');
  await p.waitForFunction(() => !document.querySelector('.animate-pulse,[aria-busy="true"]'), null, { timeout: 15000 }).catch(() => errors.push('squelette: ' + p.url()));
  await p.waitForTimeout(900);
};
const K = 'recruteur@demo.test', S = 'admin@demo.test', J = 'manager@demo.test', T = 'interviewer@demo.test', P = 'public';
const shots = [
  // [fichier, compte, url, action?]
  ['a01-connexion', P, '/login'],
  ['a01-inscription', P, '/signup'],
  ['a01-membres', S, '/app/settings/members'],
  ['a01-organisation', S, '/app/settings/organization'],
  ['a02-offres', K, '/app/jobs'],
  ['a02-nouvelle-offre', K, '/app/jobs/new'],
  ['a02-pipeline', K, `/app/jobs/${I.fs}`],
  ['a02-liste', K, `/app/jobs/${I.fs}`, ['tab', 'Liste']],
  ['a02-equipe-evaluation', K, `/app/jobs/${I.fs}`, ['tab', 'Équipe et évaluation']],
  ['a02-diffusion', K, `/app/jobs/${I.fs}`, ['tab', 'Diffusion']],
  ['a03-details', K, `/app/jobs/${I.fs}`, ['tab', 'Détails']],
  ['a03-modifier-offre', K, `/app/jobs/${I.fs}/edit`],
  ['a03-offre-suspendue', K, `/app/jobs/${I.paused}`],
  ['a03-page-carriere', P, '/careers/demo'],
  ['a03-offre-publique', P, '/careers/demo', ['link', /Full-stack/]],
  ['a04-candidats', K, '/app/candidates'],
  ['a04-recherche', K, '/app/candidates?q=lea'],
  ['a04-fiche-candidat', K, `/app/candidates/${I.julienCand}`],
  ['a04-nouveau-candidat', K, '/app/candidates/new'],
  ['a05-activite', K, `/app/applications/${I.julien}`],
  ['a05-vue-manager', J, `/app/applications/${I.julien}`],
  ['a05-evaluations', K, `/app/applications/${I.emilie}`, ['tab', /Évaluations/]],
  ['a05-evaluations-manager', J, `/app/applications/${I.julien}`, ['tab', /Évaluations/]],
  ['a06-entretiens', K, '/app/interviews'],
  ['a06-entretiens-interviewer', T, '/app/interviews'],
  ['a06-grille-interviewer', T, `/app/interviews/${I.julienItv}`],
  ['a06-entretien-recruteur', K, `/app/interviews/${I.nicolasItv}`],
  ['a07-parametres-copilot', S, '/app/settings/ai'],
  ['a07-reperes-pipeline', K, `/app/jobs/${I.fs}`, ['button', /À clarifier/]],
  ['a07-analyse', K, `/app/applications/${I.julien}`, ['tab', 'Copilot IA']],
  ['a07-refus', K, `/app/applications/${I.rayan}`, ['tab+scroll', 'Copilot IA', 'Message de refus']],
  ['a07-guide', T, `/app/interviews/${I.nicolasItv}`, ['scroll', 'Guide d’entretien']],
  ['a08-proposition', K, `/app/applications/${I.emilie}?tab=offer`],
  ['a08-validation', S, `/app/applications/${I.elodie}?tab=offer`],
  ['a08-proposition-acceptee', K, `/app/applications/${I.adam}?tab=offer`],
  ['a08-cloture', K, `/app/jobs/${I.designer}`, ['button', 'Clôturer']],
  ['a08-offre-cloturee', K, `/app/jobs/${I.closed}`],
  ['a09-vue-ensemble', K, '/app'],
  ['a09-analytics', K, '/app/analytics'],
  ['a09-notifications', K, '/app/notifications'],
  ['a09-automatisations', K, '/app/settings/automations'],
  ['a09-modeles-email', K, '/app/settings/email-templates'],
  ['a10-donnees-personnelles', S, '/app/settings/privacy'],
  ['a10-taches', S, '/app/settings/privacy?tab=tasks'],
  ['a10-demandes', S, '/app/settings/privacy?tab=requests'],
  ['a10-archive', S, '/app/settings/privacy?tab=archive'],
  ['a10-conservation', S, '/app/settings/privacy?tab=retention'],
  ['a10-journal-audit', S, '/app/settings/audit'],
  ['a11-integrations-admin', S, '/app/settings/integrations'],
  ['a11-integrations-interviewer', T, '/app/settings/integrations'],
  ['a11-integrations-recruteur', K, '/app/settings/integrations'],
  ['a11-tests', S, '/app/tests'],
  ['a11-tests-pages', S, '/app/tests', ['scroll', 'Toutes les pages']],
];
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
for (const [name, who, url, act] of shots) {
  if (only && !only.includes(name)) continue;
  try {
    const p = await as(who);
    await p.goto(B + url, { waitUntil: 'networkidle' }); await settle(p);
    if (act) {
      const [kind, label, extra] = act;
      if (kind === 'tab+scroll') { await p.getByRole('tab', { name: label }).first().click(); await settle(p); await p.getByRole('heading', { name: extra }).first().evaluate((el) => el.scrollIntoView({ block: 'start' })); }
      if (kind === 'tab') await p.getByRole('tab', { name: label }).first().click();
      if (kind === 'link') await p.getByRole('link', { name: label }).first().click();
      if (kind === 'button') await p.getByRole('button', { name: label }).first().click();
      if (kind === 'scroll') await p.getByRole('heading', { name: label }).first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await settle(p);
    }
    // Aucun mot de passe visible, même de démonstration : on le masque à l'écran avant la capture.
    await p.evaluate((pw) => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.nodeValue.includes(pw)) n.nodeValue = n.nodeValue.split(pw).join('••••••••'); }, process.env.DEMO_PW);
    if (await p.evaluate((pw) => document.body.innerText.includes(pw), process.env.DEMO_PW)) errors.push(name + ': mot de passe encore visible');
    await p.screenshot({ path: `${out}/${name}.png` });
  } catch (e) { errors.push(`${name}: ${e.message.split('\n')[0]}`); }
}
console.log('erreurs :', errors.length ? errors : 'aucune');
await browser.close();
