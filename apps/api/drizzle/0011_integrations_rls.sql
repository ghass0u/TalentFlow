-- Connecteurs (Lot 4) : droits applicatifs et RLS. Les tables système
-- (webhook_receipts, simulated_provider_records) restent réservées au propriétaire.

GRANT SELECT, INSERT, UPDATE, DELETE ON integration_connections, oauth_states, calendar_syncs, slack_deliveries TO talentflow_app;
--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integration_connections', 'oauth_states', 'calendar_syncs', 'slack_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint

-- Diffusion suivie (stratégie LinkedIn compatible) : source dédiée aux liens LinkedIn.
INSERT INTO sources (id, tenant_id, key, name, category)
SELECT gen_random_uuid(), t.id, 'linkedin_post', 'LinkedIn (lien de diffusion)', 'inbound'
FROM tenants t
WHERE NOT EXISTS (SELECT 1 FROM sources s WHERE s.tenant_id = t.id AND s.key = 'linkedin_post');
