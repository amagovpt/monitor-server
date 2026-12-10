import { ForbiddenException } from '@nestjs/common';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { Evaluation } from 'src/domains/audit-engine/evaluation/entities/evaluation.entity';
import { AMS, createWebsite, MONITOR, OBSERVATORY } from 'test/factories';
import { setupPageHarness } from 'test/harnesses/page.test-harness';

describe('Pages: removal (Postgres)', () => {
  const h = setupPageHarness();
  const { newPage, pageRow, contextsOf } = h;

  let monitor: AuthenticatedUser;
  let admin: AuthenticatedUser;
  let own: number;
  let other: number;

  beforeAll(async () => {
    monitor = await h.actor(RoleSlug.MONITOR, MONITOR);
    admin = await h.actor(RoleSlug.ADMIN, AMS);
  });

  beforeEach(async () => {
    own = (await createWebsite(h.dataSource)).id;
    other = (await createWebsite(h.dataSource)).id;
  });

  /** Asserts that the page still exists, active and with the given contexts. */
  const expectUntouched = async (pageId: number, contextIds = [MONITOR]) => {
    expect(await pageRow(pageId)).toMatchObject({ deleted_at: null, updated_by_id: null });
    expect(await contextsOf(pageId)).toEqual(contextIds);
  };

  describe('handlePageRemoval (admin bulk removal)', () => {
    it('removes pages of any website from the AMS context', async () => {
      const purged = await newPage(own, { contexts: [AMS] });
      const softDeleted = await newPage(other, { contexts: [AMS], evaluated: true });
      const detached = await newPage(other, { contexts: [AMS, MONITOR] });

      await h.service.handlePageRemoval([purged, softDeleted, detached], { user: admin });

      expect(await pageRow(purged)).toBeUndefined();
      expect((await pageRow(softDeleted))?.deleted_at).toBeInstanceOf(Date);
      expect(await contextsOf(detached)).toEqual([MONITOR]);
    });
  });

  describe('handleWebsitePageRemoval', () => {
    const remove = (pageIds: number[], user = monitor) =>
      h.service.handleWebsitePageRemoval(own, pageIds, { user });

    it('requires can_manage on the website, even for the AMS manager', async () => {
      h.fga.filterAuthorizedIds.mockResolvedValue([]);
      const page = await newPage(own, { contexts: [AMS] });

      await expect(remove([page], admin)).rejects.toThrow(ForbiddenException);

      expect(h.fga.filterAuthorizedIds).toHaveBeenCalledWith(
        `user:${admin.id}`,
        'website',
        [own],
        ['can_manage'],
      );
      await expectUntouched(page, [AMS]);
    });

    it('removes the pages from the AMS context for an admin', async () => {
      const page = await newPage(own, { contexts: [AMS] });

      await remove([page], admin);

      expect(await pageRow(page)).toBeUndefined();
    });

    it('only removes the requested pages', async () => {
      const requested = await newPage(own);
      const kept = await newPage(own);

      await remove([requested]);

      expect(await pageRow(requested)).toBeUndefined();
      await expectUntouched(kept);
    });

    it('ignores the ids of pages from other websites', async () => {
      const mine = await newPage(own);
      const foreign = await newPage(other);

      await remove([mine, foreign]);

      expect(await pageRow(mine)).toBeUndefined();
      await expectUntouched(foreign);
    });

    it('does nothing when every id is foreign or unknown', async () => {
      const foreign = await newPage(other);

      await remove([foreign, 999999]);

      await expectUntouched(foreign);
    });

    it('only detaches the context of the user when the page has other contexts', async () => {
      const page = await newPage(own, { contexts: [AMS, MONITOR, OBSERVATORY] });

      await remove([page]);

      expect(await contextsOf(page)).toEqual([AMS, OBSERVATORY]);
      expect(await pageRow(page)).toMatchObject({ deleted_at: null });
    });

    it('soft deletes an orphaned page that has evaluations', async () => {
      const page = await newPage(own, { evaluated: true });

      await remove([page]);

      const row = await pageRow(page);
      expect(row?.deleted_at).toBeInstanceOf(Date);
      expect(row?.updated_by_id).toBe(monitor.id);
      expect(await contextsOf(page)).toEqual([]);
      expect(await h.dataSource.getRepository(Evaluation).countBy({ pageId: page })).toBe(1);
    });

    it('does not touch a page outside the context of the user', async () => {
      const page = await newPage(own, { contexts: [AMS] });

      await remove([page]);

      await expectUntouched(page, [AMS]);
    });

    it('does not touch an already soft deleted page', async () => {
      const deletedAt = new Date('2025-01-01T00:00:00.000Z');
      const page = await newPage(own, { deletedAt });

      await remove([page]);

      expect((await pageRow(page))?.deleted_at).toEqual(deletedAt);
      expect(await contextsOf(page)).toEqual([MONITOR]);
    });

    it('handles a mixed batch, including repeated ids', async () => {
      const purged = await newPage(own);
      const softDeleted = await newPage(own, { evaluated: true });
      const detached = await newPage(own, { contexts: [AMS, MONITOR] });

      await remove([purged, purged, softDeleted, detached]);

      expect(await pageRow(purged)).toBeUndefined();
      expect((await pageRow(softDeleted))?.deleted_at).toBeInstanceOf(Date);
      expect(await contextsOf(detached)).toEqual([AMS]);
    });
  });
});
