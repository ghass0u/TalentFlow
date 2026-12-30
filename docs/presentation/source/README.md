# Guide de test en PDF

`TalentFlow-tests-et-fonctionnalites.pdf` est généré à partir des données de la page `/app/tests` (`apps/web/src/lib/test-guide.ts` et `demo-accounts.ts`). À relancer après chaque mise à jour du guide :

```bash
node tests-pdf.mjs <chemin du dépôt>/apps/web/src/lib TalentFlow-tests-et-fonctionnalites.pdf
```

Dépendance : `playwright` (Chromium).
