import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import Joi from 'joi';

import { quarterlyConfigSchema } from 'src/core/config-app/quarterly.config';
import { QuarterlyEvaluationService, QuarterReportService } from './evaluation.cron';

/** The configuration as the application sees it: validated, with the defaults applied. */
function configure(env: Record<string, string>) {
  const { value, error } = Joi.object(quarterlyConfigSchema).validate(env);
  if (error) throw error;
  return new ConfigService(value);
}

describe('Quarterly scheduled tasks', () => {
  const logger = { log: jest.fn(), error: jest.fn() };
  let scheduler: SchedulerRegistry;
  let tasks: (QuarterReportService | QuarterlyEvaluationService)[] = [];

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-07T12:00:00Z') });
    scheduler = new SchedulerRegistry();
  });

  afterEach(async () => {
    await Promise.all(tasks.map((task) => task.onModuleDestroy()));
    jest.useRealTimers();
  });

  /** Starts both tasks and returns the next run of each scheduled one. */
  function start(env: Record<string, string> = {}) {
    const config = configure(env);
    tasks = [
      new QuarterlyEvaluationService(logger as never, {} as never, config, scheduler),
      new QuarterReportService(logger as never, {} as never, {} as never, config, scheduler),
    ];
    tasks.forEach((task) => task.onModuleInit());

    return Object.fromEntries(
      [...scheduler.getCronJobs()].map(([name, job]) => [name, job.nextDate().toISO()]),
    );
  }

  it('schedules nothing by default', () => {
    expect(start()).toEqual({});
  });

  it.each(['false', ''])('schedules nothing with the flags set to "%s"', (value) => {
    expect(
      start({ QUARTERLY_EVALUATION_ENABLED: value, QUARTERLY_CLOSURE_ENABLED: value }),
    ).toEqual({});
  });

  it('schedules only the global evaluation with its flag, on the 14th', () => {
    expect(start({ QUARTERLY_EVALUATION_ENABLED: 'true' })).toEqual({
      'quarterly-evaluation': '2026-12-14T02:00:00.000+00:00',
    });
  });

  it('schedules only the closure with its flag, on the first day of the quarter', () => {
    expect(start({ QUARTERLY_CLOSURE_ENABLED: 'true' })).toEqual({
      'quarterly-report': '2027-01-01T02:00:00.000+00:00',
    });
  });

  it('runs the global evaluation when configured, in Lisbon time', () => {
    expect(
      start({ QUARTERLY_EVALUATION_ENABLED: 'true', QUARTERLY_EVALUATION_CRON: '30 3 10 6 *' }),
    ).toEqual({ 'quarterly-evaluation': '2027-06-10T03:30:00.000+01:00' });
  });

  it('refuses an invalid expression or flag', () => {
    expect(() => configure({ QUARTERLY_EVALUATION_CRON: 'every quarter' })).toThrow();
    expect(() => configure({ QUARTERLY_CLOSURE_ENABLED: 'yes please' })).toThrow();
  });
});
