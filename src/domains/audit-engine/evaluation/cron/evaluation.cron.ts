import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { EvaluationsQuarterClosure } from '../entities/evaluations-quarter.entity';
import { Repository } from 'typeorm';
import { ResourceTypes } from '../queue/payload.types';
import { ACTION_REGISTRY } from '../registry/registry.keys';
import { GlobalEvaluationInitiationStrategy } from '../strategies/initiation/global-evaluation-initiation.strategy';

/** The quarter that ended before the one of the given date, in Lisbon. */
function closedQuarter(date: Date): number {
  const month = Number(
    date.toLocaleString('en-US', { timeZone: 'Europe/Lisbon', month: 'numeric' }),
  );
  return Math.floor((month - 1) / 3) || 4;
}

@Injectable()
export class QuarterReportService {
  constructor(
    private readonly logger: Logger,
    private readonly outboxService: OutboxService,
    @InjectRepository(EvaluationsQuarterClosure)
    private readonly evaluationsQuarterClosureRepository: Repository<EvaluationsQuarterClosure>,
  ) {}

  // 02:00, so that the last evaluations of the quarter already reached ClickHouse
  @Cron('0 2 1 1,4,7,10 *', {
    name: 'quarterly-report',
    timeZone: 'Europe/Lisbon',
  })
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

/** The global evaluation of the AMS pages, two and a half weeks before the quarter ends. */
@Injectable()
export class QuarterlyEvaluationService {
  constructor(
    private readonly logger: Logger,
    private readonly globalEvaluation: GlobalEvaluationInitiationStrategy,
  ) {}

  // 14 March, June, September and December: what is left of the quarter is the time
  // users have to choose, by removing, which evaluations are kept
  @Cron('0 2 14 3,6,9,12 *', {
    name: 'quarterly-evaluation',
    timeZone: 'Europe/Lisbon',
  })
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
