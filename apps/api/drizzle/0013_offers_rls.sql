-- Offres d'embauche (Lot 5) : droits applicatifs, RLS et journaux append-only.

GRANT SELECT, INSERT, UPDATE, DELETE ON offers, offer_versions, offer_events TO talentflow_app;
--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['offers', 'offer_versions', 'offer_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint

-- Une version de conditions ne change jamais : en changer exige une nouvelle version.
-- Seul un effacement RGPD (SET LOCAL talentflow.erasure = 'on') peut les supprimer.
CREATE TRIGGER offer_versions_append_only BEFORE UPDATE OR DELETE ON offer_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation_except_erasure();
--> statement-breakpoint
CREATE TRIGGER offer_events_append_only BEFORE UPDATE OR DELETE ON offer_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation_except_erasure();
