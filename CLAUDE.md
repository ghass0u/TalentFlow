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

- `apps/api/src/scripts/seed.ts` (`pnpm db:seed`, `pnpm db:fresh`) : espace « demo » avec un compte par rôle et le mot de passe `demo-talentflow`. Les identifiants sont repris dans `apps/web/src/lib/demo-accounts.ts` : garder les deux synchronisés.
- Toute nouvelle fonctionnalité visible doit avoir des données dans le seed pour pouvoir être testée sans saisie.
- Les identifiants des comptes sont dans `apps/web/src/lib/demo-accounts.ts` (utilisés par `dev-login.tsx` et la page `/app/tests`).
- La page « Tests et fonctionnalités » (`/app/tests`, réservée à l'Admin via `demo_guide.read`) lit `apps/web/src/lib/test-guide.ts` : chaque nouvelle fonctionnalité visible y ajoute une entrée (compte, étapes, résultat attendu) qui s'appuie sur les données du seed, et chaque nouvelle page s'ajoute à `GUIDE_PAGES`.

## Recrutement (Lot 1)

- Scopes : Admin et Recruteur voient tout le tenant. Le Hiring Manager voit seulement les offres où `hiring_manager_id = lui`, avec des données candidat minimisées (sans email ni téléphone). L'Interviewer n'a pas encore accès aux offres. Tout passe par `RecruitingAccess` (`apps/api/src/recruiting/access.ts`).
- Dans le SQL brut, les sous-requêtes corrélées doivent qualifier la colonne externe (`"candidates"."id"`) : `${table.col}` est rendu sans le nom de la table, ce qui la rend ambiguë.
- Les transitions d'étape passent uniquement par `PipelineService` (règles, historique, audit et outbox dans la même transaction).

## Collaboration (Lot 2)

- Le scope du Hiring Manager inclut aussi les offres où il est dans `job_team_members`. L'Interviewer n'accède qu'aux entretiens auxquels il participe : `interviewScope()` et `getInterview()` dans `access.ts`, ainsi que le CV via `/v1/interviews/:id/documents/:docId/download`. Il n'a pas accès à la candidature.
- Les horaires sont saisis en date et heure locales avec un fuseau IANA, puis convertis par `zonedTimeToUtc` (shared). Une heure inexistante (passage à l'heure d'été) renvoie 422 sur `time`.
- Les invitations aux participants sont des emails avec `.ics` (UID `<interviewId>@talentflow`, `SEQUENCE` incrémenté). Depuis le Lot 4, un participant dont l'agenda est synchronisé ne reçoit plus le `.ics`.
- Scorecards : une par participant et par entretien. La grille est versionnée (`scorecard_templates`, append-only), et chaque soumission référence sa version. La soumission n'est possible qu'après le début de l'entretien et verrouille l'évaluation. Seul `scorecards.reopen` peut rouvrir. Les évaluations des autres sont masquées tant que l'on n'a pas soumis la sienne : toujours pour un Interviewer, et selon `jobs.hide_feedback_until_submitted` pour les autres rôles.
- Emails candidats : la ligne `communications` est créée en `queued` dans la transaction, puis l'outbox (`email.candidate_message`) l'envoie et la passe en `sent` ou `failed`. Ne jamais afficher « envoyé » avant ce retour. L'envoi exige un en-tête `Idempotency-Key`.
- `interview_events` et `scorecard_events` sont append-only et alimentent la timeline (`ApplicationsService.timeline`), avec l'historique d'étapes, les commentaires et les communications.

## Pilotage et conformité (Lot 3)

- Module `apps/api/src/governance/`. Les handlers d'outbox s'enregistrent avec `OutboxProcessor.register(prefix, fn)` dans `onModuleInit` (`event.` pour les automatisations, `automation.execute`, `export.generate`, `storage.delete`). Un handler qui ouvre sa propre transaction (`db.withTenant`) doit rester idempotent, car le message peut être rejoué.
- Les tâches planifiées (rappels, nettoyage des exports, conservation quotidienne) passent par `SchedulerService`, sous verrou consultatif (`db.withAdvisoryLock`). Elles sont désactivées en test (`SCHEDULER=off`) : on y appelle directement `RemindersService.run(now)` ou `POST /v1/privacy/retention/run`.
- Archivage : `applications.archived_at` et `candidates.archived_at` sortent les dossiers des scopes habituels (`candidateScope`, `getApplication`, `interviewScope`, pipeline). Toute nouvelle requête de liste doit les exclure. L'archive se consulte uniquement via `/v1/privacy/archive/:id/open`, avec un motif audité.
- L'anonymisation passe uniquement par `AnonymizationService.anonymize(tx, …)`. Elle est bloquée par un gel légal. Elle utilise `SET LOCAL talentflow.erasure = 'on'` pour vider les textes libres des journaux append-only : UPDATE seulement, jamais DELETE, et jamais sur `audit_events`.
- Analytics : uniquement des agrégats. Pas de mesure par personne ni de classement. Les taux sont masqués sous `ANALYTICS_MIN_SAMPLE`. Les définitions sont versionnées (`KPI_DEFINITIONS_VERSION`) : en changer une implique d'incrémenter la version.
- Export CSV : toujours via `csvCell()` (neutralisation des formules, séparateur `;`, BOM UTF-8). Coordonnées sur option seulement, fichier réservé à son demandeur et expiré au bout d'une heure.
- Automatisations : seules les actions `notify`, `send_email` et `add_tag` sont autorisées. Aucune ne produit d'événement métier, ce qui empêche les boucles. L'unicité est garantie par (règle, événement). La règle est relue à l'exécution : si elle est désactivée ou a changé de version, l'exécution est ignorée. Un candidat dont le traitement est limité (`restricted_at`) n'est jamais ciblé.
- Graphiques : `components/charts/bar-list.tsx` (série unique, token `chart-1`, tooltip au survol et au focus, vue tableau). Lire le skill dataviz avant d'ajouter un autre type de graphique.

## Copilot IA

- Module `apps/api/src/copilot/`. Le fournisseur est injecté via le token `AI_PROVIDER` (`SimulatedProvider` uniquement). Les modèles autorisés sont dans `APPROVED_MODELS` (`provider.ts`). Changer un prompt, c'est incrémenter sa version.
- Toute sortie passe par `gateway.ts` avant d'être stockée : schéma strict, refus des champs `score`/`rank`/`decision`…, citations retrouvées dans le texte extrait (sinon « ambigu » et vérification humaine), aucune inférence sur une caractéristique protégée. La catégorie est calculée côté serveur. Le texte envoyé au fournisseur est pseudonymisé (`pseudonymize`).
- Jamais de score, de rang ni de décision. « Non trouvé » ne veut pas dire « absent ». La couleur d'une catégorie reste neutre : elle décrit l'état du dossier, pas la personne.
- Une analyse est immuable une fois produite (trigger `freeze_ai_output`). La revue humaine est append-only (`ai_reviews`). Une analyse devient périmée (`staleReasons`) si la version de la grille, les documents ou le modèle changent : on ne la revoit plus, on la relance.
- L'analyse passe par l'outbox (`ai.screen`) en trois temps : préparation en transaction, appel au fournisseur hors transaction, stockage en transaction. Le texte des documents est extrait par `document.extract` et mis en cache par checksum (`document_texts`).
- La grille d'évaluation de l'offre est la source unique des critères (éléments attendus `evidence`, étape `stage`). Les anciennes grilles se lisent avec `normalizeCriterion()`.
- Un brouillon de refus n'existe qu'après un refus décidé dans le pipeline, avec un motif confirmé par une personne. « Compétence non démontrée » exige une évaluation d'entretien sur ce critère. L'approbation et l'envoi sont deux actions distinctes, et l'envoi exige un `Idempotency-Key`.
- Les événements d'audit sont préfixés `ai.` et portent les versions de modèle, de prompt et de grille, jamais le contenu.

## Connecteurs (Lot 4)

- Module `apps/api/src/integrations/`. Les fournisseurs passent par `ProviderRegistry` et les interfaces `CalendarProvider` et `ChatProvider` (`providers.ts`), en simulé uniquement. Le « monde extérieur » simulé vit dans `simulated_provider_records` (table système, inaccessible au rôle applicatif). Les erreurs fournisseur sont normalisées (`ProviderError`, codes dans `PROVIDER_ERROR_MESSAGES`).
- OAuth : état haché, à usage unique, lié à l'utilisateur et valable 10 minutes (`oauth_states`), avec PKCE S256 et une URL de retour exacte. Les droits sont ceux de `PROVIDER_INFO` (chacun avec sa justification). S'il en manque un, la connexion est refusée et révoquée. Les jetons sont toujours chiffrés par `TokenCipher` (AES-256-GCM, `INTEGRATIONS_KEY`, rotation via `INTEGRATIONS_KEY_PREVIOUS`) et jamais renvoyés au front.
- Tout appel fournisseur passe par `ConnectionsService.withAccess()` : rafraîchissement, une seule nouvelle tentative après `invalid_token`, et en cas d'autorisation perdue, statut `expired` avec audit et notification. `{ probe: true }` pour les lectures (listes d'agendas et de canaux) qui ne doivent pas effacer un état d'erreur.
- Synchronisation d'agenda : outbox (`event.interview_*` → `calendar.sync`, `calendar.backfill`), plan en transaction, appels hors transaction, puis enregistrement. Une ligne `calendar_syncs` par (entretien, participant), clé d'idempotence `talentflow-<interviewId>-<userId>`, reprise avec backoff (5 essais), et réconciliation par le scheduler. L'entretien de l'ATS reste la référence : un échec n'annule jamais rien. Un participant synchronisé ne reçoit plus le `.ics`.
- Minimisation : un événement d'agenda contient le type d'entretien, l'offre et un lien, jamais le nom du candidat. Un message Slack contient seulement l'offre et un lien authentifié, vérifié par `assertMinimal()`. Les plages occupées sont exposées sans titre.
- Webhooks entrants : `@Public()` et `@SkipCsrf()`, signature HMAC sur le corps brut (`rawBody`), tolérance de 5 minutes, déduplication dans `webhook_receipts`, et statut qui ne revient jamais en arrière.

