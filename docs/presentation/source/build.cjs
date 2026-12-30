// Présentation commerciale TalentFlow : génère le .pptx éditable, un aperçu HTML identique
// (contrôle visuel et export PDF) et la version texte avec les notes.
// Usage : node build.cjs <dossier de sortie>
const fs = require('fs');
const path = require('path');
const pptxgen = require('pptxgenjs');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const sharp = require('sharp');
const lu = require('react-icons/lu');
const { applyTheme } = require(process.env.APPLY_THEME);

const OUT = path.resolve(process.argv[2] || 'out');
fs.mkdirSync(path.join(OUT, 'visuels'), { recursive: true });

// ——— Constantes de marque ———
const NAME = 'TalentFlow'; // [NOM DU SaaS] : modifier ici pour renommer partout
const C = {
  primary: '243B64', accent: '5279DB', bg: 'F7F6F2', surface: 'FFFFFF', text: '1C2430',
  muted: '747D8C', success: '25866C', warning: 'D69A55', border: 'E4E6EA',
  accentTint: 'E6ECFA', primaryTint: 'DDE3EE', bezel: '1C2430', base: 'C9CED6', baseDark: 'A9B0BB',
};
const F = { H: 'Manrope', B: 'Inter' };
const W = 13.333, H = 7.5, M = 0.6; // pouces (16:9, 1920 × 1080 à 144 dpi)
const THEME = {
  name: NAME,
  colors: { dk1: C.text, lt1: C.surface, dk2: C.primary, lt2: C.bg, accent1: C.accent, accent2: C.primary, accent3: C.success, accent4: C.warning, accent5: C.muted, accent6: C.border, hlink: C.accent, folHlink: C.primary },
};
const ASSETS = path.join(__dirname, 'assets');

// ——— Icônes (une seule famille : Lucide) ———
const iconCache = new Map();
async function iconPng(name, color) {
  const key = `${name}-${color}`;
  if (iconCache.has(key)) return iconCache.get(key);
  const Icon = lu[name];
  if (!Icon) throw new Error(`Icône inconnue : ${name}`);
  const svg = renderToStaticMarkup(React.createElement(Icon, { size: 256, color: `#${color}`, strokeWidth: 1.75 }));
  const file = path.join(OUT, 'visuels', `icone-${name}-${color}.png`);
  await sharp(Buffer.from(svg)).resize(256, 256).png().toFile(file);
  iconCache.set(key, file);
  return file;
}

// ——— Éléments ———
const text = (x, y, w, h, paras, o = {}) => ({ t: 'text', x, y, w, h, paras: Array.isArray(paras) ? paras : [paras], ...o });
const rect = (x, y, w, h, o = {}) => ({ t: 'rect', x, y, w, h, ...o });
const oval = (x, y, w, h, o = {}) => ({ t: 'oval', x, y, w, h, ...o });
const line = (x, y, w, h, o = {}) => ({ t: 'line', x, y, w, h, ...o });
const img = (x, y, w, h, src, o = {}) => ({ t: 'img', x, y, w, h, src, ...o });
const icon = (name, x, y, s, color) => ({ t: 'icon', name, x, y, w: s, h: s, color });
const table = (x, y, colW, rowH, rows, o = {}) => ({ t: 'table', x, y, colW, rowH, rows, ...o });

// Kicker + titre de contenu, à la même position sur toutes les slides de contenu.
const header = (kicker, title, { size = 34, h = 1.05 } = {}) => [
  text(M, 0.5, 8, 0.3, kicker, { font: 'B', size: 11, b: true, color: C.accent, cs: 2 }),
  text(M, 0.82, W - 2 * M, h, title, { font: 'H', size, b: true, color: C.text, ls: 0.95 }),
];
// Cadre de capture : carte blanche, bordure fine, ombre douce.
const shot = (x, y, w, h, src, o = {}) => [
  rect(x - 0.06, y - 0.06, w + 0.12, h + 0.12, { fill: C.surface, line: C.border, r: 0.1, shadow: true, name: o.name ? `${o.name} (cadre)` : undefined }),
  img(x, y, w, h, src, { alt: o.alt }),
];
// Ordinateur portable en formes natives, écran 16:10.
const laptop = (x, y, sw, src, { dark = false, alt } = {}) => {
  const sh = sw / 1.6, b = 0.16;
  return [
    rect(x - b, y - b, sw + 2 * b, sh + 2 * b, { fill: C.bezel, r: 0.16, shadow: !dark, line: dark ? '3A4D75' : undefined, name: 'Ordinateur (écran)' }),
    oval(x + sw / 2 - 0.025, y - b / 2 - 0.025, 0.05, 0.05, { fill: '3A4458' }),
    img(x, y, sw, sh, src, { alt }),
    rect(x - b - 0.3, y + sh + b, sw + 2 * b + 0.6, 0.16, { fill: dark ? '8E97A6' : C.base, r: 0.06, name: 'Ordinateur (base)' }),
    rect(x + sw / 2 - 0.6, y + sh + b, 1.2, 0.06, { fill: dark ? '6F7888' : C.baseDark, r: 0.03 }),
  ];
};
const pill = (x, y, w, label, o = {}) => [
  rect(x, y, w, 0.34, { fill: o.fill ?? C.surface, line: o.line ?? C.border, r: 0.17 }),
  text(x, y, w, 0.34, label, { font: 'B', size: o.size ?? 10.5, b: true, color: o.color ?? C.text, align: 'center', valign: 'middle', cs: o.cs }),
];
const footerNote = (s) => text(M, 6.62, W - 2 * M, 0.3, s, { font: 'B', size: 10, color: C.muted, i: true });

// ——— Slides ———
const slides = [];
const add = (s) => slides.push(s);

