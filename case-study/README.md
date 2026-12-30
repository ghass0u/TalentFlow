# Étude de cas TalentFlow

- `TalentFlow-etude-de-cas.pptx` : la source modifiable (23 slides : 10 de contenu, l'annexe en 12, puis le profil), montée dans le template Slidesgo « Tech Startup ».
- `TalentFlow-etude-de-cas.pdf` : **la version à envoyer**, exportée par LibreOffice, polices intégrées.
- `captures/` : captures réelles de l'espace de démo « Lumen Studio » (1440 px, densité 2x), recadrées.
- `assets/` : logo TalentFlow (SVG d'origine et PNG de secours) et photo.
- `template/` : copie du template d'origine, non modifiée.
- `source/` : scripts de capture (`captures.mjs`), de montage (`build_case_study.py`) et de rendu (`render.sh`).

## Légendes et textes alternatifs

| Fichier | Slide | Légende | Texte alternatif |
|---|---|---|---|
| 01-pipeline.png | 1 | Le pipeline de l'offre « Développeur·se Full-stack », vu par le recruteur. Prototype, données fictives. | Pipeline Kanban de l'offre Développeur·se Full-stack, vu par le recruteur, avec la barre du Copilot IA et les colonnes d'étapes. |
| 02-vue-manager.png | 4 | La même offre vue par Julie, hiring manager : menu réduit et pipeline en lecture seule. | La même offre vue par la hiring manager : menu réduit et mention « Vue en lecture seule ». |
| 06-analyse-julien.png | 6 | Analyse du dossier de Julien Mercier. Les réponses de l'IA sont simulées dans ce prototype. | Analyse du Copilot : statut par critère, citation du CV avec sa page, critère « Non trouvé dans les documents analysés ». |
| 07-refus-rayan.png | 7 | Brouillon de refus de Rayan Michel : le motif est confirmé par Karim, recruteur, avant toute rédaction. | Brouillon de refus : motif confirmé, objet et message modifiables, case de relecture et bouton Approuver le message. |

Captures prises mais non utilisées (gardées pour une autre version) : 03-page-carriere, 04-evaluations, 05-proposition, 08-guide-nicolas, 09-integrations.

## Annexe : les écrans (slides 11 à 22)

53 captures de toutes les pages et de tous les onglets, en 11 pages de 4 à 6 captures : accès et équipe, offres et pipeline, détail de l'offre et page carrière, candidats, candidature, entretiens et évaluations, Copilot IA, proposition et clôture, pilotage, données personnelles et audit, intégrations et guide de test. Pleine résolution dans `captures/annexe/`, copies allégées pour les slides dans `captures/annexe/diapo/`. Le mot de passe de démo affiché sur la page de tests est masqué au moment de la capture.

Pages non capturées : `/signup/check-email`, `/signup/confirm` et `/invitations/accept` (elles demandent un lien reçu par email), et `/simulated-provider/authorize` (il faut lancer une connexion, ce qui modifierait la démo).

## Sources des itérations (slide 9)

- Page de tests réservée à l'admin : demande du 30/12/2026, commit `14ea30f`.
- Une seule source de critères pour le Copilot : réponses de cadrage du 29/12/2026, commit `9e1c32e`.

## Liens

- Slide 10 : lien cliquable vers le code source, https://github.com/ghass0u/TalentFlow (dépôt public).
- Slide 11 : crédit du template Slidesgo (licence gratuite : attribution obligatoire).
