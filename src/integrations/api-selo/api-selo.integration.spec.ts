import { AuditStatus } from 'src/common/enums/audit-status.enum';
import { StampLevel } from 'src/domains/compliance/stamp/enums/stamp-level.enum';
import { setupPostgres } from 'test/db/postgres-harness';
import {
  createDeclaration,
  createDirectory,
  createDirectoryTags,
  createInstitution,
  createStamp,
  createTag,
  createTagWebsite,
  createWebsite,
} from 'test/factories';
import { ApiSeloService } from './api-selo.service';

describe('ApiSeloService (Postgres)', () => {
  const db = setupPostgres();
  const stampDate = new Date('2025-02-01T00:00:00Z');
  const declarationDate = new Date('2025-03-01T00:00:00Z');

  /** A website that the API publishes: institution, directory, stamp and declaration. */
  beforeEach(async () => {
    await db.dataSource.query('TRUNCATE websites, directories, tags, institutions CASCADE');
    const { id: institutionId } = await createInstitution(db.dataSource);
    const { id: websiteId } = await createWebsite(db.dataSource, { institutionId });
    const { id: tagId } = await createTag(db.dataSource);
    await createTagWebsite(db.dataSource, { tagId, websiteId });
    const { id: directoryId } = await createDirectory(db.dataSource);
    await createDirectoryTags(db.dataSource, directoryId, [tagId]);
    await createStamp(db.dataSource, { websiteId, stamp: StampLevel.GOLD, stampDate });
    await createDeclaration(db.dataSource, {
      websiteId,
      declaration: AuditStatus.CONFORME,
      declarationDate,
    });
  });

  const publish = async () => (await new ApiSeloService(db.dataSource).getAllStamps())[0];

  it('publishes the dates of the stamp and of the declaration', async () => {
    const site = await publish();

    expect(new Date(site.data_selo)).toEqual(stampDate);
    expect(new Date(site.data_declaracao)).toEqual(declarationDate);
  });

  it.each([
    [StampLevel.NONE, 'Sem selo'],
    [StampLevel.BRONZE, 'Bronze'],
    [StampLevel.SILVER, 'Prata'],
    [StampLevel.GOLD, 'Ouro'],
  ])('publishes the stamp %s as "%s"', async (stamp, name) => {
    await db.dataSource.query('UPDATE website_stamps SET stamp = $1', [stamp]);

    expect((await publish()).selo).toBe(name);
  });

  it.each([
    [AuditStatus.NAO_CONFORME, 'Não conforme'],
    [AuditStatus.PARCIALMENTE_CONFORME, 'Parcialmente conforme'],
    [AuditStatus.CONFORME, 'Conforme'],
  ])('publishes the declaration %s as "%s"', async (status, name) => {
    await db.dataSource.query('UPDATE website_declarations SET status = $1', [status]);

    expect((await publish()).declaracao).toBe(name);
  });

  it('does not publish soft-deleted websites', async () => {
    await db.dataSource.query('UPDATE websites SET deleted_at = CURRENT_TIMESTAMP');

    expect(await new ApiSeloService(db.dataSource).getAllStamps()).toEqual([]);
  });
});
