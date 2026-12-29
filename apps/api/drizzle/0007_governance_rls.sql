-- Lot 3 : droits applicatifs, RLS, journaux append-only et effacement RGPD.

GRANT SELECT, INSERT, UPDATE ON exports, notifications, automation_rules, automation_runs, reminder_settings,
  scorecard_reminders, privacy_settings, retention_tasks, privacy_requests TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON privacy_notices, privacy_request_events TO talentflow_app;
--> statement-breakpoint
-- Effacement RGPD : suppression des documents et vidage des textes libres des journaux.
GRANT DELETE ON candidate_documents TO talentflow_app;
--> statement-breakpoint
GRANT UPDATE (comment) ON application_stage_history TO talentflow_app;
--> statement-breakpoint
GRANT UPDATE (reason) ON interview_events, scorecard_events TO talentflow_app;
--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'exports', 'notifications', 'automation_rules', 'automation_runs', 'reminder_settings', 'scorecard_reminders',
    'privacy_notices', 'privacy_settings', 'retention_tasks', 'privacy_requests', 'privacy_request_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint

CREATE TRIGGER privacy_notices_append_only BEFORE UPDATE OR DELETE ON privacy_notices
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER privacy_request_events_append_only BEFORE UPDATE OR DELETE ON privacy_request_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint

-- Les journaux restent append-only. Seule exception : une transaction d'effacement
-- RGPD (SET LOCAL talentflow.erasure = 'on', posé par AnonymizationService) peut
-- vider des textes libres. Les GRANT par colonne limitent ce qui est modifiable.
-- Jamais de DELETE, et jamais d'exception pour audit_events.
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN
    IF TG_OP = 'UPDATE' AND TG_TABLE_NAME <> 'audit_events'
       AND current_setting('talentflow.erasure', true) = 'on' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END $$;
--> statement-breakpoint

CREATE INDEX candidates_archived_idx ON candidates (tenant_id) WHERE archived_at IS NOT NULL;
