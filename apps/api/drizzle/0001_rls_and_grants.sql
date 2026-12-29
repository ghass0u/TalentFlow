-- Isolation multi-tenant (PRD §1.6, §5.3).
-- La connexion applicative (talentflow_app) n'est pas propriétaire des tables :
-- la RLS s'applique toujours à elle. Le tenant courant est fixé par transaction via
--   SELECT set_config('app.tenant_id', '<uuid>', true)
-- Sans tenant fixé, aucune ligne n'est visible.

CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
--> statement-breakpoint

-- ─── Droits du rôle applicatif ───────────────────────────────────────────────
GRANT USAGE ON SCHEMA public TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, UPDATE ON tenants TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON memberships TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON invitations TO talentflow_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_events TO talentflow_app;
--> statement-breakpoint
GRANT INSERT ON outbox_events TO talentflow_app;
--> statement-breakpoint
-- users : lecture seule des membres du tenant courant (colonnes non sensibles).
GRANT SELECT (id, email, name, status) ON users TO talentflow_app;
--> statement-breakpoint
-- sessions, signup_requests : aucun accès applicatif (connexion système uniquement).
REVOKE ALL ON sessions, signup_requests FROM talentflow_app;
--> statement-breakpoint

-- ─── Politiques RLS ──────────────────────────────────────────────────────────
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON tenants
  USING (id = app_current_tenant())
  WITH CHECK (id = app_current_tenant());
--> statement-breakpoint

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON memberships
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON invitations
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_events
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_insert ON outbox_events FOR INSERT
  WITH CHECK (tenant_id = app_current_tenant());
--> statement-breakpoint

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY member_of_current_tenant ON users FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.user_id = users.id AND m.tenant_id = app_current_tenant()
  ));
--> statement-breakpoint

-- ─── Journal d'audit immuable ────────────────────────────────────────────────
-- Bloque UPDATE / DELETE pour tout le monde, propriétaire compris.
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;
--> statement-breakpoint
CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
