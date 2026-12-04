import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { setupPostgres } from 'test/db/postgres-harness';
import { createAccessibilityStatement, createUser, createWebsite } from 'test/factories';
import { AccessibilityStatementRepository } from './accessibility-statement.repository';
import { AccessibilityStatementService } from './accessibility-statement.service';
import { AccessibilityStatement } from './entities/accessibility-statement.entity';
import { State } from './state';

describe('Accessibility statements (Postgres)', () => {
  const db = setupPostgres();

  beforeEach(() => db.dataSource.query('TRUNCATE websites CASCADE'));

  const service = () =>
    new AccessibilityStatementService(
      new AccessibilityStatementRepository(
        db.dataSource.getRepository(AccessibilityStatement),
        {} as never,
        new ConfigService(),
      ),
    );
  const repo = () => db.dataSource.getRepository(AccessibilityStatement);
  const newWebsite = async (data: { title?: string; deletedAt?: Date } = {}) =>
    (await createWebsite(db.dataSource, data)).id;
  const newStatement = async (data: Partial<AccessibilityStatement> = {}) =>
    (
      await createAccessibilityStatement(db.dataSource, {
        websiteId: data.websiteId ?? (await newWebsite()),
        ...data,
      })
    ).id;
  const list = (query: object = {}) => service().getAll({} as never, query as never);
  const ids = async (query: object = {}) => (await list(query)).data.map((s) => s.id);

  const dto = (websiteId: number, data: object = {}) => ({
    websiteId: String(websiteId),
    conformance: 'conformant',
    evidence: 'Report',
    seal: 'gold',
    statementDate: new Date('2025-03-01T00:00:00Z'),
    ...data,
  });
  const upsert = (websiteId: number, data?: object, userId?: number) =>
    (service().upsertStatement as (...args: unknown[]) => Promise<AccessibilityStatement>).call(
      service(),
      dto(websiteId, data),
      userId,
    );

  describe('findById and deleteById', () => {
    it('reads and removes only that statement', async () => {
      const id = await newStatement();
      const kept = await newStatement();

      expect(await service().findById(id)).toMatchObject({ id });
      await service().deleteById(id);

      await expect(service().findById(id)).rejects.toThrow(NotFoundException);
      expect(await ids()).toEqual([kept]);
    });

    // BUG: Swagger documents 404, but deleting an unknown statement succeeds
    it.failing('throws NotFound when deleting an unknown statement', async () => {
      await expect(service().deleteById(999999)).rejects.toThrow(NotFoundException);
    });
  });

  describe('listing', () => {
    it('paginates', async () => {
      for (let i = 0; i < 3; i++) await newStatement();

      const result = await list({ pagination: { page: 2, limit: 2 } });

      expect(result.data).toHaveLength(1);
      expect(result.meta).toMatchObject({ totalItems: 3, totalPages: 2 });
    });

    it('filters by id, ids, website, website title and date', async () => {
      const websiteId = await newWebsite({ title: 'Home' });
      const statementDate = new Date('2024-05-05T00:00:00Z');
      const id = await newStatement({ websiteId, statementDate });
      await newStatement({ statementDate: new Date('2023-01-01T00:00:00Z') });

      for (const filters of [
        { id },
        { ids: [id] },
        { websiteId },
        { websiteTitle: 'Home' },
        { statementDate },
      ]) {
        expect(await ids({ filters })).toEqual([id]);
      }
    });

    // BUG: these filters are accepted by the API and silently ignored
    it.failing.each([
      ['conformance', 'non conformant'],
      ['seal', 'bronze'],
      ['state', State.possibleStatement],
    ])('filters by %s', async (field, value) => {
      await newStatement({ state: State.completeStatement });
      const id = await newStatement({ [field]: value });

      expect(await ids({ filters: { [field]: value } })).toEqual([id]);
    });

    // BUG: YEAR() does not exist in Postgres
    it.failing('filters by the year of the statement', async () => {
      const id = await newStatement({ statementDate: new Date('2024-05-05T00:00:00Z') });
      await newStatement({ statementDate: new Date('2023-05-05T00:00:00Z') });

      expect(await ids({ filters: { year: 2024 } })).toEqual([id]);
    });

    // BUG: LIKE is applied to a timestamp, which Postgres refuses
    it.failing('searches by a term', async () => {
      await newStatement();

      await expect(list({ filters: { searchTerm: '2024' } })).resolves.toBeDefined();
    });

    // BUG: the DTO sends `sorts`, the repository reads `sortings`
    it.failing('sorts by the requested field', async () => {
      const older = await newStatement({ statementDate: new Date('2023-01-01T00:00:00Z') });
      const newer = await newStatement({ statementDate: new Date('2024-01-01T00:00:00Z') });

      expect(await ids({ sorts: { statementDate: 'DESC' } })).toEqual([newer, older]);
      expect(await ids({ sorts: { statementDate: 'ASC' } })).toEqual([older, newer]);
    });

    // BUG: statements of soft-deleted websites are still listed
    it.failing('leaves out the statements of soft-deleted websites', async () => {
      await newStatement({ websiteId: await newWebsite({ deletedAt: new Date() }) });

      expect(await ids()).toEqual([]);
    });

    // BUG: the entity is returned as is, with the hash and the author columns
    it.failing('does not expose internal columns', async () => {
      await newStatement();

      const [row] = JSON.parse(JSON.stringify((await list()).data));

      expect(row).not.toHaveProperty('hash');
      expect(row).not.toHaveProperty('createdById');
      expect(row).not.toHaveProperty('updatedById');
    });
  });

  describe('upsert', () => {
    it('keeps one statement per website, updating it', async () => {
      const websiteId = await newWebsite();

      const { id } = await upsert(websiteId);
      await upsert(websiteId, { seal: 'bronze' });

      expect(await repo().find()).toMatchObject([
        { id, websiteId, seal: 'bronze', state: State.completeStatement },
      ]);
    });

    // BUG: createdById and updatedById are never filled
    it.failing('records who created and who updated it', async () => {
      const websiteId = await newWebsite();
      const { id: author } = await createUser(db.dataSource);
      const { id: editor } = await createUser(db.dataSource);

      await upsert(websiteId, {}, author);
      await upsert(websiteId, { seal: 'bronze' }, editor);

      expect(await repo().findOneBy({ websiteId })).toMatchObject({
        createdById: author,
        updatedById: editor,
      });
    });

    // BUG: the website is not checked, the foreign key fails instead
    it.failing('throws NotFound for an unknown website', async () => {
      await expect(upsert(999999)).rejects.toThrow(NotFoundException);
    });

    // BUG: a soft-deleted website still receives statements
    it.failing('rejects a soft-deleted website', async () => {
      const websiteId = await newWebsite({ deletedAt: new Date() });

      await expect(upsert(websiteId)).rejects.toThrow(NotFoundException);
    });
  });
});
