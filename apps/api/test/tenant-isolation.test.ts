import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember, createTestContext, createWorkspace, type TestContext, type Workspace } from './helpers';

/**
 * Isolation multi-tenant (PRD §2.3, §5.3) : tests d'accès croisé sur chaque
 * endpoint, puis vérification directe de la RLS avec le rôle applicatif.
 */
let ctx: TestContext;
let a: Workspace;
let b: Workspace;
let memberOfA: Awaited<ReturnType<typeof addMember>>;

beforeAll(async () => {
  ctx = await createTestContext();
  a = await createWorkspace(ctx);
  b = await createWorkspace(ctx);
  memberOfA = await addMember(ctx, a, 'interviewer');
  await a.agent.post(`/v1/tenants/${a.tenantId}/invitations`, { email: 'pending-a@example.test', role: 'recruiter' });
});
afterAll(async () => {
  await ctx.close();
});

describe('API — accès croisé entre tenants', () => {
  it("l'Admin de B ne peut lister ni les membres ni les invitations de A (404, sans fuite)", async () => {
    const members = await b.agent.get(`/v1/tenants/${a.tenantId}/members`).expect(404);
    expect(members.body.error.code).toBe('NOT_FOUND');
    await b.agent.get(`/v1/tenants/${a.tenantId}/invitations`).expect(404);
    await b.agent.post(`/v1/tenants/${a.tenantId}/invitations`, { email: 'x@example.test', role: 'admin' }).expect(404);
  });

  it("l'Admin de B ne peut pas agir sur un membre de A, même via son propre tenant", async () => {
    // Identifiant valide d'un membre de A, passé dans l'URL du tenant B.
    await b.agent
      .patch(`/v1/tenants/${b.tenantId}/members/${memberOfA.membershipId}`, { role: 'admin' })
      .expect(404);
    await b.agent.post(`/v1/tenants/${b.tenantId}/members/${memberOfA.membershipId}/disable`).expect(404);
    await memberOfA.agent.get('/v1/me').expect(200);
  });

  it("l'Admin de B ne peut pas révoquer une invitation de A", async () => {
    const { rows } = await ctx.owner.query('SELECT id FROM invitations WHERE tenant_id = $1 LIMIT 1', [a.tenantId]);
    await b.agent.post(`/v1/tenants/${b.tenantId}/invitations/${rows[0].id}/revoke`).expect(404);
    await b.agent.post(`/v1/tenants/${b.tenantId}/invitations/${rows[0].id}/resend`).expect(404);
  });

  it("on ne peut pas basculer vers un tenant dont on n'est pas membre", async () => {
    await b.agent.post('/v1/auth/switch-tenant', { tenantId: a.tenantId }).expect(404);
    expect((await b.agent.get('/v1/me')).body.tenant.id).toBe(b.tenantId);
  });

  it('les paramètres retournés sont ceux du tenant de la session', async () => {
    const res = await b.agent.get('/v1/tenant').expect(200);
    expect(res.body.id).toBe(b.tenantId);
  });
});

