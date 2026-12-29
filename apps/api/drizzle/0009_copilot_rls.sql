-- Copilot IA : droits applicatifs, RLS, immuabilité des sorties et des journaux de revue.

GRANT SELECT, INSERT, UPDATE, DELETE ON ai_settings, document_texts, ai_analysis_runs, interview_guides, rejection_drafts TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON ai_reviews, interview_guide_versions TO talentflow_app;
--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ai_settings', 'document_texts', 'ai_analysis_runs', 'ai_reviews', 'interview_guides', 'interview_guide_versions', 'rejection_drafts'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint

-- Revues humaines et versions de guide : append-only. Seul un effacement RGPD
-- (SET LOCAL talentflow.erasure = 'on') peut les supprimer, jamais les modifier.
CREATE OR REPLACE FUNCTION forbid_mutation_except_erasure() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN
    IF TG_OP = 'DELETE' AND current_setting('talentflow.erasure', true) = 'on' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END $$;
--> statement-breakpoint
CREATE TRIGGER ai_reviews_append_only BEFORE UPDATE OR DELETE ON ai_reviews
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation_except_erasure();
--> statement-breakpoint
CREATE TRIGGER interview_guide_versions_append_only BEFORE UPDATE OR DELETE ON interview_guide_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation_except_erasure();
--> statement-breakpoint

-- Une analyse est immuable une fois produite : seuls son statut de revue et ses horodatages évoluent.
CREATE OR REPLACE FUNCTION freeze_ai_output() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN
    IF OLD.output IS NOT NULL AND (NEW.output IS DISTINCT FROM OLD.output OR NEW.category IS DISTINCT FROM OLD.category
       OR NEW.criteria_version <> OLD.criteria_version OR NEW.model_version <> OLD.model_version) THEN
      RAISE EXCEPTION 'ai_analysis_runs output is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END $$;
--> statement-breakpoint
CREATE TRIGGER ai_analysis_runs_frozen BEFORE UPDATE ON ai_analysis_runs
  FOR EACH ROW EXECUTE FUNCTION freeze_ai_output();