// 01 — Couverture
add({
  section: 'Introduction', layout: 'LIGHT', footer: false,
  title: 'Le recrutement mérite mieux qu’un assemblage d’outils.',
  els: [
    img(M, 0.62, 2.13, 0.4, 'talentflow-logo-horizontal.png', { alt: `Logo ${NAME}` }),
    text(M, 1.78, 5.8, 0.3, 'TALENT ACQUISITION MANAGEMENT PLATFORM', { font: 'B', size: 11, b: true, color: C.accent, cs: 2 }),
    text(M, 2.12, 5.85, 2.5, 'Le recrutement mérite mieux qu’un assemblage d’outils.', { font: 'H', size: 40, b: true, color: C.text, ls: 0.92 }),
    text(M, 4.68, 5.4, 0.85, `${NAME} : la plateforme qui simplifie et accélère chaque étape de vos recrutements.`, { font: 'B', size: 16, color: C.muted, ls: 1.05 }),
    text(M, 5.72, 5.6, 0.35, 'Centralisez. Collaborez. Recrutez mieux.', { font: 'H', size: 16, b: true, color: C.primary }),
    text(M, 6.78, 6, 0.3, 'Prototype fonctionnel · captures réelles de l’espace de démonstration, données fictives', { font: 'B', size: 10, color: C.muted }),
    ...laptop(6.95, 1.55, 5.6, 'laptop-pipeline.png', { alt: 'Pipeline Kanban de TalentFlow avec la barre Copilot IA' }),
    rect(6.35, 4.62, 3.75, 0.9, { fill: C.surface, line: C.border, r: 0.12, shadow: true, name: 'Notification Copilot' }),
    oval(6.52, 4.8, 0.54, 0.54, { fill: C.accentTint }),
    icon('LuSparkles', 6.64, 4.92, 0.3, C.accent),
    text(7.2, 4.76, 2.8, 0.3, 'Copilot IA', { font: 'B', size: 11, b: true, color: C.text }),
    text(7.2, 5.04, 2.8, 0.32, '4 revues à faire · 6 dossiers analysés', { font: 'B', size: 10, color: C.muted }),
  ],
  notes: `Intention : poser l’ambition en une phrase et montrer d’emblée un produit réel. L’écran est une capture du prototype (vue pipeline d’une offre, avec la barre Copilot IA qui signale les dossiers à revoir).
Précaution : préciser qu’il s’agit d’un prototype fonctionnel avec des données fictives.
Transition : « Avant de parler du produit, regardons comment se passe un recrutement aujourd’hui. »`,
});

// 02 — Problème
const problems = [
  ['LuInbox', 'Les candidatures sont dispersées entre plusieurs canaux.'],
  ['LuEyeOff', 'Le suivi des candidats manque de visibilité.'],
  ['LuMessageSquare', 'Les échanges entre recruteurs et managers sont fragmentés.'],
  ['LuHourglass', 'Présélection et relances prennent un temps considérable.'],
  ['LuUserX', 'L’expérience candidat se dégrade quand tout s’allonge.'],
];
const windowCard = (x, y, w, h, ic, label, bars) => [
  rect(x, y, w, h, { fill: C.surface, line: C.border, r: 0.1, shadow: true, name: `Fenêtre ${label}` }),
  rect(x, y, w, 0.36, { fill: 'EEF0F3', r: 0.1 }),
  rect(x, y + 0.2, w, 0.16, { fill: 'EEF0F3' }),
  oval(x + 0.14, y + 0.13, 0.1, 0.1, { fill: 'C7CCD4' }),
  oval(x + 0.3, y + 0.13, 0.1, 0.1, { fill: 'C7CCD4' }),
  oval(x + 0.46, y + 0.13, 0.1, 0.1, { fill: 'C7CCD4' }),
  icon(ic, x + 0.2, y + 0.55, 0.32, C.primary),
  text(x + 0.62, y + 0.52, w - 0.8, 0.38, label, { font: 'B', size: 12, b: true, color: C.text, valign: 'middle' }),
  ...bars.map((bw, i) => rect(x + 0.2, y + 1.08 + i * 0.22, (w - 0.4) * bw, 0.09, { fill: i === 0 ? C.primaryTint : 'EDEFF2', r: 0.045 })),
];
add({
  section: 'Le constat', layout: 'LIGHT',
  title: 'Le recrutement est devenu un parcours fragmenté.',
  els: [
    ...header('01 — LE CONSTAT', 'Le recrutement est devenu\nun parcours fragmenté.', { h: 1.2 }),
    ...problems.flatMap(([ic, s], i) => [
      oval(M, 2.3 + i * 0.64, 0.42, 0.42, { fill: C.primaryTint }),
      icon(ic, M + 0.09, 2.39 + i * 0.64, 0.24, C.primary),
      text(M + 0.6, 2.28 + i * 0.64, 6.0, 0.46, s, { font: 'B', size: 14, color: C.text, valign: 'middle' }),
    ]),
    rect(M, 5.6, 6.2, 0.95, { fill: C.surface, line: C.border, r: 0.1 }),
    text(M + 0.25, 5.6, 5.75, 0.95, [{ runs: [{ text: 'Le problème n’est pas le manque de candidats. ', b: true, color: C.text }, { text: 'C’est la complexité du processus qui rend leur suivi et leur évaluation difficiles.', color: C.muted }] }], { font: 'B', size: 13.5, valign: 'middle', ls: 1.05 }),
    ...windowCard(7.35, 2.0, 2.9, 1.75, 'LuMail', 'Boîte mail', [0.85, 0.65, 0.75]),
    ...windowCard(9.75, 2.35, 2.95, 1.75, 'LuSheet', 'Tableur de suivi', [0.9, 0.7, 0.8]),
    ...windowCard(7.75, 3.95, 2.75, 1.75, 'LuFileText', 'CV_final_v3.pdf', [0.7, 0.9, 0.6]),
    ...windowCard(10.05, 4.45, 2.65, 1.7, 'LuCalendarDays', 'Agenda', [0.6, 0.8, 0.5]),
    ...windowCard(8.6, 5.35, 2.6, 1.15, 'LuMessageCircle', 'Messagerie', [0.75]),
  ],
  notes: `Intention : faire reconnaître la situation à l’audience. Chaque ligne décrit un irritant que les équipes de recrutement vivent au quotidien.
Le visuel est schématique : aucun outil réel n’est cité.
Transition : « Ces frictions ne sont pas qu’un inconfort : elles ont un coût. »`,
});