describe('Base de données — RLS sur le rôle applicatif', () => {
  async function asTenant<T>(tenantId: string | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await ctx.appRole.connect();
    try {
      await client.query('BEGIN');
      if (tenantId) await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      return await fn(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it('sans tenant fixé, aucune ligne métier n’est visible', async () => {
    await asTenant(null, async (c) => {
      for (const table of ['tenants', 'memberships', 'invitations', 'audit_events', 'users']) {
        const { rowCount } = await c.query(`SELECT 1 FROM ${table}`);
        expect(rowCount, table).toBe(0);
      }
    });
  });

  it('avec le tenant A, seules les lignes de A sont visibles', async () => {
    await asTenant(a.tenantId, async (c) => {
      const tenants = await c.query('SELECT id FROM tenants');
      expect(tenants.rows.map((r) => r.id)).toEqual([a.tenantId]);
      const memberships = await c.query('SELECT DISTINCT tenant_id FROM memberships');
      expect(memberships.rows.map((r) => r.tenant_id)).toEqual([a.tenantId]);
      const users = await c.query('SELECT id FROM users');
      expect(users.rows.map((r) => r.id).sort()).toEqual([a.userId, memberOfA.userId].sort());
      const audit = await c.query('SELECT DISTINCT tenant_id FROM audit_events');
      expect(audit.rows.map((r) => r.tenant_id)).toEqual([a.tenantId]);
    });
  });

  it("une écriture visant le tenant B depuis le contexte A est rejetée", async () => {
    await asTenant(a.tenantId, async (c) => {
      await expect(
        c.query(
          `INSERT INTO audit_events (id, tenant_id, action, resource_type) VALUES (gen_random_uuid(), $1, 'x', 'y')`,
          [b.tenantId],
        ),
      ).rejects.toThrow(/row-level security/);
    });
    await asTenant(a.tenantId, async (c) => {
      const res = await c.query(`UPDATE memberships SET role = 'admin' WHERE tenant_id = $1`, [b.tenantId]);
      expect(res.rowCount).toBe(0);
    });
  });

  it('toute table portant tenant_id et accessible au rôle applicatif est protégée par RLS', async () => {
    const { rows } = await ctx.owner.query<{ table: string; rls: boolean; policies: number }>(`
      SELECT c.relname AS table, c.relrowsecurity AS rls,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      WHERE c.relkind = 'r' AND has_table_privilege('talentflow_app', c.oid, 'SELECT, INSERT, UPDATE, DELETE')`);
    expect(rows.length).toBeGreaterThan(20);
    const unprotected = rows.filter((r) => !r.rls || r.policies === 0).map((r) => r.table);
    expect(unprotected).toEqual([]);
  });

  it('le rôle applicatif n’a aucun accès aux sessions, inscriptions ni mots de passe', async () => {
    await asTenant(a.tenantId, async (c) => {
      await expect(c.query('SELECT 1 FROM sessions')).rejects.toThrow(/permission denied/);
    });
    await asTenant(a.tenantId, async (c) => {
      await expect(c.query('SELECT 1 FROM signup_requests')).rejects.toThrow(/permission denied/);
    });
    await asTenant(a.tenantId, async (c) => {
      await expect(c.query('SELECT password_hash FROM users')).rejects.toThrow(/permission denied/);
    });
    // Lot 4 : « monde extérieur » simulé (jetons, événements) et reçus de webhooks, hors tenant.
    for (const table of ['simulated_provider_records', 'webhook_receipts']) {
      await asTenant(a.tenantId, async (c) => {
        await expect(c.query(`SELECT 1 FROM ${table}`)).rejects.toThrow(/permission denied/);
      });
    }
  });
});

describe("Journal d'audit immuable", () => {
  it('refuse UPDATE et DELETE, y compris pour le propriétaire de la base', async () => {
    await expect(ctx.owner.query(`UPDATE audit_events SET action = 'falsifié' WHERE tenant_id = $1`, [a.tenantId])).rejects.toThrow(
      /append-only/,
    );
    await expect(ctx.owner.query('DELETE FROM audit_events WHERE tenant_id = $1', [a.tenantId])).rejects.toThrow(/append-only/);
    await expect(ctx.owner.query('TRUNCATE audit_events')).rejects.toThrow(/append-only/);
  });

  it('les journaux d’entretiens, d’évaluations et les versions de grilles sont append-only', async () => {
    // Triggers BEFORE UPDATE OR DELETE appelant forbid_mutation() (un trigger par ligne ne se déclenche pas sur une table vide).
    const { rows } = await ctx.owner.query<{ table: string }>(`
      SELECT DISTINCT c.relname AS table FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE p.proname = 'forbid_mutation' AND NOT t.tgisinternal
        AND (t.tgtype & 8) <> 0 AND (t.tgtype & 16) <> 0`);
    const protectedTables = rows.map((r) => r.table);
    for (const table of ['interview_events', 'scorecard_events', 'scorecard_templates', 'application_stage_history', 'audit_events', 'privacy_notices', 'privacy_request_events']) {
      expect(protectedTables, table).toContain(table);
    }
  });

  it('les revues et versions de guides du Copilot sont append-only, et une analyse produite est figée', async () => {
    const { rows } = await ctx.owner.query<{ table: string; fn: string }>(`
      SELECT c.relname AS table, p.proname AS fn FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE p.proname IN ('forbid_mutation_except_erasure', 'freeze_ai_output') AND NOT t.tgisinternal`);
    const has = (table: string, fn: string) => rows.some((r) => r.table === table && r.fn === fn);
    expect(has('ai_reviews', 'forbid_mutation_except_erasure')).toBe(true);
    expect(has('interview_guide_versions', 'forbid_mutation_except_erasure')).toBe(true);
    expect(has('ai_analysis_runs', 'freeze_ai_output')).toBe(true);
  });
});

describe('Outbox', () => {
  it('efface jetons et adresses du payload une fois le message traité', async () => {
    await ctx.flushOutbox();
    const { rows } = await ctx.owner.query(`SELECT payload FROM outbox_events WHERE processed_at IS NOT NULL`);
    expect(rows.length).toBeGreaterThan(0);
    for (const { payload } of rows) {
      expect(payload).not.toHaveProperty('token');
      expect(payload).not.toHaveProperty('to');
    }
  });
});
