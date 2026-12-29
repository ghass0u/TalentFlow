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
pnpm dev
```

- Application : http://localhost:3000
- API : http://localhost:4000 (le front l'appelle via le proxy `/api`)
- Emails (Mailpit) : http://localhost:8025

## Commandes

| Commande | Effet |
|---|---|
| `pnpm dev` | Lance shared (watch), API et front |
| `pnpm test` | Tests unitaires et d'intégration (recrée la base `talentflow_test`) |
| `pnpm typecheck` | Vérification TypeScript de tous les packages |
| `pnpm db:generate` | Génère une migration depuis `apps/api/src/db/schema.ts` |
| `pnpm db:migrate` | Applique les migrations |
| `pnpm db:reset -- --yes` | Efface et recrée la base de développement |

## Avancement

- [x] **Lot 0 : fondations** : EP-01 (US-01.1 création de workspace, US-01.2 invitations et rôles), RLS, audit immuable, outbox, CSRF
- [ ] Lot 1 : offres, candidatures, base candidats, pipeline (EP-02 à EP-05)
- [ ] Lot 2 : collaboration, entretiens, communication (EP-06 à EP-08)
- [ ] Lot 3 : analytics, automatisations, RGPD (EP-09 à EP-11)
- [ ] Lot 4 : connecteurs (EP-12)
- [ ] Lot 5 : offre d'embauche, IA d'assistance (EP-13, EP-14)
