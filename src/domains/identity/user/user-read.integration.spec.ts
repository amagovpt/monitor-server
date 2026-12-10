import { NotFoundException } from '@nestjs/common';

import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { createTeam, createTeamMember, createUserWebsite, createWebsite } from 'test/factories';
import { setupUserHarness } from 'test/harnesses/user.test-harness';
import { UserQueryDTO } from './dto/request/user-request.dto';

/** Listing (hand-written query with counts) and single reads. */
describe('Users: reading (Postgres)', () => {
  const h = setupUserHarness();

  const list = (query: object = {}) => h.service.getUsers({} as never, query as UserQueryDTO);
  const names = async (query: object = {}) => (await list(query)).data.map((u) => u.username);

  beforeEach(async () => {
    await h.newUser({ username: 'bruno', role: RoleSlug.ADMIN });
    await h.newUser({ username: 'alice' });
    await h.newUser({ username: 'carla' });
  });

  describe('getUsers', () => {
    it('returns each user with its role and without secrets', async () => {
      const { data } = await list({ filters: { username: 'alice' } });

      expect(data).toEqual([
        expect.objectContaining({
          username: 'alice',
          permission: 'viewer',
          role: expect.objectContaining({ displayName: `Role ${RoleSlug.MONITOR}` }),
        }),
      ]);
      expect(data[0]).not.toHaveProperty('password');
      expect(data[0]).not.toHaveProperty('uniqueHash');
      expect(data[0]).not.toHaveProperty('ccNumber');
    });

    it('counts the teams and websites of each user', async () => {
      const { id } = await h.newUser({ username: 'busy' });
      for (let i = 0; i < 2; i++) {
        const website = await createWebsite(h.dataSource);
        await createUserWebsite(h.dataSource, { userId: id, websiteId: website.id });
      }
      const team = await createTeam(h.dataSource);
      await createTeamMember(h.dataSource, { teamId: team.id, userId: id });

      const [user] = (await list({ filters: { username: 'busy' } })).data;

      expect(user.teamCount).toBe(1);
      expect(user.websiteCount).toBe(2);
    });

    it('filters by search term, username, role and ids', async () => {
      const [{ id }] = (await list({ filters: { username: 'carla' } })).data;

      expect(await names({ filters: { searchTerm: 'ALI' } })).toEqual(['alice']);
      expect(await names({ filters: { username: 'ali' } })).toEqual([]);
      expect(await names({ filters: { role: RoleSlug.ADMIN } })).toEqual(['bruno']);
      expect(await names({ filters: { id } })).toEqual(['carla']);
      expect(await names({ filters: { ids: [id] } })).toEqual(['carla']);
    });

    it.each(['id', 'username', 'createdAt', 'updatedAt', 'lastLogin'])(
      'sorts by %s',
      async (field) => {
        await expect(list({ sorts: { [field]: 'ASC' } })).resolves.toMatchObject({
          meta: { totalItems: 3 },
        });
      },
    );

    it('applies the direction of the sort', async () => {
      expect(await names({ sorts: { username: 'ASC' } })).toEqual(['alice', 'bruno', 'carla']);
      expect(await names({ sorts: { username: 'DESC' } })).toEqual(['carla', 'bruno', 'alice']);
    });

    it('sorts by the display name of the role', async () => {
      // 'Role monitor' < 'Role nimda', and bruno is the only admin
      expect((await names({ sorts: { role: 'DESC' } }))[0]).toBe('bruno');
      expect((await names({ sorts: { role: 'ASC' } }))[2]).toBe('bruno');
    });

    it('paginates, counting only what matches the filters', async () => {
      const body = await list({
        filters: { role: RoleSlug.MONITOR },
        sorts: { username: 'ASC' },
        pagination: { limit: 1, page: 2 },
      });

      expect(body.data.map((u) => u.username)).toEqual(['carla']);
      expect(body.meta).toEqual({ totalItems: 2, totalPages: 2, currentPage: 2, itemsPerPage: 1 });
    });

    it('leaves out soft-deleted users, also from the total', async () => {
      await h.newUser({ username: 'gone', deletedAt: new Date() });

      const body = await list();

      expect(body.data.map((u) => u.username)).not.toContain('gone');
      expect(body.meta.totalItems).toBe(3);
    });
  });

  describe('single user', () => {
    it('findById returns the user with its role, without the password', async () => {
      const { id } = await h.newUser({ username: 'dina' });

      const user = await h.service.findById(id);

      expect(user).toMatchObject({ username: 'dina', role: { slug: RoleSlug.MONITOR } });
      expect(user).not.toHaveProperty('password', expect.any(String));
    });

    it('findById does not expose internal columns', async () => {
      const { id } = await h.newUser({ ccNumber: '123' });

      const user = await h.service.findById(id);

      expect(user).toMatchObject({ ccNumber: '123', permission: 'viewer' });
      expect(user).not.toHaveProperty('uniqueHash');
      expect(user).not.toHaveProperty('roleId');
    });

    it('findById throws NotFound for an unknown or soft-deleted user', async () => {
      const { id } = await h.newUser({ deletedAt: new Date() });

      await expect(h.service.findById(id)).rejects.toThrow(NotFoundException);
      await expect(h.service.findById(999999)).rejects.toThrow(NotFoundException);
    });
  });
});
