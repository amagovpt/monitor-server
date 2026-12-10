import { NotFoundException } from '@nestjs/common';

import { AuditStatus } from 'src/common/enums/audit-status.enum';
import { setupPostgres } from 'test/db/postgres-harness';
import { createUser, createWebsite } from 'test/factories';
import { WebsiteDeclaration } from './declaration.entity';
import { WebsiteDeclarationService } from './declaration.service';

describe('Website declaration (Postgres)', () => {
  const db = setupPostgres();
  const first = new Date('2025-01-10T00:00:00Z');
  const second = new Date('2025-06-20T00:00:00Z');
  let service: WebsiteDeclarationService;
  let websiteId: number;
  let author: number;
  let editor: number;

  beforeEach(async () => {
    await db.dataSource.query('TRUNCATE websites, users CASCADE');
    service = new WebsiteDeclarationService(db.dataSource.getRepository(WebsiteDeclaration));
    websiteId = (await createWebsite(db.dataSource)).id;
    author = (await createUser(db.dataSource)).id;
    editor = (await createUser(db.dataSource)).id;
  });

  const find = (id = websiteId) =>
    db.dataSource.getRepository(WebsiteDeclaration).findOneBy({ websiteId: id });
  const count = () => db.dataSource.getRepository(WebsiteDeclaration).count();
  const create = (id = websiteId) =>
    service.upsertDeclaration(id, AuditStatus.CONFORME, first, author);
  const update = () =>
    service.upsertDeclaration(websiteId, AuditStatus.PARCIALMENTE_CONFORME, second, editor);

  it('returns null for a website without declaration', async () => {
    expect(await service.getDeclarationByWebsiteId(websiteId)).toBeNull();
  });

  it('returns the declaration of that website only', async () => {
    const other = (await createWebsite(db.dataSource)).id;
    await create();
    await create(other);

    expect(await service.getDeclarationByWebsiteId(websiteId)).toMatchObject({ websiteId });
  });

  describe('first upsert', () => {
    it('creates the record with its author and date', async () => {
      await create();

      expect(await find()).toMatchObject({
        createdById: author,
        updatedById: null,
        declarationDate: first,
      });
      // The audit column is the moment of the insert, not the given date
      expect((await find())!.createdAt).not.toEqual(first);
      expect(await count()).toBe(1);
    });

    it('stores the given value', async () => {
      await create();

      expect((await find())!.declaration).toBe(AuditStatus.CONFORME);
    });
  });

  describe('following upserts', () => {
    beforeEach(async () => {
      await create();
    });

    it('changes the value of the same record, keeping who created it', async () => {
      await update();

      expect(await find()).toMatchObject({
        declaration: AuditStatus.PARCIALMENTE_CONFORME,
        createdById: author,
        declarationDate: second,
      });
      expect(await count()).toBe(1);
    });

    it('keeps the audit dates apart from the given date', async () => {
      const before = (await find())!;

      await update();

      const after = (await find())!;
      expect(after.createdAt).toEqual(before.createdAt);
      expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      expect(after.updatedAt).not.toEqual(second);
    });

    it('records who updated it', async () => {
      await update();

      expect((await find())!.updatedById).toBe(editor);
    });
  });

  describe('unknown or removed website', () => {
    it('stores nothing for an unknown website', async () => {
      await expect(create(999999)).rejects.toThrow();

      expect(await count()).toBe(0);
    });

    it('does not read from an unknown or soft-deleted website', async () => {
      const removed = await createWebsite(db.dataSource, { deletedAt: new Date() });

      await expect(service.getDeclarationByWebsiteId(999999)).rejects.toThrow(NotFoundException);
      await expect(service.getDeclarationByWebsiteId(removed.id)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws NotFound for an unknown website', async () => {
      await expect(create(999999)).rejects.toThrow(NotFoundException);
    });

    it('rejects a soft-deleted website', async () => {
      const removed = await createWebsite(db.dataSource, { deletedAt: new Date() });

      await expect(create(removed.id)).rejects.toThrow(NotFoundException);
      expect(await count()).toBe(0);
    });
  });
});
