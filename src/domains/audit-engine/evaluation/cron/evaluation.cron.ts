import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { DEFAULT_QUARTERLY_EVALUATION_CRON } from 'src/core/config-app/quarterly.config';
import { InjectRepository } from '@nestjs/typeorm';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { EvaluationsQuarterClosure } from '../entities/evaluations-quarter.entity';
import { Repository } from 'typeorm';
import { ResourceTypes } from '../queue/payload.types';
import { ACTION_REGISTRY } from '../registry/registry.keys';
import { GlobalEvaluationInitiationStrategy } from '../strategies/initiation/global-evaluation-initiation.strategy';

// 02:00, so that the last evaluations of the quarter already reached ClickHouse.
// Fixed: what the closure keeps depends on the quarter it runs in.
const CLOSURE_CRON = '0 2 1 1,4,7,10 *';

/**
 * A task scheduled at start-up only if its flag is on. Registered here rather than with
 * `@Cron`, which is read before the configuration is loaded.
 */
abstract class QuarterlyTask implements OnModuleInit, OnModuleDestroy {
  private job?: CronJob;

  constructor(
    protected readonly logger: Logger,
    protected readonly config: ConfigService,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  protected abstract readonly name: string;
  protected abstract readonly enabledBy: string;
  protected abstract expression(): string;
  abstract handleQuarterlyCron(): Promise<void>;

  onModuleInit(): void {
    if (String(this.config.get(this.enabledBy)) !== 'true') {
      this.logger.log(`${this.name} disabled (${this.enabledBy} is not true)`);
      return;
    }

    this.job = CronJob.from({
      cronTime: this.expression(),
      timeZone: 'Europe/Lisbon',
      onTick: () => this.handleQuarterlyCron(),
    });
    this.scheduler.addCronJob(this.name, this.job);
    this.job.start();
    this.logger.log(`${this.name} enabled, next run: ${this.job.nextDate().toISO()}`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.job?.stop();
  }
}

/** The quarter that ended before the one of the given date, in Lisbon. */
function closedQuarter(date: Date): number {
  const month = Number(
    date.toLocaleString('en-US', { timeZone: 'Europe/Lisbon', month: 'numeric' }),
  );
  return Math.floor((month - 1) / 3) || 4;
}

@Injectable()
export class QuarterReportService extends QuarterlyTask {
  protected readonly name = 'quarterly-report';
  protected readonly enabledBy = 'QUARTERLY_CLOSURE_ENABLED';

  constructor(
    logger: Logger,
    private readonly outboxService: OutboxService,
    @InjectRepository(EvaluationsQuarterClosure)
    private readonly evaluationsQuarterClosureRepository: Repository<EvaluationsQuarterClosure>,
    config: ConfigService,
    scheduler: SchedulerRegistry,
  ) {
    super(logger, config, scheduler);
  }

  protected expression(): string {
    return CLOSURE_CRON;
  }

  async handleQuarterlyCron() {
    this.logger.log('A iniciar a execução da tarefa trimestral...');

    try {
      await this.evaluationsQuarterClosureRepository.manager.transaction(async (manager) => {
        // `create` keeps the defaults of the class, such as the PENDING status
        const savedEntity = await manager.save(
          manager.create(EvaluationsQuarterClosure, {
            quarter: closedQuarter(new Date()),
            evaluationsProcessed: 0,
          }),
        );
        await this.outboxService.putInOutbox(manager, {
          aggregateType: ResourceTypes.EVALUATION,
          aggregateId: 0,
          eventType: 'evaluation',
          payload: {
            resourceType: ResourceTypes.EVALUATION,
            resourceId: 0,
            evaluationQuarterId: savedEntity.id,
            action: ACTION_REGISTRY.EVALUATION_REPORT,
          },
        });
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`Erro ao Registar tarefa trimestral: ${message}`, stack);
    }
  }
}

/**
 * The global evaluation of the AMS pages, by default two and a half weeks before the
 * quarter ends: what is left of it is the time users have to choose, by removing, which
 * evaluations are kept.
 */
@Injectable()
export class QuarterlyEvaluationService extends QuarterlyTask {
  protected readonly name = 'quarterly-evaluation';
  protected readonly enabledBy = 'QUARTERLY_EVALUATION_ENABLED';

  constructor(
    logger: Logger,
    private readonly globalEvaluation: GlobalEvaluationInitiationStrategy,
    config: ConfigService,
    scheduler: SchedulerRegistry,
  ) {
    super(logger, config, scheduler);
  }

  protected expression(): string {
    return this.config.get<string>('QUARTERLY_EVALUATION_CRON', DEFAULT_QUARTERLY_EVALUATION_CRON);
  }

  async handleQuarterlyCron() {
    this.logger.log('A iniciar a avaliação global trimestral...');

    try {
      await this.globalEvaluation.dispatchAmsEvaluation();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`Erro na avaliação global trimestral: ${message}`, stack);
    }
  }
}