## Offres d'embauche et clôture (Lot 5)

- Module `apps/api/src/offers/`. Une proposition (`offers`) est créée uniquement sur une candidature active à l'étape « Offre », avec une seule proposition en cours par candidature (index `offers_open_uq`). Statuts : draft → pending_approval → approved → sent → accepted | declined, plus withdrawn et expired.
- Rémunération : `offers.read` réservé à l'Admin, au Recruteur et au Hiring Manager **responsable** de l'offre (pas aux membres de l'équipe), sinon 404. Jamais de montant dans l'audit ni dans les notifications.
- Les conditions vivent dans `offer_versions` (append-only, trigger `forbid_mutation_except_erasure`). Toute modification crée une version et son PDF (`buildOfferPdf`, sans la note interne). Après validation ou envoi, la proposition repasse en brouillon.
- Validation : Hiring Manager de l'offre ou Admin, jamais l'auteur de la proposition ni celui de la version courante (`NOT_APPROVER`).
- L'issue passe par `PipelineService.transitionInTx(..., { fromOffer: true })` dans la même transaction : acceptée → « Embauché·e », refusée → « Retirée » (`DECLINE_TO_WITHDRAWAL`). Hors de ce chemin, une proposition en cours bloque les passages vers une étape terminale (`OFFER_IN_PROGRESS`). L'expiration est une tâche du scheduler (`OffersService.expire`) qui ne touche pas la candidature.
- Clôture : `POST /v1/jobs/:id/close` exige une décision par candidature active (`DECISIONS_REQUIRED`), `confirm: true` et aucune proposition en cours (`OFFERS_IN_PROGRESS`). Les emails passent par `EmailsService.queueFromTemplate`. La réouverture (`/reopen`, motif obligatoire) remet l'offre en « Suspendue ».
- Anonymisation : propositions, versions, historique et PDF sont supprimés.

## UI

- Les tokens sont dans `apps/web/src/app/globals.css` (`@theme`). Pas de couleur hors tokens.
- Identité visuelle : `docs/brand/BRAND-GUIDELINES.md`, la source de vérité. Il n'y a que trois couleurs de marque : `ink` #111426, `lavender` #9AA8FF et `offwhite` #F7F6F2. Les échelles `brand-*` en sont des mélanges, choisis pour le contraste AA. La lavande n'est jamais une couleur de texte sur fond clair. Rôles : `primary` pour les actions principales, `canvas` pour le fond, et `inverse-*` pour les surfaces sombres (barre latérale, panneau de connexion), à marquer avec la classe `surface-inverse` pour le focus lavande.
- Logos : uniquement via `<Logo>` (`components/layout/logo.tsx`), qui reproduit à l'identique les SVG de `public/brand/`. `pnpm --filter @talentflow/web test` vérifie leur conformité. Utiliser `tone="dark"` sur fond sombre et `variant="mark"` sous 24 px de haut ou pour les emplacements compacts. Le favicon est le symbole. Ne jamais redessiner le logo, le recolorer, lui ajouter un effet ni créer une variante absente du pack (par exemple, pas de « stacked » blanc).
- Les composants de base sont dans `src/components/ui/` (Button, Field, Dialog, ActionMenu, MultiSelect…). Ceux du métier sont dans `src/components/recruiting/` : le mapping statut → couleur est centralisé dans `status.tsx`. Un statut est toujours écrit en texte, la couleur n'est qu'un renfort. Les états empty, loading (skeleton) et error sont obligatoires.
- Accessibilité WCAG 2.2 AA : labels persistants, `aria-describedby` sur les erreurs, focus sur le premier champ invalide, et une alternative clavier à tout drag-and-drop.
- Textes de l'interface en français, avec un ton neutre et non jugeant (PRD §3.1).

## Tests

- `pnpm test` recrée `talentflow_test`, puis les fichiers s'exécutent séquentiellement.
- Utiliser `createTestContext()`, `createWorkspace()` et `addMember()` de `apps/api/test/helpers.ts`. Les emails sont capturés par `FakeMailer` et traités avec `ctx.flushOutbox()`.
- Chaque nouvelle route doit avoir : un test nominal, des tests négatifs par rôle (403) et un test d'accès croisé entre tenants (404).
