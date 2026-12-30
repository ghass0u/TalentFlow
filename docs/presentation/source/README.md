# Régénérer la présentation

Générateur de `TalentFlow-presentation-commerciale.pptx` (éditable), de son aperçu HTML et du PDF.

1. Captures : espace de démo (`pnpm db:fresh`), API et front lancés, puis captures Playwright des écrans (voir la liste dans `prep.cjs`) dans un dossier `shots/`.
2. `node prep.cjs` : recadrages dans `assets/` (réglages des panneaux Copilot dans `crops.json`) ; `node logos.mjs assets` rend les logos avec la police Inter.
3. `APPLY_THEME=<skill pptx>/scripts/apply_theme.js node build.cjs out` : PPTX, `apercu.html` et version texte avec notes. Dépendances : `pptxgenjs`, `sharp`, `react-icons`, `react`, `react-dom`.
4. `node render.mjs out/apercu.html <dossier png> out/TalentFlow-presentation-commerciale.pdf` : images de contrôle et PDF.

Le nom du produit est la constante `NAME` de `build.cjs` ; les couleurs et polices sont dans `C` et `F`.

## Guide de test en PDF

`node tests-pdf.mjs <chemin>/apps/web/src/lib TalentFlow-tests-et-fonctionnalites.pdf` : PDF A4 généré à partir des données de la page /app/tests (`test-guide.ts` et `demo-accounts.ts`). À relancer après chaque mise à jour du guide.
