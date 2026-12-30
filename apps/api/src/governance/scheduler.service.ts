import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { ExportsService } from './exports.service';
import { RemindersService } from './reminders.service';
import { RetentionService } from './retention.service';
import { CalendarSyncService } from '../integrations/calendar-sync.service';
import { OffersService } from '../offers/offers.service';
import { SlackService } from '../integrations/slack.service';

const TICK_MS = 60_000;
const RETENTION_EVERY_MS = 24 * 3_600_000;
const SCHEDULER_LOCK = 4_242_001;

/**
 * Planificateur interne : rappels d'évaluation et nettoyage des exports chaque
 * minute, traitement de conservation une fois par jour. Un verrou consultatif
 * garantit qu'une seule instance exécute un passage à la fois.
 */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Scheduler');
  private timer?: NodeJS.Timeout;
  private lastRetention = 0;

  constructor(
    private readonly db: DbService,
    private readonly reminders: RemindersService,
    private readonly exports: ExportsService,
    private readonly retention: RetentionService,
    private readonly calendar: CalendarSyncService,
    private readonly slack: SlackService,
    private readonly offers: OffersService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    if (this.config.SCHEDULER === 'on') this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now = new Date()): Promise<void> {
    try {
      await this.db.withAdvisoryLock(SCHEDULER_LOCK, async () => {
        await this.reminders.run(now);
        await this.exports.purgeExpired(now);
        await this.calendar.reconcile(now);
        await this.slack.runScheduled(now);
        await this.offers.expire(now);
        if (now.getTime() - this.lastRetention >= RETENTION_EVERY_MS) {
          await this.retention.runAll(now);
          this.lastRetention = now.getTime();
        }
      });
    } catch (err) {
      this.logger.error('Échec d’une tâche planifiée', err instanceof Error ? err.stack : String(err));
    }
  }
}
