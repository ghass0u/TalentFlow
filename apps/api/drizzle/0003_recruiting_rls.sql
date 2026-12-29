-- Lot 1 : RLS, droits applicatifs, historique append-only, recherche et sources par défaut.

-- ─── Droits du rôle applicatif ───────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE ON jobs, job_stages, sources, candidates, candidate_documents, tags, applications, candidate_privacy_records TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON candidate_tags TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON application_stage_history, idempotency_keys TO talentflow_app;
--> statement-breakpoint

-- ─── Politiques RLS (même règle pour toutes les tables métier) ───────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'jobs', 'job_stages', 'sources', 'candidates', 'candidate_documents', 'tags',
    'candidate_tags', 'applications', 'application_stage_history',
    'candidate_privacy_records', 'idempotency_keys'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint

-- ─── Historique immuable ─────────────────────────────────────────────────────
CREATE TRIGGER stage_history_append_only
  BEFORE UPDATE OR DELETE ON application_stage_history
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint

-- ─── Recherche insensible aux accents (PostgreSQL trigram, PRD §5.1) ─────────
-- unaccent() n'est pas IMMUTABLE : wrapper requis pour l'indexation.
CREATE OR REPLACE FUNCTION tf_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tf_candidate_search(first_name text, last_name text, email text, headline text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT lower(public.tf_unaccent(concat_ws(' ', first_name, last_name, email, headline))) $$;
--> statement-breakpoint
CREATE INDEX candidates_search_trgm_idx ON candidates
  USING gin (public.tf_candidate_search(first_name, last_name, email::text, headline) gin_trgm_ops);
--> statement-breakpoint

-- ─── Sources par défaut pour les tenants existants ───────────────────────────
INSERT INTO sources (id, tenant_id, key, name, category)
SELECT gen_random_uuid(), t.id, s.key, s.name, s.category
FROM tenants t
CROSS JOIN (VALUES
  ('careers_page', 'Page carrière', 'inbound'),
  ('manual', 'Ajout manuel', 'manual'),
  ('referral', 'Cooptation', 'referral'),
  ('linkedin', 'LinkedIn (saisie manuelle)', 'sourcing'),
  ('job_board', 'Job board', 'inbound'),
  ('event', 'Événement / école', 'sourcing'),
  ('unknown', 'Inconnue', 'unknown')
) AS s(key, name, category)
ON CONFLICT DO NOTHING;
