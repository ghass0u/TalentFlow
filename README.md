# TalentFlow

**Un ATS pour les PME, avec une IA de recrutement qui n'a pas le droit de noter les candidats.**

> **Un projet fictif, mené de bout en bout par un Product Manager.**
> Je voulais savoir si je pouvais passer seul d'une intuition à un produit qui tourne, en faisant le travail d'une équipe : cadrer, arbitrer, construire, tester, livrer. TalentFlow est ma réponse, conçue et développée avec Claude Code en 4 jours : 2 jours de réflexion, 2 jours de code.

![La page de connexion de TalentFlow, avec les comptes de démo en un clic](case-study/captures/annexe/a01-connexion.png)

## Ce que ce projet montre

| Compétence | Ce que j'ai fait |
|---|---|
| **Cadrer** | Un PRD complet, quatre personas avec leurs droits d'accès, et des user stories avec critères d'acceptation, rédigées avec l'IA et découpées en lots livrables. |
| **Arbitrer** | Ce que l'IA a le droit de faire, et surtout ce qu'elle n'a pas le droit de faire : pas de score, pas de classement, pas de décision. |
| **Construire** | 35 fonctionnalités utilisables, une API, une base multi-tenant sécurisée et plus de 200 tests automatisés. |
| **Livrer** | Une démo prête en une commande, un guide de test pour chaque fonctionnalité et une étude de cas. |

C'est un prototype, et je le dis clairement : l'IA, les agendas et Slack sont simulés, les données sont fictives, et les besoins sont des hypothèses issues d'une recherche documentaire. La suite : le mettre en ligne, brancher un vrai modèle et confronter ces hypothèses à des recruteurs.

## Les documents

| Document | Contenu |
|---|---|
| [Étude de cas (PDF)](case-study/TalentFlow-etude-de-cas.pdf) | Le cadrage, les rôles, le Copilot et ses limites, ma méthode avec Claude Code, et une annexe avec tous les écrans |
| [Guide de test (PDF)](docs/presentation/TalentFlow-tests-et-fonctionnalites.pdf) | Les 35 fonctionnalités, avec le compte à utiliser, les étapes et le résultat attendu |

## Le produit

### Le problème

Dans une PME, un recrutement se perd vite entre les mails, un tableur, l'agenda et les avis des managers. TalentFlow vise les entreprises de 50 à 500 salariés, avec une petite équipe RH, où tout le monde doit travailler sur le même dossier.

### Les principes

- **L'humain décide.** Aucun score, aucun classement, aucun refus automatique. Le Copilot relit et rédige, la personne valide.
- **Chacun voit ce dont il a besoin.** Quatre rôles : l'admin gère l'espace, le recruteur pilote les recrutements, le hiring manager voit ses offres sans les coordonnées des candidats, l'interviewer voit ses entretiens.
- **Pas d'avis influencé.** L'évaluation des autres s'affiche une fois la sienne envoyée.
- **Conforme dès le départ.** Notice d'information, durées de conservation, demandes de droits, anonymisation et journal d'audit.

### Le parcours

1. **Créer l'offre**, avec sa grille d'évaluation et son équipe.
2. **Publier** sur la page carrière et suivre les candidatures par canal de diffusion.
3. **Trier** dans un pipeline Kanban, avec l'historique de chaque dossier.
4. **Évaluer** : entretiens planifiés dans l'agenda, une grille par participant.
5. **Proposer** : proposition d'embauche versionnée, validée puis envoyée.
6. **Clôturer** : chaque candidature restante demande une décision explicite.

### Le Copilot IA

- Il relit un dossier au regard des critères du poste. Chaque élément relevé cite le passage du CV. Si une compétence n'apparaît pas, il écrit « non trouvé », jamais « absent ».
- Il prépare un guide d'entretien, que l'équipe peut adapter.
- Il rédige un brouillon de refus à partir du motif choisi par le recruteur. Le recruteur relit, approuve, puis envoie.

### Ce qui est simulé

