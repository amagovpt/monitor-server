import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { Outbox } from 'src/core/outbox/outbox.entity';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { Page } from 'src/domains/inventory/page/page.entity';
import { setupPostgres } from 'test/db/postgres-harness';
import {
  AMS,
  buildAuthenticatedUser,
  createEvaluation,
  createEvaluationContext,
  createPage,
  createUser,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { QuarterReportService } from './cron/evaluation.cron';
import { Evaluation } from './entities/evaluation.entity';
import { EvaluationsQuarterClosure } from './entities/evaluations-quarter.entity';
import { EvaluationRepository } from './evaluation.repository';
import { EvaluationService } from './evaluation.service';

describe('Evaluations: reading, upload and removal (Postgres)', () => {
  const db = setupPostgres();
  const logger = { setContext() {}, log: jest.fn(), error: jest.fn(), warn() {}, debug() {} };

  let admin: AuthenticatedUser;
  let monitor: AuthenticatedUser;
  let websiteId: number;
  let pageId: number;

  beforeAll(async () => {
    const user = await createUser(db.dataSource);
    admin = buildAuthenticatedUser(user, RoleSlug.ADMIN, AMS);
    monitor = buildAuthenticatedUser(user, RoleSlug.MONITOR, MONITOR);
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await db.dataSource.query(
      'TRUNCATE websites, outbox, quarterly_evaluations_closure RESTART IDENTITY CASCADE',
    );
    websiteId = (await createWebsite(db.dataSource)).id;
    pageId = (await createPage(db.dataSource, { websiteId })).id;
  });

  const outboxService = new OutboxService();
  const service = (outbox: OutboxService = outboxService) =>
    new EvaluationService(
      new EvaluationRepository(
        db.dataSource.getRepository(Evaluation),
        logger as never,
        new ConfigService(),
        {
          mainTable: { table: 'evaluations', alias: 'evaluation', pk: 'id', fk: 'evaluation_id' },
          contextTable: {
            table: 'evaluation_contexts',
            alias: 'evaluation_context',
            pk: 'id',
            fk: 'evaluation_id',
          },
          hasHelperTable: false,
        },
        outbox,
      ),
      db.dataSource.getRepository(Page),
      {} as never,
      logger as never,
      {} as never,
    );

  const newEvaluation = async (data: Partial<Evaluation> = {}, contextId = AMS) => {
    const { id } = await createEvaluation(db.dataSource, {
      pageId,
      evaluationDate: new Date('2025-03-01T00:00:00Z'),
      ...data,
    });
    await createEvaluationContext(db.dataSource, { evaluationId: id, contextId });
    return id;
  };
  const list = (query: object = {}, user = admin) =>
    service().getEvaluations(websiteId, pageId, { user }, query as never);
  const ids = async (query: object = {}, user = admin) =>
    (await list(query, user)).data.map((e) => e.id);
  const getOne = (id: number, user = admin) =>
    service().getEvaluationById(websiteId, pageId, id, { user });
  const exists = async (id: number) =>
    (await db.dataSource.getRepository(Evaluation).countBy({ id })) === 1;
  /** The removal is not awaited by the repository, so wait for its effect. */
  const eventually = async (condition: () => Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await condition()); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await condition()).toBe(true);
  };

  describe('listing', () => {
    it('lists only the evaluations of the context of the user', async () => {
      const ams = await newEvaluation({}, AMS);
      const mon = await newEvaluation({}, MONITOR);

      expect(await ids()).toEqual([ams]);
      expect(await ids({}, monitor)).toEqual([mon]);
    });

    it('does not list the evaluations of a page under another website', async () => {
      await newEvaluation();
      websiteId = (await createWebsite(db.dataSource)).id;

      expect(await ids()).toEqual([]);
    });

    it('filters by score, sorts by score and paginates', async () => {
      const low = await newEvaluation({ score: '3.0' });
      const high = await newEvaluation({ score: '9.0' });

      expect(await ids({ filters: { score: '9.0' } })).toEqual([high]);
      expect(await ids({ sorts: { score: 'ASC' } })).toEqual([low, high]);
      expect(await ids({ sorts: { score: 'DESC' } })).toEqual([high, low]);
      const page = await list({ sorts: { score: 'ASC' }, pagination: { page: 2, limit: 1 } });
      expect(page.count).toBe(2);
      expect(page.data.map((e) => e.id)).toEqual([high]);
    });

    // BUG: these filters are accepted by the API and silently ignored
    it.failing.each([
      ['pageTitle', 'Home'],
      ['A', 7],
      ['AA', 7],
      ['AAA', 7],
      ['tagCount', 7],
    ])('filters by %s', async (field, value) => {
      await newEvaluation();
      const id = await newEvaluation({ [field]: value });

      expect(await ids({ filters: { [field]: value } })).toEqual([id]);
    });

    // BUG: these sorts are accepted by the API and silently ignored
    it.failing.each(['pageTitle', 'A', 'tagCount'])('sorts by %s', async (field) => {
      const [first, second] = field === 'pageTitle' ? ['a', 'b'] : [1, 2];
      const b = await newEvaluation({ [field]: second });
      const a = await newEvaluation({ [field]: first });

      expect(await ids({ sorts: { [field]: 'ASC' } })).toEqual([a, b]);
      expect(await ids({ sorts: { [field]: 'DESC' } })).toEqual([b, a]);
    });
  });

  describe('getEvaluationById', () => {
    it('returns the evaluation with a numeric score', async () => {
      const id = await newEvaluation({ score: '8.5' });

      expect(await getOne(id)).toMatchObject({ id, pageId, score: 8.5 });
    });

    it('throws NotFound outside the context of the user', async () => {
      const id = await newEvaluation({}, MONITOR);

      await expect(getOne(id)).rejects.toThrow(NotFoundException);
      expect(await getOne(id, monitor)).toMatchObject({ id });
    });
  });

  describe('external upload', () => {
    const payload = ({ score = '8,5', date = '2025-03-01T10:00:00Z' } = {}) =>
      ['u', 'x', '1@2@3', 'x', 'x', 'x', 'x', 'x', score, date].join(';');
    const upload = (data = payload(), page = pageId) =>
      service().saveExternalEvaluation(websiteId, page, data, { user: admin });
    const stored = () => db.dataSource.getRepository(Evaluation).find();

    it('stores the score, the criteria and the author', async () => {
      await upload();

      expect(await stored()).toMatchObject([
        { pageId, score: '8.5', A: 1, AA: 2, AAA: 3, createdById: admin.id },
      ]);
    });

    it('rejects a page of another website and a malformed payload', async () => {
      const other = (await createPage(db.dataSource, {})).id;

      await expect(upload(payload(), other)).rejects.toThrow(NotFoundException);
      await expect(upload('a;b')).rejects.toThrow(BadRequestException);

      expect(await stored()).toEqual([]);
    });

    // BUG: no context is stored, so the uploaded evaluation is never visible
    it.failing('is listed afterwards', async () => {
      await upload();

      expect(await ids()).toHaveLength(1);
    });

    // BUG: the date and the score are not validated, the database error comes through
    it.failing.each([
      ['date', { date: 'yesterday' }],
      ['score', { score: 'high' }],
    ])('rejects an invalid %s', async (_field, data) => {
      await expect(upload(payload(data))).rejects.toThrow(BadRequestException);
    });

    // BUG: a removed page still receives evaluations
    it.failing('rejects a soft-deleted page', async () => {
      await db.dataSource.query('UPDATE pages SET deleted_at = CURRENT_TIMESTAMP');

      await expect(upload()).rejects.toThrow(NotFoundException);
    });
  });

  describe('removal', () => {
    const remove = (id: number, user = admin, outbox?: OutboxService) =>
      service(outbox).deleteEvaluation(websiteId, pageId, id, { user });
    const removeFrozen = (id: number) =>
      service().deleteFrozenEvaluation(websiteId, pageId, id, { user: admin });

    it('removes that evaluation and queues the cleanup of its data', async () => {
      const id = await newEvaluation();
      const kept = await newEvaluation();

      await remove(id);

      await eventually(async () => !(await exists(id)));
      expect(await exists(kept)).toBe(true);
      expect(await db.dataSource.getRepository(Outbox).find()).toMatchObject([
        { payload: { resourceId: id, websiteId, pageId } },
      ]);
    });

    it('does not remove an evaluation of another context', async () => {
      const id = await newEvaluation({}, MONITOR);

      await expect(remove(id)).rejects.toThrow(NotFoundException);

      expect(await exists(id)).toBe(true);
    });

    it('keeps frozen and unfrozen removals apart', async () => {
      const frozen = await newEvaluation({ frozenAt: new Date() });
      const open = await newEvaluation();

      await expect(remove(frozen)).rejects.toThrow(BadRequestException);
      await expect(removeFrozen(open)).rejects.toThrow(BadRequestException);
      await removeFrozen(frozen);

      await eventually(async () => !(await exists(frozen)));
      expect(await exists(open)).toBe(true);
    });

    it('only resolves once the removal is done', async () => {
      const id = await newEvaluation();
      let release: (() => void) | undefined;
      const slowOutbox = {
        putInOutbox: () => new Promise<void>((resolve) => (release = resolve)),
      } as unknown as OutboxService;
      let resolved = false;

      const removal = remove(id, admin, slowOutbox).then(() => (resolved = true));
      await eventually(async () => release !== undefined);
      const resolvedEarly = resolved;
      release!();
      await removal;
      await eventually(async () => !(await exists(id)));

      expect(resolvedEarly).toBe(false);
    });
  });

  describe('quarterly closure', () => {
    // Only the date is faked, on a day the cron runs
    beforeEach(() =>
      jest.useFakeTimers({
        now: new Date('2026-04-01T00:00:00Z'),
        doNotFake: [
          'nextTick',
          'setImmediate',
          'clearImmediate',
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'queueMicrotask',
          'hrtime',
          'performance',
        ],
      }),
    );
    afterEach(() => jest.useRealTimers());

    const runCron = () =>
      new QuarterReportService(
        logger as never,
        outboxService,
        db.dataSource.getRepository(EvaluationsQuarterClosure),
      ).handleQuarterlyCron();

    it('registers the closure of the quarter that ended and queues its report', async () => {
      await runCron();

      const [closure] = await db.dataSource.getRepository(EvaluationsQuarterClosure).find();
      expect(closure).toMatchObject({ quarter: 1, evaluationsProcessed: 0, status: 'PENDING' });
      expect(await db.dataSource.getRepository(Outbox).find()).toMatchObject([
        { payload: { action: 'EVALUATION_UPDATED', evaluationQuarterId: closure.id } },
      ]);
    });
  });
});