// 03 — Enjeux
const stakes = [
  ['LuInbox', 'Candidatures dispersées', 'Perte de visibilité'],
  ['LuClock', 'Tri manuel', 'Temps opérationnel élevé'],
  ['LuTimer', 'Feedback tardif', 'Processus ralenti'],
  ['LuBellOff', 'Absence de suivi', 'Expérience candidat dégradée'],
  ['LuDatabase', 'Données non centralisées', 'Pilotage difficile'],
];
const timeBar = (y, label, adminW) => [
  text(8.35, y, 4, 0.3, label, { font: 'B', size: 11, b: true, color: C.text }),
  rect(8.35, y + 0.36, 4.0 * adminW - 0.03, 0.42, { fill: C.primary, r: 0.06 }),
  rect(8.35 + 4.0 * adminW + 0.03, y + 0.36, 4.0 * (1 - adminW) - 0.03, 0.42, { fill: C.accent, r: 0.06 }),
];
add({
  section: 'Le constat', layout: 'LIGHT',
  title: 'Chaque friction a un coût.',
  els: [
    ...header('02 — LES ENJEUX', 'Chaque friction a un coût.'),
    text(M + 0.62, 1.95, 3, 0.3, 'FRICTION', { font: 'B', size: 10, b: true, color: C.muted, cs: 1.5 }),
    text(4.55, 1.95, 3, 0.3, 'CONSÉQUENCE', { font: 'B', size: 10, b: true, color: C.muted, cs: 1.5 }),
    ...stakes.flatMap(([ic, p, c], i) => {
      const y = 2.3 + i * 0.72;
      return [
        rect(M, y, 6.95, 0.6, { fill: C.surface, line: C.border, r: 0.08 }),
        icon(ic, M + 0.18, y + 0.16, 0.28, C.primary),
        text(M + 0.62, y, 3.1, 0.6, p, { font: 'B', size: 14, b: true, color: C.text, valign: 'middle' }),
        icon('LuArrowRight', 4.05, y + 0.19, 0.22, C.muted),
        text(4.55, y, 2.9, 0.6, c, { font: 'B', size: 14, color: C.muted, valign: 'middle' }),
      ];
    }),
    rect(8.05, 1.95, 4.68, 4.2, { fill: C.surface, line: C.border, r: 0.12 }),
    text(8.35, 2.18, 4.1, 0.35, 'Où passe le temps des recruteurs', { font: 'H', size: 15, b: true, color: C.text }),
    ...timeBar(2.8, 'Aujourd’hui', 0.7),
    ...timeBar(3.85, 'Avec un processus outillé', 0.38),
    rect(8.35, 5.0, 0.18, 0.18, { fill: C.primary, r: 0.04 }),
    text(8.62, 4.94, 1.9, 0.3, 'Tâches administratives', { font: 'B', size: 10.5, color: C.text }),
    rect(10.5, 5.0, 0.18, 0.18, { fill: C.accent, r: 0.04 }),
    text(10.77, 4.94, 1.8, 0.3, 'Évaluation humaine', { font: 'B', size: 10.5, color: C.text }),
    text(8.35, 5.42, 4.1, 0.5, 'Schéma illustratif, sans valeur mesurée.', { font: 'B', size: 10, i: true, color: C.muted }),
    text(M, 6.32, W - 2 * M, 0.4, 'Un processus efficace consacre moins de temps à l’administration et davantage à l’évaluation humaine.', { font: 'H', size: 15, b: true, color: C.primary }),
  ],
  notes: `Intention : relier chaque irritant à une conséquence opérationnelle.
Précaution : le schéma de droite est illustratif, il ne représente aucune mesure. Ne pas citer de pourcentage.
Transition : « Notre réponse : un seul espace de travail pour tout le recrutement. »`,
});

// 04 — Solution
const verbs = [
  ['Centraliser', 'toutes les candidatures et opportunités.'],
  ['Organiser', 'les recrutements avec un pipeline visuel.'],
  ['Collaborer', 'avec les Hiring Managers et Interviewers.'],
  ['Automatiser', 'les tâches répétitives.'],
  ['Augmenter', 'les capacités des recruteurs grâce à l’IA.'],
];
const SW = 6.9, SH = SW / 1.6, SX = W - M - SW, SY = 2.12; // capture 1440 × 900
const marker = (n, px, py) => [
  oval(px - 0.19, py - 0.19, 0.38, 0.38, { fill: C.accent, line: C.surface, lw: 2.5, shadow: true }),
  text(px - 0.19, py - 0.19, 0.38, 0.38, String(n), { font: 'B', size: 12, b: true, color: C.surface, align: 'center', valign: 'middle' }),
];
const legendItem = (n, label, x, w) => [
  oval(x, 6.6, 0.3, 0.3, { fill: C.accent }),
  text(x, 6.6, 0.3, 0.3, String(n), { font: 'B', size: 10, b: true, color: C.surface, align: 'center', valign: 'middle' }),
  text(x + 0.4, 6.58, w, 0.34, label, { font: 'B', size: 11, b: true, color: C.text, valign: 'middle' }),
];
add({
  section: 'La solution', layout: 'LIGHT',
  title: 'Un seul espace pour piloter tout votre recrutement.',
  els: [
    ...header('03 — LA SOLUTION', 'Un seul espace pour piloter\ntout votre recrutement.', { h: 1.2 }),
    ...verbs.flatMap(([v, s], i) => [
      text(M, 2.35 + i * 0.66, 4.2, 0.6, [{ runs: [{ text: `${v} `, b: true, color: C.primary }, { text: s, color: C.text }] }], { font: 'B', size: 14.5, valign: 'middle', ls: 1.0 }),
    ]),
    text(M, 5.85, 4.2, 0.6, 'One platform. Every candidate.\nBetter hiring decisions.', { font: 'H', size: 13.5, b: true, i: true, color: C.accent, ls: 1.0 }),
    ...shot(SX, SY, SW, SH, 'solution.png', { alt: 'Offre Développeur·se Full-stack : pipeline, barre Copilot IA et onglets', name: 'Capture solution' }),
    ...marker(1, SX + SW * 0.535, SY + SH * 0.8),
    ...marker(2, SX + SW * 0.43, SY + SH * 0.183),
    ...marker(3, SX + SW * 0.172, SY + SH * 0.305),
    ...legendItem(1, 'ATS · pipeline', SX, 1.6),
    ...legendItem(2, 'Collaboration · équipe', SX + 2.3, 1.9),
    ...legendItem(3, 'AI Copilot · repères', SX + 4.9, 1.9),
  ],
  notes: `Intention : présenter la promesse en cinq verbes et ancrer chacun dans l’écran réel : le pipeline (ATS), l’onglet « Équipe et évaluation » (collaboration) et la barre Copilot IA.
Transition : « Voyons comment se déroule un recrutement de bout en bout. »`,
});

