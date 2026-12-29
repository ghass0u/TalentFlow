-- Lot 2 : droits applicatifs, RLS et journaux append-only.

GRANT SELECT, INSERT, UPDATE ON interviews, scorecard_submissions, comments, email_templates, communications TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON job_team_members, interview_participants TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON scorecard_templates, scorecard_events, interview_events TO talentflow_app;
--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'job_team_members', 'scorecard_templates', 'interviews', 'interview_participants',
    'scorecard_submissions', 'scorecard_events', 'interview_events', 'comments',
    'email_templates', 'communications'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint

-- Versions de grilles et journaux : jamais modifiés ni supprimés (correction = nouvel évènement).
CREATE TRIGGER scorecard_templates_append_only BEFORE UPDATE OR DELETE ON scorecard_templates
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER scorecard_events_append_only BEFORE UPDATE OR DELETE ON scorecard_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER interview_events_append_only BEFORE UPDATE OR DELETE ON interview_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint

-- Une fin d'entretien postérieure au début (US-07.1).
ALTER TABLE interviews ADD CONSTRAINT interviews_end_after_start CHECK (end_at > start_at);