| Élément | Dans le prototype |
|---|---|
| IA | Fournisseur simulé, réponses déterministes, aucun appel externe |
| Google Agenda, Microsoft 365, Slack | Fournisseurs simulés, avec un parcours de connexion complet et des pannes à rejouer (canal Slack supprimé, accès retiré…) |
| Emails | Envoyés vers Mailpit, une boîte locale |
| Données | Espace de démo « Lumen Studio », entièrement fictif |

## Tester en local

### Prérequis (macOS)

```bash
brew install postgresql@17 redis mailpit pnpm
brew services start postgresql@17 && brew services start redis && brew services start mailpit
```

Créer les rôles et les bases (une seule fois) :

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

### Lancer l'application

```bash
git clone https://github.com/ghass0u/TalentFlow.git && cd TalentFlow
pnpm install
cp .env.example .env
pnpm db:migrate
pnpm db:seed      # crée l'espace de démo
pnpm dev
```

| Service | Adresse |
|---|---|
| Application | http://localhost:3000 |
| Page carrière publique | http://localhost:3000/careers/demo |
| Emails (Mailpit) | http://localhost:8025 |
| API | http://localhost:4000 (appelée par le front via `/api`) |

### Se connecter sans s'inscrire

La page `/login` propose un bouton par compte de démo. Mot de passe commun : `demo-talentflow`.

| Compte | Rôle | Pour tester |
|---|---|---|
| Sophie Bernard, `admin@demo.test` | Admin | Membres, données personnelles, journal d'audit, Slack, guide de test |
| Karim Haddad, `recruteur@demo.test` | Recruteur | Offres, pipeline, Copilot, entretiens, propositions, clôture |
| Julie Moreau, `manager@demo.test` | Hiring Manager | Vue limitée à ses offres, évaluations, validation d'une proposition |
| Thomas Petit, `interviewer@demo.test` | Interviewer | Ses entretiens, sa grille, le guide d'entretien, un agenda à reconnecter |

Connecté en Admin, la page **Tests et fonctionnalités** (`/app/tests`) liste chaque fonctionnalité avec le compte à utiliser, les étapes et le résultat attendu. C'est la version en ligne du [guide de test](docs/presentation/TalentFlow-tests-et-fonctionnalites.pdf).

`pnpm db:fresh` remet l'espace de démo dans son état initial.

### Commandes

| Commande | Effet |
|---|---|
| `pnpm dev` | Lance le package partagé, l'API et le front |
| `pnpm test` | Tests unitaires et d'intégration (recrée la base `talentflow_test`) |
| `pnpm typecheck` | Vérification TypeScript de tous les packages |
| `pnpm db:migrate` | Applique les migrations |
| `pnpm db:seed` | Crée l'espace de démo (sans effet s'il existe déjà) |
| `pnpm db:fresh` | Réinitialise la base, les fichiers stockés et l'espace de démo |
| `pnpm db:generate` | Génère une migration depuis `apps/api/src/db/schema.ts` |

## Sous le capot

| Couche | Choix |
|---|---|
| Monorepo | pnpm workspaces : `apps/api`, `apps/web`, `packages/shared` |
| Front | Next.js 16, React 19, Tailwind CSS 4, Radix UI, TanStack Query |
| API | NestJS 12, REST versionnée `/v1` |
| Données | PostgreSQL 17, Drizzle ORM, isolation par espace avec Row Level Security |
| Emails et effets externes | Outbox transactionnelle, SMTP vers Mailpit en local |
| Auth | Email et mot de passe (argon2id), sessions en base, cookie httpOnly |
| Tests | Vitest et Supertest sur une base dédiée |

Pour aller plus loin :

- [`CLAUDE.md`](CLAUDE.md) : règles d'architecture et conventions (multi-tenant, permissions, audit, Copilot, connecteurs).
- [`docs/PRD_ATS_B2B_v1.txt`](docs/PRD_ATS_B2B_v1.txt) : le PRD et ses user stories.
- [`docs/AI_Recruiting_Copilot_Specification.md`](docs/AI_Recruiting_Copilot_Specification.md) : la spécification du Copilot.
- [`docs/brand/`](docs/brand/) : l'identité visuelle et les logos d'origine.