// 05 — Fonctionnement
const steps = [
  ['LuMegaphone', 'CREATE', 'Créez et diffusez vos offres.', 'Page carrière, liens de diffusion par canal.', 'step-create.png'],
  ['LuInbox', 'COLLECT', 'Centralisez les candidatures.', 'Candidatures, ajouts manuels, doublons fusionnés.', 'step-collect.png'],
  ['LuSearchCheck', 'EVALUATE', 'Analysez et préparez les entretiens.', 'Lecture assistée, guides, grilles.', 'step-evaluate.png'],
  ['LuUsers', 'COLLABORATE', 'Partagez les évaluations.', 'Scorecards, commentaires, rappels.', 'step-collaborate.png'],
  ['LuFileCheck', 'HIRE', 'Décidez et gérez l’offre.', 'Proposition validée, versionnée, suivie.', 'step-hire.png'],
];
const stepW = 2.25, stepGap = (W - 2 * M - 5 * stepW) / 4;
add({
  section: 'La solution', layout: 'LIGHT',
  title: 'Du premier contact à l’offre. Un processus maîtrisé de bout en bout.',
  els: [
    ...header('04 — COMMENT ÇA MARCHE', 'Du premier contact à l’offre.\nUn processus maîtrisé de bout en bout.', { size: 32, h: 1.2 }),
    line(M + stepW / 2, 2.62, W - 2 * M - stepW, 0, { color: C.border, lw: 2 }),
    ...steps.flatMap(([ic, k, t, d, src], i) => {
      const x = M + i * (stepW + stepGap);
      return [
        oval(x + stepW / 2 - 0.36, 2.26, 0.72, 0.72, { fill: i === 2 ? C.accent : C.primary, line: C.bg, lw: 4 }),
        icon(ic, x + stepW / 2 - 0.18, 2.44, 0.36, C.surface),
        text(x, 3.12, stepW, 0.28, `${i + 1} · ${k}`, { font: 'B', size: 10.5, b: true, color: C.accent, align: 'center', cs: 1.5 }),
        text(x, 3.42, stepW, 0.62, t, { font: 'H', size: 14, b: true, color: C.text, align: 'center', ls: 0.95 }),
        text(x, 4.05, stepW, 0.5, d, { font: 'B', size: 10.5, color: C.muted, align: 'center', ls: 1.0 }),
        ...shot(x + 0.06, 4.72, stepW - 0.12, (stepW - 0.12) / 1.6, src, { alt: `Écran de l’étape ${k}` }),
      ];
    }),
    footerNote('Vignettes : écrans réels du prototype (page carrière, candidats, Copilot IA, évaluations, proposition d’embauche).'),
  ],
  notes: `Intention : raconter le parcours complet en cinq étapes, de gauche à droite. Chaque vignette est l’écran réel correspondant.
Transition : « Zoom sur le cœur du quotidien : le pipeline. »`,
});

// 06 — Démo pipeline
const KW = W - 2 * M, KH = KW * 780 / 2260;
const pipePoints = ['Suivez chaque étape', 'Déplacez les profils', 'Repérez les actions à faire', 'L’essentiel en un coup d’œil', 'Historique de chaque échange'];
add({
  section: 'Le produit', layout: 'LIGHT',
  title: 'Toutes vos candidatures. Une seule vue.',
  els: [
    ...header('05 — DÉMO PRODUIT · PIPELINE', 'Toutes vos candidatures. Une seule vue.'),
    ...shot(M, 1.8, KW, KH, 'kanban.png', { alt: 'Pipeline Kanban : Nouvelles candidatures, Présélection, Entretien RH, Entretien manager, Offre', name: 'Capture pipeline' }),
    ...pipePoints.flatMap((s, i) => {
      const w = KW / 5, x = M + i * w;
      return [
        oval(x, 6.3, 0.3, 0.3, { fill: C.accentTint }),
        icon('LuCheck', x + 0.06, 6.36, 0.18, C.accent),
        text(x + 0.4, 6.22, w - 0.45, 0.46, s, { font: 'B', size: 11.5, b: true, color: C.text, valign: 'middle', ls: 0.95 }),
      ];
    }),
  ],
  notes: `Intention : montrer le pipeline réel d’une offre. Glisser-déposer ou menu « Déplacer vers… » (alternative clavier), étiquettes, source, ancienneté et repères Copilot sur chaque carte.
Précaution : les noms sont fictifs (espace de démonstration).
Transition : « Sur ces cartes, vous avez vu des repères “À clarifier” : c’est le Copilot IA. »`,
});

// 07 — Copilot IA
const ai = [
  ['SMART SCREENING', ['Analyse structurée au regard des critères', 'Compétences documentées, avec la source', 'Informations manquantes signalées'], 'ai-screening.png', 'Lecture assistée : critère, citation du CV et statut'],
  ['INTERVIEW ASSISTANT', ['Questions liées aux critères du poste', 'Guides d’entretien partagés', 'Indicateurs observables pour l’évaluation'], 'ai-guide.png', 'Guide d’entretien : question, type, durée et indicateurs'],
  ['REJECTION ASSISTANT', ['Brouillon à partir d’un motif confirmé', 'Motif factuel choisi par le recruteur', 'Relecture et approbation avant envoi'], 'ai-rejection.png', 'Message de refus : brouillon, motif confirmé, validation'],
];
const AW = 3.87, AG = (W - 2 * M - 3 * AW) / 2;
add({
  section: 'Le produit', layout: 'LIGHT',
  title: 'L’IA prend en charge les tâches répétitives. Le recruteur garde la décision.',
  els: [
    ...header('06 — AI RECRUITING COPILOT', 'L’IA prend en charge les tâches répétitives.\nLe recruteur garde la décision.', { size: 30, h: 1.1 }),
    ...pill(W - M - 2.6, 0.45, 2.6, 'AI-generated · Human reviewed', { fill: C.accentTint, line: C.accentTint, color: C.primary }),
    ...ai.flatMap(([k, pts, src, alt], i) => {
      const x = M + i * (AW + AG);
      return [
        text(x, 2.08, AW, 0.3, k, { font: 'B', size: 11, b: true, color: C.accent, cs: 1.5 }),
        ...pts.flatMap((p, j) => [
          oval(x, 2.5 + j * 0.3 + 0.07, 0.08, 0.08, { fill: C.primary }),
          text(x + 0.18, 2.44 + j * 0.3, AW - 0.18, 0.3, p, { font: 'B', size: 11.5, color: C.text, valign: 'middle' }),
        ]),
        ...shot(x, 3.5, AW, AW * 700 / 1032, src, { alt }),
      ];
    }),
    text(M, 6.4, W - 2 * M, 0.38, 'L’IA accompagne la décision. Elle ne remplace pas le jugement humain : aucun score, aucun rejet automatique.', { font: 'H', size: 14, b: true, color: C.primary }),
  ],
  notes: `Intention : présenter les trois capacités du Copilot avec les écrans réels.
- Smart Screening : chaque élément cite le passage du CV ; « non trouvé » ne veut pas dire « absent » ; pas de note ni de classement.
- Interview Assistant : questions ouvertes liées aux critères, relues puis partagées avec le panel.
- Rejection Assistant : le brouillon n’existe qu’après un refus décidé par une personne, avec un motif confirmé ; approbation puis envoi, en deux actions.
Précaution : dans le prototype, le fournisseur d’IA est simulé.
Transition : « Une décision de recrutement est collective. »`,
});

