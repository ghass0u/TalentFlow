// PDF du guide « Tests et fonctionnalités » à partir des données de la page /app/tests.
import { chromium } from 'playwright';
const [lib, out] = process.argv.slice(2);
const { GUIDE_SECTIONS, GUIDE_PAGES } = await import(`${lib}/test-guide.ts`);
const { DEMO_ACCOUNTS, DEMO_PASSWORD } = await import(`${lib}/demo-accounts.ts`);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ACC = { admin: 'Sophie · Admin', recruiter: 'Karim · Recruteur', hiring_manager: 'Julie · Hiring Manager', interviewer: 'Thomas · Interviewer', public: 'Sans connexion' };
const total = GUIDE_SECTIONS.reduce((n, s) => n + s.features.length, 0);
const feature = (f) => `<article class="f">
  <div class="fh"><h3>${esc(f.title)}</h3><span class="acc ${f.account === 'public' ? 'pub' : ''}">${ACC[f.account]}</span></div>
  <p class="where">Où : <b>${esc(f.hrefLabel)}</b> <code>${esc(f.href)}</code></p>
  <div class="cols"><div><h4>Étapes</h4><ol>${f.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>
  <div><h4>Résultat attendu</h4><p>${esc(f.expected)}</p>${f.checks ? `<h4>À vérifier aussi</h4><ul>${f.checks.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</div></div>
</article>`;
const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>TalentFlow — Tests et fonctionnalités</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=Manrope:wght@700;800&display=block" rel="stylesheet">
<style>
@page{size:A4;margin:16mm 15mm 18mm}
body{font:10pt/1.45 Inter,sans-serif;color:#1C2430;margin:0}
h1{font:800 26pt/1.1 Manrope;margin:0 0 4mm}h2{font:800 15pt/1.2 Manrope;margin:0;color:#1C2430}
h3{font:700 11pt/1.3 Inter;margin:0}h4{font:700 7.5pt Inter;letter-spacing:.08em;text-transform:uppercase;color:#747D8C;margin:0 0 1mm}
.kicker{font:700 8pt Inter;letter-spacing:.15em;color:#5279DB;text-transform:uppercase;margin-bottom:3mm}
.lead{color:#747D8C;font-size:11pt;margin:0 0 6mm}
.box{border:1px solid #E4E6EA;border-radius:6px;padding:4mm 5mm;margin-bottom:5mm;background:#fff}
table{border-collapse:collapse;width:100%;font-size:9pt}th,td{text-align:left;padding:1.6mm 2mm;border-bottom:1px solid #E4E6EA;vertical-align:top}th{font-size:7.5pt;text-transform:uppercase;letter-spacing:.06em;color:#747D8C}
code{font:8pt ui-monospace,Menlo,monospace;color:#747D8C}
.sec{margin-top:7mm}.sech{display:flex;align-items:center;gap:3mm;margin-bottom:1mm;break-after:avoid}.lot{background:#E6ECFA;color:#243B64;font:700 8pt Inter;border-radius:10px;padding:.6mm 2.5mm}
.secd{color:#747D8C;margin:0 0 3mm}
.f{border:1px solid #E4E6EA;border-radius:6px;padding:3.5mm 4.5mm;margin-bottom:3mm;break-inside:avoid;background:#fff}
.fh{display:flex;justify-content:space-between;gap:4mm;align-items:baseline}.acc{background:#E6ECFA;color:#243B64;font:600 8pt Inter;border-radius:10px;padding:.5mm 2.5mm;white-space:nowrap}.acc.pub{background:#EEF0F3;color:#1C2430}
.where{margin:1mm 0 2.5mm;color:#1C2430}.cols{display:grid;grid-template-columns:1fr 1fr;gap:5mm}ol,ul{margin:0;padding-left:4.5mm}li{margin-bottom:.8mm}p{margin:0 0 2mm}
.toc li{margin:0}.pb{break-before:page}
</style></head><body>
<div class="kicker">TalentFlow · guide de test de l’espace de démonstration</div>
<h1>Tests et fonctionnalités</h1>
<p class="lead">Les ${total} fonctionnalités de TalentFlow, avec le compte à utiliser, les étapes et le résultat attendu. Contenu identique à la page /app/tests (réservée à l’Admin).</p>
<div class="box"><h4>Avant de commencer</h4>
<ul><li>Application : <b>http://localhost:3000</b> · emails envoyés : <b>Mailpit, http://localhost:8025</b>.</li>
<li><code>pnpm db:fresh</code> remet l’espace de démo « Lumen Studio » dans son état initial.</li>
<li>Les fournisseurs (agendas, Slack, IA) sont simulés : aucun compte réel n’est utilisé.</li></ul></div>
<div class="box"><h4>Comptes de démo</h4><p>Mot de passe commun : <code style="font-size:9.5pt;color:#1C2430">${esc(DEMO_PASSWORD)}</code></p>
<table><tr><th>Personne</th><th>Rôle</th><th>Email</th></tr>${DEMO_ACCOUNTS.map((a) => `<tr><td>${esc(a.name)}</td><td>${esc(a.label)}</td><td>${esc(a.email)}</td></tr>`).join('')}</table></div>
<div class="box toc"><h4>Sommaire</h4><ol>${GUIDE_SECTIONS.map((s) => `<li>${esc(s.title)} <span style="color:#747D8C">(${s.lot} · ${s.features.length})</span></li>`).join('')}<li>Toutes les pages</li></ol></div>
${GUIDE_SECTIONS.map((s, i) => `<section class="sec ${i === 0 ? 'pb' : ''}"><div style="break-inside:avoid"><div class="sech"><h2>${esc(s.title)}</h2><span class="lot">${esc(s.lot)}</span></div><p class="secd">${esc(s.description)}</p>${feature(s.features[0])}</div>${s.features.slice(1).map(feature).join('')}</section>`).join('')}
<section class="sec pb"><div class="sech"><h2>Toutes les pages</h2></div>
<table><tr><th>Page</th><th>Accès</th><th>Contenu</th></tr>${GUIDE_PAGES.map((p) => `<tr><td><b>${esc(p.title)}</b><br><code>${esc(p.path)}</code></td><td>${esc(p.who)}</td><td>${esc(p.description)}</td></tr>`).join('')}</table></section>
</body></html>`;
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.pdf({ path: out, format: 'A4', printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>',
  footerTemplate: '<div style="font:8px Helvetica,Arial,sans-serif;color:#747D8C;width:100%;padding:0 15mm;display:flex;justify-content:space-between"><span>TalentFlow · Tests et fonctionnalités</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
  margin: { top: '16mm', bottom: '18mm', left: '15mm', right: '15mm' } });
if (process.env.PREVIEW_PAGES) for (const r of process.env.PREVIEW_PAGES.split(',')) await page.pdf({ path: out.replace('.pdf', `-p${r}.pdf`), format: 'A4', printBackground: true, pageRanges: r, margin: { top: '16mm', bottom: '18mm', left: '15mm', right: '15mm' } });
await browser.close();
console.log('ok', out);
