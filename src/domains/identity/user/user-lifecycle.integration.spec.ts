import { NotFoundException } from '@nestjs/common';

import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { TeamMembersService } from 'src/domains/allocations/relations/team-members/team-members.service';
import { AUTHORIZATION_ACTION } from 'src/core/authorization/registry/registry.keys';
import { UserWebsite } from 'src/domains/allocations/relations/user-websites/user-websites.entity';
import { UserWebsitesService } from 'src/domains/allocations/relations/user-websites/user-websites.service';
import { TeamMembers } from 'src/domains/allocations/relations/team-members/team-members.entity';
import { findPageContextIds, findWebsiteContextIds } from 'test/db/queries';
import {
  createDirectory,
  createPage,
  createPageContext,
  createTeam,
  createTeamMember,
  createTeamWebsite,
  createUserWebsite,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { User } from './user.entity';
import { setupUserHarness } from 'test/harnesses/user.test-harness';

/** Removal and recovery: what a user leaves behind in other domains. */
describe('Users: removal (Postgres)', () => {
  const h = setupUserHarness();
  let actor: number;

  beforeEach(async () => {
    actor = (await h.newUser({ role: RoleSlug.ADMIN })).id;
  });

  /** A website in MONITOR, with a page, assigned to the user. */
  async function assignedWebsite(userId: number) {
    const { id: websiteId } = await createWebsite(h.dataSource);
    const { id: pageId } = await createPage(h.dataSource, { websiteId });
    await createPageContext(h.dataSource, { pageId, contextId: MONITOR });
    await createUserWebsite(h.dataSource, { userId, websiteId });
    return { websiteId, pageId };
  }

  const contexts = async ({ websiteId, pageId }: { websiteId: number; pageId: number }) => ({
    website: await findWebsiteContextIds(h.dataSource, websiteId),
    page: await findPageContextIds(h.dataSource, pageId),
  });
  const inMonitor = { website: [MONITOR], page: [MONITOR] };
  const outOfMonitor = { website: [], page: [] };

  describe('delete', () => {
    it('soft deletes the user, recording who did it', async () => {
      const { id } = await h.newUser({ username: 'kept' });

      await h.service.delete(id, actor);

      expect(await h.findUser(id)).toMatchObject({
        username: 'kept',
        deletedAt: expect.any(Date),
        deletedById: actor,
      });
      await expect(h.service.findById(id)).rejects.toThrow(NotFoundException);
    });

    it('removes its website and team assignments', async () => {
      const { id } = await h.newUser();
      await assignedWebsite(id);
      const team = await createTeam(h.dataSource);
      await createTeamMember(h.dataSource, { teamId: team.id, userId: id });

      await h.service.delete(id, actor);

      expect(await h.dataSource.getRepository(UserWebsite).count()).toBe(0);
      expect(await h.dataSource.query('SELECT * FROM team_member')).toEqual([]);
    });

    it('takes out of MONITOR the websites that nobody else uses', async () => {
      const { id } = await h.newUser();
      const website = await assignedWebsite(id);

      await h.service.delete(id, actor);

      expect(await contexts(website)).toEqual(outOfMonitor);
    });

    it('keeps in MONITOR a website assigned to another user', async () => {
      const { id } = await h.newUser();
      const other = await h.newUser();
      const website = await assignedWebsite(id);
      await createUserWebsite(h.dataSource, { userId: other.id, websiteId: website.websiteId });

      await h.service.delete(id, actor);

      expect(await contexts(website)).toEqual(inMonitor);
    });

    it('keeps in MONITOR a website assigned to a team', async () => {
      const { id } = await h.newUser();
      const website = await assignedWebsite(id);
      const team = await createTeam(h.dataSource);
      await createTeamWebsite(h.dataSource, { teamId: team.id, websiteId: website.websiteId });

      await h.service.delete(id, actor);

      expect(await contexts(website)).toEqual(inMonitor);
    });

    it('queues the removal of the authorizations', async () => {
      const { id } = await h.newUser();

      await h.service.delete(id, actor);

      expect(await h.events()).toEqual([
        { action: AUTHORIZATION_ACTION.USER_DELETE, resourceType: 'user', resourceId: id },
      ]);
    });

    it('undoes everything when the event cannot be queued', async () => {
      const { id } = await h.newUser();
      const website = await assignedWebsite(id);
      jest.spyOn(h.outbox, 'putInOutbox').mockRejectedValue(new Error('outbox down'));

      await expect(h.service.delete(id, actor)).rejects.toThrow('outbox down');

      expect(await h.findUser(id)).not.toBeNull();
      expect(await h.dataSource.getRepository(UserWebsite).count()).toBe(1);
      expect(await contexts(website)).toEqual(inMonitor);
    });

    it('throws NotFound for an unknown user', async () => {
      await expect(h.service.delete(999999, actor)).rejects.toThrow(NotFoundException);

      expect(await h.events()).toEqual([]);
    });

    it('deletes a user who has created records', async () => {
      const { id } = await h.newUser({ role: RoleSlug.ADMIN });
      await createDirectory(h.dataSource, { createdById: id });

      await h.service.delete(id, actor);
    });

    it('throws NotFound for a user already deleted', async () => {
      const { id } = await h.newUser();
      await h.service.delete(id, actor);

      await expect(h.service.delete(id, actor)).rejects.toThrow(NotFoundException);
    });
  });

  describe('assignment while the user is being deleted', () => {
    /** Runs `assign` while a removal holds the user row, then commits the removal. */
    async function duringRemoval(userId: number, assign: () => Promise<unknown>) {
      const removal = h.dataSource.createQueryRunner();
      await removal.connect();
      await removal.startTransaction();
      try {
        await removal.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
        const outcome = assign().then(
          () => 'resolved',
          (e: Error) => e.constructor.name,
        );
        await waitForBlockedQuery();
        await removal.manager.update(User, { id: userId }, { deletedAt: new Date() });
        await removal.commitTransaction();
        return await outcome;
      } finally {
        if (removal.isTransactionActive) await removal.rollbackTransaction();
        await removal.release();
      }
    }

    async function waitForBlockedQuery() {
      for (let attempt = 0; attempt < 100; attempt++) {
        const [{ count }] = await h.dataSource.query(
          "SELECT COUNT(*)::int AS count FROM pg_stat_activity WHERE wait_event_type = 'Lock'",
        );
        if (count > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('The assignment did not wait for the removal');
    }

    it('does not give a website to the user', async () => {
      const { id } = await h.newUser();
      const website = await createWebsite(h.dataSource);
      const service = new UserWebsitesService(h.dataSource.getRepository(UserWebsite), h.outbox);

      const outcome = await duringRemoval(id, () =>
        service.updateUserWebsites(id, [website.id], []),
      );

      expect(outcome).toBe('NotFoundException');
      expect(await h.dataSource.getRepository(UserWebsite).count()).toBe(0);
    });

    it('does not add the user to a team', async () => {
      const { id } = await h.newUser();
      const team = await createTeam(h.dataSource);
      const service = new TeamMembersService(h.dataSource.getRepository(TeamMembers), h.outbox);

      await duringRemoval(id, () => service.updateTeamMembers(team.id, [id], []));

      expect(await h.dataSource.getRepository(TeamMembers).count()).toBe(0);
    });
  });

  describe('restoreUser', () => {
    it('recovers a deleted user and authorizes it again', async () => {
      const { id, uniqueHash } = await h.newUser({ role: RoleSlug.MONITOR });
      await h.service.delete(id, actor);

      await h.service.restoreUser(id, actor);

      const stored = (await h.findUser(id))!;
      expect(stored).toMatchObject({ deletedAt: null, deletedById: null, updatedById: actor });
      expect(stored.uniqueHash).not.toBe(uniqueHash);
      expect((await h.events()).at(-1)).toMatchObject({
        action: AUTHORIZATION_ACTION.USER_CREATE,
        userId: id,
        role: RoleSlug.MONITOR,
        permission: 'viewer',
      });
    });

    it('does not give back the websites', async () => {
      const { id } = await h.newUser();
      const website = await assignedWebsite(id);
      await h.service.delete(id, actor);

      await h.service.restoreUser(id, actor);

      expect(await h.dataSource.getRepository(UserWebsite).count()).toBe(0);
      expect(await contexts(website)).toEqual(outOfMonitor);
    });

    it('throws NotFound for an unknown or active user', async () => {
      const { id } = await h.newUser();

      await expect(h.service.restoreUser(id, actor)).rejects.toThrow(NotFoundException);
      await expect(h.service.restoreUser(999999, actor)).rejects.toThrow(NotFoundException);
      expect(await h.events()).toEqual([]);
    });
  });
});