// 08 — Collaboration
const collab = [
  ['LuClipboardList', 'Feedback centralisé'],
  ['LuMessageSquare', 'Notes et commentaires contextualisés'],
  ['LuListChecks', 'Scorecards structurées'],
  ['LuHistory', 'Historique des décisions'],
  ['LuBell', 'Notifications et rappels'],
];
const CW = 7.55, CH = CW / 1.6;
add({
  section: 'Le produit', layout: 'LIGHT',
  title: 'Le recrutement est une décision collective. Donnez à chacun la bonne visibilité.',
  els: [
    ...header('07 — COLLABORATION', 'Le recrutement est une décision collective.\nDonnez à chacun la bonne visibilité.', { size: 30, h: 1.1 }),
    ...shot(M, 2.1, CW, CH, 'collaboration.png', { alt: 'Candidature d’Émilie Chevalier : évaluations de Julie Moreau et Thomas Petit, entretiens', name: 'Capture collaboration' }),
    ...collab.flatMap(([ic, s], i) => [
      oval(8.75, 2.18 + i * 0.6, 0.42, 0.42, { fill: C.primaryTint }),
      icon(ic, 8.84, 2.27 + i * 0.6, 0.24, C.primary),
      text(9.35, 2.16 + i * 0.6, 3.4, 0.46, s, { font: 'B', size: 14, color: C.text, valign: 'middle' }),
    ]),
    rect(8.75, 5.35, 3.98, 1.0, { fill: C.accentTint, r: 0.1 }),
    text(8.98, 5.35, 3.6, 1.0, 'Moins d’échanges dispersés.\nPlus de transparence et d’alignement.', { font: 'H', size: 13.5, b: true, color: C.primary, valign: 'middle', ls: 1.0 }),
  ],
  notes: `Intention : montrer que chacun voit ce dont il a besoin. Sur la capture : deux évaluations structurées par critère (Hiring Manager et Interviewer), l’entretien et son statut.
À souligner : les évaluations des autres restent masquées tant qu’on n’a pas soumis la sienne, pour éviter les biais d’ancrage ; le Hiring Manager ne voit pas les coordonnées des candidats.
Transition : « Qu’est-ce que cela change pour votre organisation ? »`,
});

// 09 — Impact & ROI
const benefits = [
  ['LuZap', 'PRODUCTIVITÉ', 'Moins de tâches administratives répétitives.'],
  ['LuUsers', 'COLLABORATION', 'Des équipes mieux alignées.'],
  ['LuGauge', 'PILOTAGE', 'Des processus plus visibles et mesurables.'],
];
const indicators = ['Temps économisé par candidature', 'Volume mensuel de candidatures', 'Coût horaire chargé des équipes', 'Temps de relance et de coordination'];
add({
  section: 'La valeur', layout: 'LIGHT',
  title: 'Libérez du temps pour ce qui compte vraiment.',
  els: [
    ...header('08 — IMPACT ATTENDU', 'Libérez du temps pour ce qui compte vraiment.'),
    ...benefits.flatMap(([ic, k, s], i) => {
      const x = M + i * (AW + AG);
      return [
        rect(x, 1.95, AW, 1.2, { fill: C.surface, line: C.border, r: 0.1 }),
        oval(x + 0.25, 2.2, 0.56, 0.56, { fill: C.primary }),
        icon(ic, x + 0.39, 2.34, 0.28, C.surface),
        text(x + 1.0, 2.12, AW - 1.15, 0.3, k, { font: 'B', size: 10.5, b: true, color: C.accent, cs: 1.5 }),
        text(x + 1.0, 2.42, AW - 1.15, 0.6, s, { font: 'B', size: 13, b: true, color: C.text, ls: 1.0 }),
      ];
    }),
    text(M, 3.45, 6.4, 0.35, 'Mesurer le ROI avec un client pilote', { font: 'H', size: 16, b: true, color: C.text }),
    ...indicators.flatMap((s, i) => {
      const x = M + (i % 2) * 3.25, y = 3.95 + Math.floor(i / 2) * 0.72;
      return [
        rect(x, y, 3.1, 0.6, { fill: C.surface, line: C.border, r: 0.08 }),
        text(x + 0.15, y, 0.4, 0.6, String(i + 1), { font: 'H', size: 16, b: true, color: C.accent, valign: 'middle' }),
        text(x + 0.5, y, 2.5, 0.6, s, { font: 'B', size: 11.5, color: C.text, valign: 'middle', ls: 1.0 }),
      ];
    }),
    rect(M, 5.5, 6.35, 0.72, { fill: C.primary, r: 0.1 }),
    text(M + 0.25, 5.5, 6.0, 0.72, 'ROI = (Gains annuels − Coût annuel) / Coût annuel × 100', { font: 'H', size: 15, b: true, color: C.surface, valign: 'middle' }),
    ...shot(W - M - 4.9, 3.5, 4.9, 4.9 * 700 / 1250, 'analytics-detail.png', { alt: 'Analytics : offres ouvertes, nouvelles candidatures, entonnoir de recrutement' }),
    text(W - M - 4.9, 6.33, 4.9, 0.3, 'Suivi dans l’écran Analytics (données de démonstration).', { font: 'B', size: 10, i: true, color: C.muted, align: 'right' }),
    text(M, 6.33, 6.4, 0.3, 'Aucun gain n’est chiffré : les valeurs viendront des mesures du pilote.', { font: 'B', size: 10, i: true, color: C.muted }),
  ],
  notes: `Intention : parler de bénéfices attendus et proposer une méthode de mesure, pas un chiffre.
Précaution : ne citer aucun pourcentage de gain ni ROI tant qu’un pilote ne l’a pas mesuré. La capture Analytics montre des données de démonstration.
Transition : « Comment nous situons-nous par rapport à ce que vous utilisez déjà ? »`,
});

