import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Environnement de test : base dédiée, outbox traitée manuellement, limite de débit relevée.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://talentflow_app:talentflow_app@localhost:5432/talentflow_test';
process.env.DATABASE_OWNER_URL = 'postgres://talentflow_owner:talentflow_owner@localhost:5432/talentflow_test';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.OUTBOX_POLLING = 'off';
process.env.SCHEDULER = 'off';
process.env.AUTH_RATE_LIMIT_PER_MINUTE = '10000';
process.env.STORAGE_DIR = join(tmpdir(), 'talentflow-test-storage');
