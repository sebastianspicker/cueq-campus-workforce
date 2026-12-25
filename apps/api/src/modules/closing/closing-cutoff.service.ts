/** Schedules automatic progression of eligible monthly closing periods. */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { assertClosingSettings } from './closing-config.js';
import { ClosingDomainService } from './closing-domain.service.js';

/**
 * Best-effort hourly trigger that advances eligible closing periods into review.
 * The domain service owns the idempotent transition and cutoff policy.
 */
@Injectable()
export class ClosingCutoffService implements OnModuleInit {
  private readonly logger = new Logger(ClosingCutoffService.name);

  constructor(
    @Inject(ClosingDomainService) private readonly closingService: ClosingDomainService,
  ) {}

  onModuleInit() {
    assertClosingSettings();
  }

  @Cron(CronExpression.EVERY_HOUR)
  async runHourlyCutoff() {
    try {
      const result = await this.closingService.runClosingCutoff(new Date());
      if (result.transitioned > 0) {
        this.logger.log(`Transitioned ${result.transitioned} closing period(s) to REVIEW.`);
      }
    } catch (error) {
      this.logger.error(
        `Hourly closing cutoff failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
