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

`pnpm db:seed` crée l'espace de démo **Lumen Studio** (slug `demo`). Il contient 5 offres (ouvertes, brouillon, suspendue, clôturée), 24 candidats répartis dans le pipeline avec leur historique, des CV PDF, des entretiens (passés, à venir, annulé), des évaluations, des commentaires et des emails déjà envoyés. Il crée aussi un compte par rôle :

| Rôle | Email | Ce qu'il voit |
|---|---|---|
| Admin | `admin@demo.test` | Tout, réglages et membres compris |
| Recruteur | `recruteur@demo.test` | Toutes les offres et tous les candidats. Peut déplacer, fusionner, planifier des entretiens et écrire aux candidats |
| Hiring Manager | `manager@demo.test` | Seulement « Développeur·se Full-stack », sans les coordonnées des candidats. A déjà évalué Émilie et Julien |
| Interviewer | `interviewer@demo.test` | Uniquement ses entretiens : Nicolas demain (brouillon commencé), Julien à évaluer en retard, Émilie déjà évaluée |

Le mot de passe est **`demo-talentflow`** pour tous les comptes. En développement, la page `/login` affiche un bouton de connexion rapide par compte. La page carrière publique est sur http://localhost:3000/careers/demo.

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
  - Reportés : extraction du texte des CV, modèles d'offre, déplacement en masse, recherche globale ⌘K, annulation d'une fusion
- [x] **Lot 2 : collaboration, entretiens, communication** : EP-06 (équipe d'offre, grille d'évaluation versionnée), EP-07 (planification avec fuseau explicite, conflits, déplacement, annulation, scorecards avec brouillon et masquage anti-ancrage), EP-08 (emails candidats avec modèles et variables, timeline unifiée, commentaires d'équipe et notes privées)
  - Écarts assumés : tout participant à un entretien peut soumettre une évaluation, Recruteur compris. La synchronisation des agendas Google et Microsoft (US-07.2) est reportée au Lot 4 : les participants reçoivent à la place une invitation `.ics` par email, mise à jour ou annulée à chaque changement.
  - Reportés : prise de rendez-vous en libre-service par le candidat, rappels automatiques d'évaluation, mentions @ dans les commentaires
- [ ] Lot 3 : analytics, automatisations, RGPD (EP-09 à EP-11)
- [ ] Lot 4 : connecteurs (EP-12)
- [ ] Lot 5 : offre d'embauche, IA d'assistance (EP-13, EP-14)