// 10 — Différenciation
const cmp = [
  ['Centralisation', 'Non', 'Oui', 'Oui'],
  ['Pipeline visuel', 'Partiel', 'Oui', 'Oui'],
  ['Collaboration', 'Fragmentée', 'Variable', 'Intégrée'],
  ['Assistance IA', 'Variable', 'Variable', 'Intégrée'],
  ['Préparation d’entretiens', 'Manuelle', 'Variable', 'Assistée par IA'],
  ['Pilotage', 'Fragmenté', 'Oui', 'Oui'],
];
const head = (s, hl) => ({ text: s, fill: hl ? C.accent : C.primary, color: C.surface, b: true, size: 12.5, align: hl ? 'center' : s ? 'center' : 'left' });
add({
  section: 'La valeur', layout: 'LIGHT',
  title: 'Plus qu’un ATS. Un véritable espace de travail pour les recruteurs.',
  els: [
    ...header('09 — DIFFÉRENCIATION', 'Plus qu’un ATS. Un véritable espace\nde travail pour les recruteurs.', { size: 32, h: 1.2 }),
    table(M, 2.2, [3.53, 2.8, 2.8, 3.0], 0.5, [
      [{ ...head('Critère'), align: 'left' }, head('Outils dispersés'), head('ATS traditionnel'), head(NAME, true)],
      ...cmp.map(([k, a, b, c], i) => [
        { text: k, b: true, color: C.text, fill: i % 2 ? 'FBFBF9' : C.surface, align: 'left' },
        { text: a, color: C.muted, fill: i % 2 ? 'FBFBF9' : C.surface, align: 'center' },
        { text: b, color: C.muted, fill: i % 2 ? 'FBFBF9' : C.surface, align: 'center' },
        { text: c, color: C.primary, b: true, fill: C.accentTint, align: 'center' },
      ]),
    ]),
    text(M, 5.85, W - 2 * M, 0.4, 'Une expérience unifiée, pensée autour du travail quotidien du recruteur.', { font: 'H', size: 16, b: true, color: C.primary }),
    footerNote('Cadrage de positionnement, non issu d’une étude de marché : à vérifier avant toute diffusion commerciale. Aucun concurrent n’est cité.'),
  ],
  notes: `Intention : situer la proposition de valeur sans dénigrer.
Précaution : ce tableau est une hypothèse de positionnement, pas une étude sourcée. « Variable » signifie que cela dépend fortement de l’outil.
Transition : « Voici comment nous envisageons de le proposer. »`,
});

// 11 — Tarification
const plans = [
  ['STARTER', 'Équipes en croissance', '[XX € / mois]', ['Gestion des offres', 'Centralisation des candidatures', 'Pipeline et collaboration de base'], false],
  ['GROWTH', 'Équipes structurées', '[XX € / mois]', ['Toutes les fonctionnalités Starter', 'Analytics avancés', 'Automatisations', 'AI Recruiting Copilot avec quotas'], true],
  ['ENTERPRISE', 'Grandes organisations', 'Sur devis — à confirmer', ['SSO *', 'Intégrations avancées', 'Permissions personnalisées *', 'Gouvernance et accompagnement'], false],
];
add({
  section: 'L’offre', layout: 'LIGHT',
  title: 'Une solution adaptée à la maturité de vos équipes.',
  els: [
    ...header('10 — MODÈLE ÉCONOMIQUE', 'Une solution adaptée à la maturité de vos équipes.'),
    text(M, 1.72, W - 2 * M, 0.35, 'Abonnement par organisation et par recruteur actif, avec une enveloppe d’usage IA clairement définie.', { font: 'B', size: 13, color: C.muted }),
    ...plans.flatMap(([k, sub, price, feats, hl], i) => {
      const x = M + i * (AW + AG), y = hl ? 2.25 : 2.4, h = hl ? 4.15 : 3.85;
      const fg = hl ? C.surface : C.text, mut = hl ? 'C9D3E8' : C.muted;
      return [
        rect(x, y, AW, h, { fill: hl ? C.primary : C.surface, line: hl ? C.primary : C.border, r: 0.14, shadow: hl }),
        ...(hl ? pill(x + AW - 1.65, y + 0.25, 1.4, 'RECOMMANDÉE', { fill: C.accent, line: C.accent, color: C.surface, size: 9.5, cs: 1 }) : []),
        text(x + 0.3, y + 0.28, 2.2, 0.3, k, { font: 'B', size: 12, b: true, color: hl ? 'AFC2F0' : C.accent, cs: 2 }),
        text(x + 0.3, y + 0.62, AW - 0.6, 0.35, sub, { font: 'H', size: 16, b: true, color: fg }),
        text(x + 0.3, y + 1.08, AW - 0.6, 0.4, price, { font: 'H', size: 18, b: true, color: fg }),
        line(x + 0.3, y + 1.68, AW - 0.6, 0, { color: hl ? '3E5684' : C.border, lw: 1 }),
        ...feats.flatMap((f, j) => [
          icon('LuCheck', x + 0.3, y + 1.92 + j * 0.46, 0.2, hl ? 'AFC2F0' : C.accent),
          text(x + 0.62, y + 1.85 + j * 0.46, AW - 0.9, 0.36, f, { font: 'B', size: 12, color: hl ? C.surface : C.text, valign: 'middle' }),
        ]),
        ...(i === 2 ? [] : []),
      ];
    }),
    footerNote('Tarification à définir : les prix sont des emplacements à compléter. * À confirmer : pas encore disponible dans le produit.'),
  ],
  notes: `Intention : présenter la logique d’offre, pas des prix.
Précaution : aucun prix n’est arrêté. Le SSO et les permissions personnalisées ne sont pas encore développés : ne pas les promettre.
Transition : « Pour finir, ce que nous vous proposons. »`,
});

