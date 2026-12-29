# TalentFlow — conventions du projet

Projet local (pas de déploiement prévu). PRD complet : `docs/PRD_ATS_B2B_v1.txt`. Chaque story implémentée doit respecter ses critères Given/When/Then et la Definition of Done (§4.4).

## Architecture

- `packages/shared` : rôles, matrice de permissions (`PERMISSIONS`), schémas Zod et DTO partagés entre l'API et le front. **À rebuild** (`pnpm --filter @talentflow/shared build`) après modification si `pnpm dev` ne tourne pas.
- `apps/api` : NestJS. Un dossier par domaine (`auth`, `workspace`, `audit`, `outbox`…). Le schéma Drizzle est dans `src/db/schema.ts` ; les migrations sont dans `drizzle/`.
- `apps/web` : Next.js App Router. L'API est appelée via `/api/*` (proxy défini dans `next.config.ts`) avec `api()` de `src/lib/api.ts`.

## Règles non négociables

- **Multi-tenant** : toute table métier a `tenant_id` et une politique RLS (voir `drizzle/0001_rls_and_grants.sql`). Toute nouvelle table métier doit avoir une migration RLS et des GRANT pour `talentflow_app`, plus des tests d'accès croisé dans `test/tenant-isolation.test.ts`.
- **Accès base** : les opérations métier passent par `db.withTenant(tenantId, tx => …)` (rôle `talentflow_app`, RLS appliquée). `db.system` (rôle propriétaire, sans RLS) est réservé à l'auth, aux sessions, à l'outbox et aux flux publics sans tenant connu. Il faut alors filtrer explicitement.
- **Autorisation côté serveur** : `@RequirePermission()` sur chaque route protégée. Un tenant ou une ressource hors scope renvoie **404**, sans jamais confirmer son existence.
- **Audit** : chaque action sensible appelle `AuditService.record(tx, …)` dans la même transaction. `audit_events` est append-only (trigger). Pas d'email, de token, de CV ni de note dans `metadata`.
- **Effets externes** (emails, webhooks…) : toujours via `OutboxService.enqueue(tx, …)`, jamais d'appel direct dans une transaction métier.
- **Pas de décision automatisée** : aucun scoring, classement ou rejet automatique de candidat (PRD §1.1, §5.2).
- **Erreurs** : `AppError(status, CODE, message, fields?)`, au format `{ error: { code, message, fields } }`.
- **Validation** : schémas Zod de `@talentflow/shared` via `ZodPipe` côté API, et les mêmes via `useForm` côté front.
- **Identifiants** : UUIDv7 via `newId()`. Les dates sont stockées en UTC (`timestamptz`).
- **CSRF** : les mutations exigent l'en-tête `x-requested-with: talentflow` (ajouté automatiquement par `api()` et par les helpers de test).

## Données de démo

- `apps/api/src/scripts/seed.ts` (`pnpm db:seed`, `pnpm db:fresh`) : espace « demo » avec un compte par rôle et le mot de passe `demo-talentflow`. Les identifiants sont repris dans `apps/web/src/components/layout/dev-login.tsx`, qui n'est affiché qu'en développement : garder les deux synchronisés.
- Toute nouvelle fonctionnalité visible doit avoir des données dans le seed pour pouvoir être testée sans saisie.

## Recrutement (Lot 1)

- Scopes : Admin et Recruteur voient tout le tenant. Le Hiring Manager voit seulement les offres où `hiring_manager_id = lui`, avec des données candidat minimisées (sans email ni téléphone). L'Interviewer n'a pas encore accès aux offres. Tout passe par `RecruitingAccess` (`apps/api/src/recruiting/access.ts`).
- Dans le SQL brut, les sous-requêtes corrélées doivent qualifier la colonne externe (`"candidates"."id"`) : `${table.col}` est rendu sans le nom de la table, ce qui la rend ambiguë.
- Les transitions d'étape passent uniquement par `PipelineService` (règles, historique, audit et outbox dans la même transaction).

## UI

- Les tokens du PRD §3.2 sont dans `apps/web/src/app/globals.css` (`@theme`). Pas de couleur hors tokens.
- Les composants de base sont dans `src/components/ui/` (Button, Field, Dialog, ActionMenu, MultiSelect…). Ceux du métier sont dans `src/components/recruiting/` : le mapping statut → couleur est centralisé dans `status.tsx`. Un statut est toujours écrit en texte, la couleur n'est qu'un renfort. Les états empty, loading (skeleton) et error sont obligatoires.
- Accessibilité WCAG 2.2 AA : labels persistants, `aria-describedby` sur les erreurs, focus sur le premier champ invalide, et une alternative clavier à tout drag-and-drop.
- Textes de l'interface en français, avec un ton neutre et non jugeant (PRD §3.1).

## Tests

- `pnpm test` recrée `talentflow_test`, puis les fichiers s'exécutent séquentiellement.
- Utiliser `createTestContext()`, `createWorkspace()` et `addMember()` de `apps/api/test/helpers.ts`. Les emails sont capturés par `FakeMailer` et traités avec `ctx.flushOutbox()`.
- Chaque nouvelle route doit avoir : un test nominal, des tests négatifs par rôle (403) et un test d'accès croisé entre tenants (404).
