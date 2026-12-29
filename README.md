# TalentFlow

ATS (Applicant Tracking System) SaaS B2B multi-tenant pour startups et PME (France / UE).
Spécifications : [`docs/PRD_ATS_B2B_v1.docx`](docs/PRD_ATS_B2B_v1.docx) (version texte : [`docs/PRD_ATS_B2B_v1.txt`](docs/PRD_ATS_B2B_v1.txt)).

## Stack

| Couche | Choix |
|---|---|
| Monorepo | pnpm workspaces : `apps/api`, `apps/web`, `packages/shared` |
| Front | Next.js 16, React 19, Tailwind CSS 4, Radix UI, TanStack Query |
| API | NestJS 12 (SWC), REST versionnée `/v1` |
| Données | PostgreSQL 17 + Drizzle ORM, RLS par tenant |
| Emails | Outbox transactionnel → SMTP (Mailpit en local) |
| Auth | Email + mot de passe (argon2id natif Node), sessions opaques en base, cookie httpOnly |
| Tests | Vitest + Supertest sur une base de test dédiée |

## Prérequis (macOS)

```bash
brew install postgresql@17 redis mailpit pnpm
brew services start postgresql@17 && brew services start redis && brew services start mailpit
```

Création des rôles et bases (une seule fois) :

```bash
psql -d postgres <<'SQL'
CREATE ROLE talentflow_owner LOGIN PASSWORD 'talentflow_owner';
CREATE ROLE talentflow_app LOGIN PASSWORD 'talentflow_app' NOBYPASSRLS;
CREATE DATABASE talentflow OWNER talentflow_owner;
CREATE DATABASE talentflow_test OWNER talentflow_owner;
SQL
for db in talentflow talentflow_test; do
  psql -d $db -c "GRANT CONNECT ON DATABASE $db TO talentflow_app; CREATE EXTENSION IF NOT EXISTS citext; CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE EXTENSION IF NOT EXISTS unaccent;"
done
```

## Démarrage

```bash
pnpm install
cp .env.example .env
pnpm db:migrate
pnpm db:seed      # espace de démo, facultatif
pnpm dev
```

- Application : http://localhost:3000
- API : http://localhost:4000 (le front l'appelle via le proxy `/api`)
- Emails (Mailpit) : http://localhost:8025

## Tester sans s'inscrire

