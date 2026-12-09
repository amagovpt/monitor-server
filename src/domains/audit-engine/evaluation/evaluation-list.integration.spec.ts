import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { setupPostgres } from 'test/db/postgres-harness';
import {
  AMS,
  buildAuthenticatedUser,
  createEvaluation,
  createEvaluationContext,
  createPage,
  createUser,
} from 'test/factories';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { EvaluationQueryDTO } from './dto/request/evaluation-request.dto';
import { EvaluationDTO } from './dto/response/evaluation.dto';
import { Evaluation } from './entities/evaluation.entity';
import { EvaluationRepository } from './evaluation.repository';
import { EvaluationService } from './evaluation.service';

/** The evaluation history of a page, with the query as the API receives it. */
describe('Evaluation list (Postgres)', () => {
  const db = setupPostgres();
  const logger = { setContext() {}, log() {}, error() {}, warn() {}, debug() {} };
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
    transformOptions: { enableImplicitConversion: true },
  });

  let websiteId: number;
  let pageId: number;
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    await db.dataSource.query('TRUNCATE websites CASCADE');
    const page = await createPage(db.dataSource);
    ({ websiteId, id: pageId } = page);

    const rows: [string, Partial<Evaluation>][] = [
      ['old', { pageTitle: 'Home page', score: '5.0', A: 1, AA: 2, AAA: 3, tagCount: 10 }],
      ['mid', { pageTitle: '100% Acessível', score: '9.0', A: 3, AA: 1, AAA: 2, tagCount: 30 }],
      ['new', { pageTitle: 'Contactos_gerais', score: '7.0', A: 2, AA: 3, AAA: 1, tagCount: 20 }],
      ['unfinished', {}],
    ];
    for (const [index, [name, data]] of rows.entries()) {
      const { id } = await createEvaluation(db.dataSource, {
        ...data,
        pageId,
        createdAt: new Date(Date.UTC(2025, index, 1)),
      });
      await createEvaluationContext(db.dataSource, { evaluationId: id, contextId: AMS });
      ids[name] = id;
    }
  });

  const newRepository = () =>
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
      {} as never,
    );

  async function list(
    query: object,
    pagination?: EvaluationQueryDTO['pagination'],
  ): Promise<{ names: string[]; count: number }> {
    const user = buildAuthenticatedUser(await createUser(db.dataSource), RoleSlug.ADMIN, AMS);
    const dto: EvaluationQueryDTO = await pipe.transform(query, {
      type: 'query',
      metatype: EvaluationQueryDTO,
    });
    const repository = newRepository();

    const { data, count } = await repository.getManyEvaluations(websiteId, pageId, {
      filters: dto.filters,
      sortings: dto.sorts,
      // Not through the pipe: validating the limit needs the application container
      pagination: pagination!,
      contexts: [],
      securityContext: { user },
    });
    const nameOf = (id: number) => Object.keys(ids).find((name) => ids[name] === id)!;
    return { names: data.map((e) => nameOf(e.id)), count };
  }

  it.each([
    [{ A: '3' }, ['mid']],
    [{ AA: '3' }, ['new']],
    [{ AAA: '3' }, ['old']],
    [{ tagCount: '20' }, ['new']],
    [{ score: '9' }, ['mid']],
    [{ pageTitle: 'HOME' }, ['old']],
    [{ pageTitle: 'acess' }, ['mid']],
    [{ pageTitle: '%' }, ['mid']],
    [{ pageTitle: '_' }, ['new']],
    [{ pageTitle: 'nothing' }, []],
    [{ A: '1', tagCount: '30' }, []],
  ])('filters by %j', async (filters, expected) => {
    expect(await list({ filters })).toEqual({ names: expected, count: expected.length });
  });

  // Ascending order of the values; "unfinished" has none
  it.each([
    ['score', ['old', 'new', 'mid']],
    ['A', ['old', 'new', 'mid']],
    ['AA', ['mid', 'old', 'new']],
    ['AAA', ['new', 'mid', 'old']],
    ['tagCount', ['old', 'new', 'mid']],
    ['pageTitle', ['mid', 'new', 'old']],
  ])('sorts by %s, with empty values last', async (field, ascending) => {
    expect((await list({ sorts: { [field]: 'asc' } })).names).toEqual([...ascending, 'unfinished']);
    expect((await list({ sorts: { [field]: 'DESC' } })).names).toEqual([
      ...[...ascending].reverse(),
      'unfinished',
    ]);
  });

  it('lists the newest first by default', async () => {
    expect((await list({})).names).toEqual(['unfinished', 'new', 'mid', 'old']);
  });

  it('never repeats nor skips rows with the same value across pages', async () => {
    const seen: string[] = [];
    for (const page of [1, 2, 3, 4]) {
      const result = await list({ sorts: { pageId: 'ASC' } }, { page, limit: 1 });
      seen.push(...result.names);
    }

    expect(seen).toEqual(['unfinished', 'new', 'mid', 'old']);
  });

  it.each([{ score: 'abc' }, { A: 'abc' }, { tagCount: '1.5' }])(
    'refuses the filter %j',
    async (filters) => {
      await expect(list({ filters })).rejects.toThrow('Bad Request');
    },
  );

  describe('what the service gives', () => {
    const service = () =>
      new EvaluationService(
        newRepository(),
        {} as never,
        {} as never,
        logger as never,
        {} as never,
      );
    const listed = async (pagination?: EvaluationQueryDTO['pagination']) => {
      const user = buildAuthenticatedUser(await createUser(db.dataSource), RoleSlug.ADMIN, AMS);
      return service().getEvaluations(websiteId, pageId, { user }, {
        pagination,
        contexts: [],
      } as never);
    };
    const DTO_FIELDS = [
      'id',
      'pageId',
      'pageTitle',
      'score',
      'A',
      'AA',
      'AAA',
      'tagCount',
      'status',
      'evaluationDate',
      'frozenAt',
      'createdAt',
      'updatedAt',
      'createdById',
    ].sort();

    it('gives each item as an EvaluationDTO, with only its fields', async () => {
      const { data } = await listed();

      expect(data).toHaveLength(4);
      for (const item of data) {
        expect(item).toBeInstanceOf(EvaluationDTO);
        expect(Object.keys(item).sort()).toEqual(DTO_FIELDS);
      }
    });

    it('does not give the page the evaluation belongs to, nor who created or changed it', async () => {
      const { data } = await listed();

      for (const item of data) {
        for (const field of ['page', 'createdBy', 'updatedBy', 'updatedById']) {
          expect(item).not.toHaveProperty(field);
        }
      }
    });

    it('gives the score as a number, or null when the page was not evaluated', async () => {
      const { data } = await listed();

      // newest first: unfinished, new, mid, old
      expect(data.map((item) => item.score)).toEqual([null, 7, 9, 5]);
    });

    it('gives the other values of the evaluation as stored', async () => {
      const { data } = await listed();

      expect(data[3]).toMatchObject({
        id: ids.old,
        pageId,
        pageTitle: 'Home page',
        A: 1,
        AA: 2,
        AAA: 3,
        tagCount: 10,
        status: 'STAGED',
        frozenAt: null,
      });
    });

    it('counts all the matches, not only the requested page', async () => {
      const result = await listed({ page: 1, limit: 2 });

      expect(result.data).toHaveLength(2);
      expect(result.count).toBe(4);
    });

    it('gives an empty list, and zero, for a page without evaluations', async () => {
      const other = await createPage(db.dataSource);
      const user = buildAuthenticatedUser(await createUser(db.dataSource), RoleSlug.ADMIN, AMS);

      const result = await service().getEvaluations(other.websiteId, other.id, { user }, {
        contexts: [],
      } as never);

      expect(result).toEqual({ data: [], count: 0 });
    });
  });
});
