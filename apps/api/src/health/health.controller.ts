import { Controller, Get } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Public } from '../auth/decorators';
import { DbService } from '../db/db.service';

@Controller('health')
@Public()
export class HealthController {
  constructor(private readonly db: DbService) {}

  @Get()
  async check() {
    await this.db.system.execute(sql`SELECT 1`);
    return { status: 'ok' };
  }
}
