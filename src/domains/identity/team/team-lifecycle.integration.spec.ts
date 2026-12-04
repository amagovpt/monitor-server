import { ConflictException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AuthenticatedUser } from 'src/core/authentication/interfaces/types';
import { AUTHORIZATION_ACTION } from 'src/core/authorization/registry/registry.keys';
import { TeamMembers } from 'src/domains/allocations/relations/team-members/team-members.entity';
import { TeamWebsites } from 'src/domains/allocations/relations/team-websites/team-websites.entity';
import { dbErrorResponse } from 'test/db/filter-response';
import { findPageContextIds, findWebsiteContextIds } from 'test/db/queries';
import {
  createPage,
  createPageContext,
  createTeam,
  createTeamMember,
  createTeamWebsite,
  createUser,
  createUserWebsite,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { setupTeamHarness } from 'test/harnesses/team.test-harness';
import { Website } from '../../inventory/website/website.entity';
import { User } from '../user/user.entity';
import { CreateTeamDTO } from './dto/create-team.dto';
import { UpdateTeamDTO } from './dto/update-team.dto';
import { Team } from './team.entity';

/**
 * Creation and removal: authorization events and the effects on the MONITOR context.
 * Assigning members and websites belongs to the allocations domain.
 */
describe('Teams: lifecycle (Postgres)', () => {
  const h = setupTeamHarness();
  let actor: AuthenticatedUser;

  beforeEach(async () => {
    actor = await h.actor();
  });

  const count = (entity: new () => object) => h.dataSource.getRepository(entity).count();

  describe('createTeam', () => {
    const create = (teamName = 'Accessibility') =>
      h.service.createTeam(actor, { teamName } as CreateTeamDTO);

    it('stores the team and its author', async () => {
      const created = await create();

      expect(created).toMatchObject({
        teamName: 'Accessibility',
        usersCount: 0,
        websitesCount: 0,
      });
      expect(created).not.toHaveProperty('createdById');
      expect(await h.dataSource.getRepository(Team).findOneBy({ id: created.id })).toMatchObject({
        createdById: actor.id,
      });
    });

    it('queues the authorization of the new team', async () => {
      const { id } = await create();

      expect(await h.events()).toEqual([
        {
          action: AUTHORIZATION_ACTION.TEAM_CREATE,
          resourceType: 'team',
          resourceId: id,
          teamId: id,
        },
      ]);
    });

    it('creates nothing when the event cannot be queued', async () => {
      jest.spyOn(h.outbox, 'putInOutbox').mockRejectedValue(new Error('outbox down'));

      await expect(create()).rejects.toThrow('outbox down');

      expect(await count(Team)).toBe(0);
    });

    it('rejects a name already in use', async () => {
      await create();

      await expect(create()).rejects.toThrow(ConflictException);

      expect(await count(Team)).toBe(1);
    });

    it.each([CreateTeamDTO, UpdateTeamDTO])('%p accepts only a name that fits', async (dto) => {
      const errors = (body: object) =>
        validate(plainToInstance(dto, body) as object, {
          whitelist: true,
          forbidNonWhitelisted: true,
        });

      expect(await errors({ teamName: 'a'.repeat(100) })).toEqual([]);
      expect(await errors({ teamName: 'a'.repeat(101) })).not.toEqual([]);
      expect(await errors({ teamName: 'ab' })).not.toEqual([]);
      expect(await errors({})).not.toEqual([]);
      // Members and websites are assigned through the allocations domain
      expect(await errors({ teamName: 'Team', userIds: [1] })).not.toEqual([]);
      expect(await errors({ teamName: 'Team', websiteIds: [1] })).not.toEqual([]);
    });
  });

  describe('name uniqueness', () => {
    const create = (teamName: string) => h.service.createTeam(actor, { teamName } as CreateTeamDTO);

    it('ignores the case, on creation and on rename', async () => {
      await create('Alpha');
      const { id } = await create('Bravo');

      await expect(create('ALPHA')).rejects.toThrow(ConflictException);
      await expect(h.service.updateTeam(actor, id, { teamName: 'alpha' })).rejects.toThrow(
        ConflictException,
      );
    });

    it('keeps the name as typed, and lets a team change only its case', async () => {
      const { id } = await create('lasige');

      const renamed = await h.service.updateTeam(actor, id, { teamName: 'LASIGE' });

      expect(renamed.teamName).toBe('LASIGE');
    });

    it('does not treat _ and % as wildcards', async () => {
      await create('Team one');

      await expect(create('Team_one')).resolves.toBeDefined();
      await expect(create('Team%')).resolves.toBeDefined();
    });

    it('is also enforced by the database', async () => {
      await createTeam(h.dataSource, { teamName: 'Alpha' });

      const response = await dbErrorResponse(createTeam(h.dataSource, { teamName: 'alpha' }));

      expect(response).toMatchObject({
        statusCode: 409,
        errors: { teamName: 'A team with this name already exists.' },
      });
    });

    it.each([CreateTeamDTO, UpdateTeamDTO])('%p trims the name', (dto) => {
      expect(plainToInstance(dto, { teamName: '  Alpha ' })).toMatchObject({ teamName: 'Alpha' });
    });
  });

  describe('updateTeam', () => {
    const rename = (id: number, teamName: string) => h.service.updateTeam(actor, id, { teamName });
    const find = (id: number) => h.dataSource.getRepository(Team).findOneByOrFail({ id });

    it('renames only that team, recording who did it', async () => {
      const { id } = await createTeam(h.dataSource, { teamName: 'Old' });
      const other = await createTeam(h.dataSource, { teamName: 'Other' });

      const updated = await rename(id, 'New');

      expect(updated).toMatchObject({ id, teamName: 'New', usersCount: 0 });
      expect(await find(id)).toMatchObject({ teamName: 'New', updatedById: actor.id });
      expect((await find(other.id)).teamName).toBe('Other');
      expect(await h.events()).toEqual([]);
    });

    it('rejects the name of another team, but not its own', async () => {
      await createTeam(h.dataSource, { teamName: 'Taken' });
      const { id } = await createTeam(h.dataSource, { teamName: 'Mine' });

      await expect(rename(id, 'Taken')).rejects.toThrow(ConflictException);
      await expect(rename(id, 'Mine')).resolves.toMatchObject({ teamName: 'Mine' });
      expect((await find(id)).teamName).toBe('Mine');
    });

    it('throws NotFound for an unknown team', async () => {
      await expect(rename(999999, 'New')).rejects.toThrow(NotFoundException);
    });
  });

  describe('deleteTeam', () => {
    /** A website in MONITOR, with a page. */
    async function website() {
      const { id: websiteId } = await createWebsite(h.dataSource);
      const { id: pageId } = await createPage(h.dataSource, { websiteId });
      await createPageContext(h.dataSource, { pageId, contextId: MONITOR });
      return { websiteId, pageId };
    }
    const contexts = async ({ websiteId, pageId }: { websiteId: number; pageId: number }) => ({
      website: await findWebsiteContextIds(h.dataSource, websiteId),
      page: await findPageContextIds(h.dataSource, pageId),
    });
    const inMonitor = { website: [MONITOR], page: [MONITOR] };

    /** A team with one member and the given website. */
    async function teamWith({ websiteId }: { websiteId: number }) {
      const { id: teamId } = await createTeam(h.dataSource);
      const { id: userId } = await createUser(h.dataSource);
      await createTeamMember(h.dataSource, { teamId, userId });
      await createTeamWebsite(h.dataSource, { teamId, websiteId });
      return { teamId, userId };
    }

    it('removes the team and its assignments, keeping users and websites', async () => {
      const { teamId } = await teamWith(await website());

      await h.service.deleteTeam(teamId);

      expect(await count(Team)).toBe(0);
      expect(await count(TeamMembers)).toBe(0);
      expect(await count(TeamWebsites)).toBe(0);
      expect(await count(User)).toBe(2);
      expect(await count(Website)).toBe(1);
    });

    it('takes out of MONITOR the websites that nobody else uses', async () => {
      const site = await website();
      const { teamId } = await teamWith(site);

      await h.service.deleteTeam(teamId);

      expect(await contexts(site)).toEqual({ website: [], page: [] });
    });

    it('keeps in MONITOR a website assigned to a user, even a member of the team', async () => {
      const site = await website();
      const { teamId, userId } = await teamWith(site);
      await createUserWebsite(h.dataSource, { userId, websiteId: site.websiteId });

      await h.service.deleteTeam(teamId);

      expect(await contexts(site)).toEqual(inMonitor);
    });

    it('keeps in MONITOR a website assigned to another team', async () => {
      const site = await website();
      const { teamId } = await teamWith(site);
      await teamWith(site);

      await h.service.deleteTeam(teamId);

      expect(await contexts(site)).toEqual(inMonitor);
    });

    it('queues the removal of the authorizations, with the members and websites', async () => {
      const site = await website();
      const { teamId, userId } = await teamWith(site);

      await h.service.deleteTeam(teamId);

      expect(await h.events()).toEqual([
        {
          action: AUTHORIZATION_ACTION.TEAM_DELETE,
          resourceType: 'team',
          resourceId: teamId,
          teamId,
          userIds: [userId],
          websiteIds: [site.websiteId],
        },
      ]);
    });

    it('undoes everything when the event cannot be queued', async () => {
      const site = await website();
      const { teamId } = await teamWith(site);
      jest.spyOn(h.outbox, 'putInOutbox').mockRejectedValue(new Error('outbox down'));

      await expect(h.service.deleteTeam(teamId)).rejects.toThrow('outbox down');

      expect(await count(Team)).toBe(1);
      expect(await count(TeamMembers)).toBe(1);
      expect(await contexts(site)).toEqual(inMonitor);
    });

    it('throws NotFound for an unknown team', async () => {
      await expect(h.service.deleteTeam(999999)).rejects.toThrow(NotFoundException);
    });

    it('queues nothing for an unknown team', async () => {
      await expect(h.service.deleteTeam(999999)).rejects.toThrow(NotFoundException);

      expect(await h.events()).toEqual([]);
    });
  });
});