// 12 — Appel à l'action
add({
  section: 'L’offre', layout: 'DARK', footer: false,
  title: 'Et si votre prochain recrutement était plus simple ?',
  els: [
    img(M, 0.62, 2.13, 0.4, 'talentflow-logo-horizontal-white.png', { alt: `Logo ${NAME}` }),
    text(M, 1.6, 5.9, 2.2, 'Et si votre prochain recrutement était plus simple ?', { font: 'H', size: 40, b: true, color: C.surface, ls: 0.92 }),
    text(M, 3.85, 5.6, 0.95, 'Centralisez votre recrutement. Donnez de la visibilité à vos équipes. Concentrez-vous sur les bonnes décisions.', { font: 'B', size: 15, color: 'C9D3E8', ls: 1.05 }),
    rect(M, 5.0, 3.05, 0.62, { fill: C.accent, r: 0.31, name: 'Bouton démonstration' }),
    text(M, 5.0, 3.05, 0.62, 'Demander une démonstration', { font: 'B', size: 13.5, b: true, color: C.surface, align: 'center', valign: 'middle' }),
    rect(M + 3.2, 5.0, 3.25, 0.62, { fill: C.primary, line: 'AFC2F0', lw: 1.5, r: 0.31, name: 'Bouton pilote' }),
    text(M + 3.2, 5.0, 3.25, 0.62, 'Rejoindre le programme pilote', { font: 'B', size: 13, b: true, color: C.surface, align: 'center', valign: 'middle' }),
    rect(M, 5.95, 0.85, 0.85, { fill: C.primary, line: '8EA2CC', lw: 1, dash: 'dash', r: 0.06, name: 'Emplacement QR code' }),
    text(M, 5.95, 0.85, 0.85, 'QR', { font: 'B', size: 10, b: true, color: '8EA2CC', align: 'center', valign: 'middle' }),
    text(M + 1.05, 5.95, 5, 0.4, '[URL / CONTACT À AJOUTER]', { font: 'B', size: 13, b: true, color: C.surface }),
    text(M + 1.05, 6.33, 5, 0.4, `${NAME} — The smarter way to recruit.`, { font: 'H', size: 12.5, i: true, color: 'AFC2F0' }),
    ...laptop(7.75, 1.9, 4.85, 'laptop-analytics.png', { dark: true, alt: 'Écran Analytics de TalentFlow' }),
  ],
  notes: `Intention : conclure sur une action claire. Proposer une démonstration de 30 minutes sur l’espace de démonstration, ou l’entrée dans le programme pilote.
À compléter avant diffusion : URL, contact commercial, QR code.
Précaution : rappeler l’état du produit (prototype fonctionnel) et que les résultats du pilote seront mesurés avec le client.`,
});

// ——— Émission PPTX ———
async function buildPptx() {
  const pres = new pptxgen();
  pres.layout = 'LAYOUT_WIDE';
  pres.author = NAME;
  pres.company = NAME;
  pres.title = `${NAME} — Présentation commerciale`;
  pres.theme = { headFontFace: F.H, bodyFontFace: F.B };
  const footerObj = (dark) => [
    { text: { text: `${NAME} · Présentation commerciale · Prototype`, options: { x: M, y: 7.02, w: 6, h: 0.28, fontFace: F.B, fontSize: 9, color: dark ? '8EA2CC' : C.muted, margin: 0 } } },
  ];
  pres.defineSlideMaster({ title: 'TF_LIGHT', background: { color: C.bg }, objects: footerObj(false), slideNumber: { x: W - M - 0.6, y: 7.02, w: 0.6, h: 0.28, fontFace: F.B, fontSize: 9, color: C.muted, align: 'right' } });
  pres.defineSlideMaster({ title: 'TF_COVER', background: { color: C.bg }, objects: [] });
  pres.defineSlideMaster({ title: 'TF_DARK', background: { color: C.primary }, objects: [] });

  let section = null;
  for (const s of slides) {
    if (s.section !== section) { pres.addSection({ title: s.section }); section = s.section; }
    const master = s.layout === 'DARK' ? 'TF_DARK' : s.footer === false ? 'TF_COVER' : 'TF_LIGHT';
    const slide = pres.addSlide({ masterName: master, sectionTitle: s.section });
    for (const e of s.els) await emitPptx(pres, slide, e);
    slide.addNotes(s.notes);
  }
  const file = path.join(OUT, `${NAME}-presentation-commerciale.pptx`);
  await pres.writeFile({ fileName: file });
  await applyTheme(file, THEME);
  return file;
}
const shadow = () => ({ type: 'outer', color: '1C2430', blur: 14, offset: 3, angle: 90, opacity: 0.1 });
async function emitPptx(pres, slide, e) {
  const box = { x: e.x, y: e.y, w: e.w, h: e.h };
  if (e.t === 'rect' || e.t === 'oval') {
    const shape = e.t === 'oval' ? pres.shapes.OVAL : e.r ? pres.shapes.ROUNDED_RECTANGLE : pres.shapes.RECTANGLE;
    slide.addShape(shape, {
      ...box, fill: { color: e.fill ?? C.surface },
      line: e.line ? { color: e.line, width: e.lw ?? 0.75, dashType: e.dash } : { type: 'none' },
      ...(e.r ? { rectRadius: e.r } : {}), ...(e.shadow ? { shadow: shadow() } : {}), ...(e.name ? { objectName: e.name } : {}),
    });
  } else if (e.t === 'line') {
    slide.addShape(pres.shapes.LINE, { ...box, line: { color: e.color, width: e.lw ?? 1, dashType: e.dash }, flipH: !!e.flipH, flipV: !!e.flipV });
  } else if (e.t === 'img') {
    slide.addImage({ path: path.join(OUT, 'visuels', e.src), ...box, altText: e.alt ?? '' });
  } else if (e.t === 'icon') {
    slide.addImage({ path: await iconPng(e.name, e.color), ...box, altText: 'Icône décorative' });
  } else if (e.t === 'text') {
    const runs = [];
    e.paras.forEach((p, pi) => {
      const lines = typeof p === 'string' ? [{ runs: [{ text: p }] }] : [p];
      const list = typeof p === 'string' && p.includes('\n') ? p.split('\n').map((l) => ({ runs: [{ text: l }] })) : lines;
      list.forEach((para, li) => {
        para.runs.forEach((r, ri) => {
          const last = ri === para.runs.length - 1;
          const endPara = last && !(pi === e.paras.length - 1 && li === list.length - 1);
          runs.push({ text: r.text, options: { bold: r.b ?? e.b, italic: r.i ?? e.i, color: r.color ?? e.color, ...(endPara ? { breakLine: true } : {}) } });
        });
      });
    });
    slide.addText(runs, {
      ...box, fontFace: F[e.font ?? 'B'], fontSize: e.size, color: e.color, bold: !!e.b, italic: !!e.i,
      align: e.align ?? 'left', valign: e.valign ?? 'top', margin: 0, isTextBox: true, fit: 'none',
      lineSpacingMultiple: e.ls ?? 1.0, ...(e.cs ? { charSpacing: e.cs } : {}),
    });
  } else if (e.t === 'table') {
    const rows = e.rows.map((r) => r.map((c) => ({
      text: c.text, options: { fill: { color: c.fill }, color: c.color, bold: !!c.b, align: c.align ?? 'left', valign: 'middle', fontFace: F.B, fontSize: c.size ?? 13, margin: [0, 0.15, 0, 0.15] },
    })));
    slide.addTable(rows, { x: e.x, y: e.y, w: e.colW.reduce((a, b) => a + b, 0), colW: e.colW, rowH: e.rowH, border: { type: 'solid', color: C.border, pt: 0.75 } });
  }
}