`pnpm db:seed` crée l'espace de démo **Lumen Studio** (slug `demo`). Il contient 5 offres (ouvertes, brouillon, suspendue, clôturée), 24 candidats répartis dans le pipeline avec leur historique, des CV PDF, des entretiens (passés, à venir, annulé), des évaluations, des commentaires et des emails déjà envoyés. Côté pilotage et RGPD (Lot 3), il contient une notice publiée (v1), deux règles d'automatisation (une active, un brouillon), des notifications (dont un rappel d'évaluation en retard pour Thomas), deux dossiers en archive, deux profils en vivier, une échéance de conservation à traiter (Bastien Noël), un gel légal (Rayan Michel), une demande d'effacement à traiter (Antoine Blanc) et une demande d'accès déjà traitée (Paul Muller). Il crée aussi un compte par rôle :

| Rôle | Email | Ce qu'il voit |
|---|---|---|
| Admin | `admin@demo.test` | Tout, réglages et membres compris. Seul à traiter les demandes RGPD, les échéances, l'archive et le journal d'audit |
| Recruteur | `recruteur@demo.test` | Toutes les offres et tous les candidats. Peut déplacer, fusionner, planifier des entretiens et écrire aux candidats |
| Hiring Manager | `manager@demo.test` | Seulement « Développeur·se Full-stack », sans les coordonnées des candidats. A déjà évalué Émilie et Julien |
| Interviewer | `interviewer@demo.test` | Uniquement ses entretiens : Nicolas demain (brouillon commencé), Julien à évaluer en retard, Émilie déjà évaluée |

Le mot de passe est **`demo-talentflow`** pour tous les comptes. En développement, la page `/login` affiche un bouton de connexion rapide par compte. La page carrière publique est sur http://localhost:3000/careers/demo.

### Copilot IA

Le Copilot est activé dans l'espace de démo, avec un **fournisseur simulé** : aucun appel externe, résultats déterministes. La notice v2 contient la mention IA. Sur l'offre « Développeur·se Full-stack » (grille à 4 critères avec éléments attendus et étape d'évaluation) :

- **Émilie Chevalier** : analyse revue et terminée (tout confirmé).
- **Nicolas Faure** : trois observations confirmées, revue à terminer. Son guide d'entretien (v2, une question ajoutée à la main) est partagé avec l'entretien de demain : Thomas le voit sur la page de l'entretien.
- **Julien Mercier** et **Sarah Benali** : analyses « à clarifier », à revoir (confirmer, corriger, ignorer).
- **Maxime Girard** : CV scanné sans texte, catégorie « dossier incomplet ».
- **Chloé Roux** : son CV a changé depuis l'analyse, qui est marquée périmée.
- **Léa Fontaine**, **Hugo Lambert**, **Inès Robin** : pas encore analysés, pour tester « Lancer l'analyse ».
- **Rayan Michel** (Product Designer, refusé) : brouillon de refus à relire, approuver puis envoyer.

Où regarder : onglet « Copilot IA » d'une candidature, barre Copilot au-dessus du Kanban (mise en évidence par catégorie, sans masquage), Paramètres → Copilot IA (activation, modèle approuvé, journal), et la grille d'évaluation dans « Équipe et évaluation ».

`pnpm db:fresh` efface la base de développement et recrée l'espace de démo.

Les emails (invitations calendrier `.ics` comprises) arrivent dans Mailpit : http://localhost:8025.

## Identité visuelle

Le pack de marque est dans `docs/brand/` (guide et SVG d'origine). Les fichiers servis sont dans `apps/web/public/brand/`, et les tokens dans `apps/web/src/app/globals.css`.

## Commandes

| Commande | Effet |
|---|---|
| `pnpm dev` | Lance shared (watch), API et front |
| `pnpm test` | Tests unitaires et d'intégration (recrée la base `talentflow_test`) |
| `pnpm typecheck` | Vérification TypeScript de tous les packages |
| `pnpm db:generate` | Génère une migration depuis `apps/api/src/db/schema.ts` |
| `pnpm db:migrate` | Applique les migrations |
| `pnpm db:reset -- --yes` | Efface et recrée la base de développement |
| `pnpm db:seed` | Crée l'espace de démo (sans effet s'il existe déjà) |
| `pnpm db:fresh` | Réinitialise la base, les fichiers stockés et l'espace de démo |

## Avancement

- [x] **Lot 0 : fondations** : EP-01 (US-01.1 création de workspace, US-01.2 invitations et rôles), RLS, audit immuable, outbox, CSRF
- [x] **Lot 1 : cœur ATS** : EP-02 (offres et cycle de vie), EP-03 (page carrière, candidature publique, ajout manuel), EP-04 (recherche, fiche, tags, fusion), EP-05 (Kanban, transitions avec motif, historique)
  - Écarts assumés : l'Admin a aussi les droits Recruteur (le PRD ne les lui donne pas explicitement). Les étapes sont copiées dans chaque offre. Les fichiers sont stockés sur le disque local (`storage/`). L'antivirus est simulé : il détecte la signature de test EICAR.
  - Reportés : modèles d'offre, déplacement en masse, recherche globale ⌘K, annulation d'une fusion
- [x] **Lot 2 : collaboration, entretiens, communication** : EP-06 (équipe d'offre, grille d'évaluation versionnée), EP-07 (planification avec fuseau explicite, conflits, déplacement, annulation, scorecards avec brouillon et masquage anti-ancrage), EP-08 (emails candidats avec modèles et variables, timeline unifiée, commentaires d'équipe et notes privées)
  - Écarts assumés : tout participant à un entretien peut soumettre une évaluation, Recruteur compris. La synchronisation des agendas Google et Microsoft (US-07.2) est reportée au Lot 4 : les participants reçoivent à la place une invitation `.ics` par email, mise à jour ou annulée à chaque changement.
  - Reportés : prise de rendez-vous en libre-service par le candidat, rappels automatiques d'évaluation, mentions @ dans les commentaires
- [x] **Lot 3 : pilotage, automatisations, conformité** : EP-09 (dashboard avec funnel par cohorte, temps par étape, délais d'embauche et sources, avec un seuil d'échantillon ; export CSV neutralisé et tracé), EP-10 (règles d'automatisation versionnées, rappels d'évaluation, notifications in-app), EP-11 (notice versionnée, information des candidats collectés indirectement, politique de conservation, archive à accès motivé, échéances, gel légal, anonymisation, demandes de droits, journal d'audit)
  - Écarts assumés : le rôle « Privacy Admin » est porté par l'Admin. À l'échéance, la purge passe par défaut par une tâche de revue (le mode automatique est disponible). Les notifications in-app sont un ajout. Une automatisation ne peut pas envoyer d'email aux étapes « Refusée » ou « Retirée » : les refus restent relus par une personne. Le délai d'embauche se mesure jusqu'au passage à « Embauché », en attendant les offres du Lot 5. Le filtre « équipe » s'appuie sur le département de l'offre. Les tâches planifiées tournent dans l'API (`SCHEDULER=on`).
  - Reportés : tableaux de bord personnalisables, envoi programmé d'exports, portail candidat pour déposer soi-même une demande de droits
- [x] **Copilot IA** (`docs/AI_Recruiting_Copilot_Specification.md`) : lecture assistée du dossier avec citations sourcées et vérifiées, catégories de traitement sans score, revue humaine append-only (confirmer, corriger, ignorer) et analyses périmées quand la grille ou les documents changent ; guides d'entretien versionnés et partagés aux participants ; brouillons de refus à partir d'un motif confirmé, avec approbation puis envoi distincts ; passerelle serveur (champs interdits, inférences sensibles, pseudonymisation), registre de modèles, mention IA dans la notice, journal IA, suite d'évaluation
  - Écarts assumés : fournisseur simulé uniquement, appelé dans le processus de l'API (pas de service séparé). Une seule grille par offre sert aux évaluations et au Copilot, sans brouillon de grille distinct ni validation par le Hiring Manager. Les interviewers adaptent un guide partagé mais n'en génèrent pas. Pas de délégation des refus au Hiring Manager. Les données IA restent pendant l'archivage et sont supprimées à l'anonymisation.
  - Reportés : fournisseur réel (Anthropic ou autre), OCR des CV scannés, comparaison entre analyses successives
- [ ] Lot 4 : connecteurs (EP-12)
- [ ] Lot 5 : offre d'embauche (EP-13 ; l'IA d'assistance EP-14 est couverte par le Copilot)