// ——— Émission HTML (aperçu fidèle, 144 px par pouce) ———
const P = 144;
const px = (v) => `${(v * P).toFixed(1)}px`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function htmlEl(e) {
  const pos = `left:${px(e.x)};top:${px(e.y)};width:${px(e.w)};height:${px(e.h)};`;
  if (e.t === 'rect' || e.t === 'oval') {
    const r = e.t === 'oval' ? '50%' : px(e.r ?? 0);
    const border = e.line ? `${((e.lw ?? 0.75) * 2).toFixed(1)}px ${e.dash ? 'dashed' : 'solid'} #${e.line}` : 'none';
    return `<div style="position:absolute;${pos}box-sizing:border-box;background:#${e.fill ?? C.surface};border:${border};border-radius:${r};${e.shadow ? 'box-shadow:0 6px 26px rgba(28,36,48,.11);' : ''}"></div>`;
  }
  if (e.t === 'line') {
    const x1 = e.flipH ? e.x + e.w : e.x, y1 = e.flipV ? e.y + e.h : e.y, x2 = e.flipH ? e.x : e.x + e.w, y2 = e.flipV ? e.y : e.y + e.h;
    return `<svg style="position:absolute;left:0;top:0;overflow:visible" width="1" height="1"><line x1="${x1 * P}" y1="${y1 * P}" x2="${x2 * P}" y2="${y2 * P}" stroke="#${e.color}" stroke-width="${(e.lw ?? 1) * 2}"/></svg>`;
  }
  if (e.t === 'img' || e.t === 'icon') {
    const src = e.t === 'icon' ? iconCache.get(`${e.name}-${e.color}`) : path.join(OUT, 'visuels', e.src);
    return `<img style="position:absolute;${pos}" src="file://${src}">`;
  }
  if (e.t === 'text') {
    const lh = 1.21 * (e.ls ?? 1.0);
    const paras = e.paras.flatMap((p) => (typeof p === 'string' ? p.split('\n').map((l) => ({ runs: [{ text: l }] })) : [p]));
    const inner = paras.map((p) => `<p style="margin:0">${p.runs.map((r) => `<span style="${(r.b ?? e.b) ? 'font-weight:700;' : ''}${(r.i ?? e.i) ? 'font-style:italic;' : ''}color:#${r.color ?? e.color}">${esc(r.text)}</span>`).join('')}</p>`).join('');
    const jc = { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[e.valign ?? 'top'];
    return `<div class="t" style="position:absolute;${pos}display:flex;flex-direction:column;justify-content:${jc};font-family:'${F[e.font ?? 'B']}';font-size:${e.size * 2}px;line-height:${lh};color:#${e.color};text-align:${e.align ?? 'left'};${e.cs ? `letter-spacing:${e.cs * 2}px;` : ''}">${inner}</div>`;
  }
  if (e.t === 'table') {
    const rows = e.rows.map((r) => `<tr>${r.map((c, i) => `<td style="width:${px(e.colW[i])};height:${px(e.rowH)};background:#${c.fill};color:#${c.color};font-weight:${c.b ? 700 : 400};text-align:${c.align ?? 'left'};font-size:${(c.size ?? 13) * 2}px;padding:0 ${px(0.15)};border:1.5px solid #${C.border};box-sizing:border-box">${esc(c.text)}</td>`).join('')}</tr>`).join('');
    return `<table style="position:absolute;left:${px(e.x)};top:${px(e.y)};border-collapse:collapse;font-family:'${F.B}';table-layout:fixed">${rows}</table>`;
  }
  return '';
}
function buildHtml() {
  const body = slides.map((s, i) => {
    const dark = s.layout === 'DARK';
    const footer = s.footer === false ? '' : `<div style="position:absolute;left:${px(M)};top:${px(7.02)};font:${9 * 2}px '${F.B}';color:#${C.muted}">${NAME} · Présentation commerciale · Prototype</div><div style="position:absolute;right:${px(M)};top:${px(7.02)};font:${9 * 2}px '${F.B}';color:#${C.muted}">${i + 1}</div>`;
    return `<section class="slide" style="background:#${dark ? C.primary : C.bg}">${s.els.map(htmlEl).join('')}${footer}</section>`;
  }).join('\n');
  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${NAME}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,400;0,600;0,700;1,400;1,700&family=Manrope:wght@600;700;800&display=block" rel="stylesheet">
<style>@page{size:1920px 1080px;margin:0}html,body{margin:0;background:#888}.slide{position:relative;width:1920px;height:1080px;overflow:hidden;page-break-after:always;margin:0 auto}.t span{white-space:pre-wrap}</style></head><body>${body}</body></html>`;
  const file = path.join(OUT, 'apercu.html');
  fs.writeFileSync(file, html);
  return file;
}

// ——— Version texte + notes ———
function buildMarkdown() {
  const plain = (e) => e.paras.map((p) => (typeof p === 'string' ? p : p.runs.map((r) => r.text).join(''))).join(' ').replace(/\n/g, ' ');
  const md = [`# ${NAME} — Présentation commerciale (12 slides)`, '', `Contenus des slides et notes de présentation. Les captures sont des écrans réels du prototype, avec les données fictives de l’espace de démonstration « Lumen Studio ».`, ''];
  slides.forEach((s, i) => {
    md.push(`## Slide ${String(i + 1).padStart(2, '0')} — ${s.title}`, '');
    const texts = s.els.filter((e) => e.t === 'text').map(plain).filter((t) => t !== s.title && t.replace(/\s+/g, ' ') !== s.title);
    texts.forEach((t) => md.push(`- ${t}`));
    const tbl = s.els.find((e) => e.t === 'table');
    if (tbl) { md.push(''); tbl.rows.forEach((r, ri) => { md.push(`| ${r.map((c) => c.text).join(' | ')} |`); if (ri === 0) md.push(`|${r.map(() => '---').join('|')}|`); }); }
    md.push('', '**Notes de présentation**', '', s.notes, '');
  });
  const file = path.join(OUT, `${NAME}-contenu-et-notes.md`);
  fs.writeFileSync(file, md.join('\n'));
  return file;
}

(async () => {
  // Visuels utilisés, copiés dans le dossier de livraison.
  for (const f of fs.readdirSync(ASSETS)) if (f.endsWith('.png')) fs.copyFileSync(path.join(ASSETS, f), path.join(OUT, 'visuels', f));
  const pptx = await buildPptx();
  console.log(pptx);
  console.log(buildHtml());
  console.log(buildMarkdown());
})().catch((e) => { console.error(e); process.exit(1); });
