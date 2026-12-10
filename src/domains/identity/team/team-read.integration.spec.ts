import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  createTeam,
  createTeamMember,
  createTeamWebsite,
  createUser,
  createWebsite,
} from 'test/factories';
import { setupTeamHarness } from 'test/harnesses/team.test-harness';
import { TeamQueryDTO } from './dto/request/team-request.dto';

/** Listing and single team, with the member and website counts. */
describe('Teams: reading (Postgres)', () => {
  const h = setupTeamHarness();
  let ids: Record<'bravo' | 'alpha' | 'charlie', number>;

  const list = (query: object = {}) => h.service.getAllTeams(query as TeamQueryDTO, {} as never);
  const names = async (query: object = {}) => (await list(query)).data.map((t) => t.teamName);

  beforeEach(async () => {
    const make = async (teamName: string) => (await createTeam(h.dataSource, { teamName })).id;
    ids = {
      bravo: await make('Bravo'),
      alpha: await make('Alpha'),
      charlie: await make('Charlie'),
    };
  });

  async function fill(teamId: number, members: number, websites: number) {
    for (let i = 0; i < members; i++) {
      const { id: userId } = await createUser(h.dataSource);
      await createTeamMember(h.dataSource, { teamId, userId });
    }
    for (let i = 0; i < websites; i++) {
      const { id: websiteId } = await createWebsite(h.dataSource);
      await createTeamWebsite(h.dataSource, { teamId, websiteId });
    }
  }

  describe('getAllTeams', () => {
    it('counts the members and websites of each team', async () => {
      await fill(ids.alpha, 2, 1);

      const { data } = await list({ sorts: { teamName: 'ASC' } });

      expect(data.map((t) => [t.teamName, t.usersCount, t.websitesCount])).toEqual([
        ['Alpha', 2, 1],
        ['Bravo', 0, 0],
        ['Charlie', 0, 0],
      ]);
      // As serialized in the response: unselected properties are undefined and disappear
      expect(Object.keys(JSON.parse(JSON.stringify(data[0]))).sort()).toEqual([
        'createdAt',
        'id',
        'teamName',
        'updatedAt',
        'usersCount',
        'websitesCount',
      ]);
    });

    it('filters by id, ids, exact name and search term', async () => {
      expect(await names({ filters: { id: ids.bravo } })).toEqual(['Bravo']);
      expect(await names({ filters: { ids: [ids.charlie] } })).toEqual(['Charlie']);
      expect(await names({ filters: { teamName: 'Alpha' } })).toEqual(['Alpha']);
      expect(await names({ filters: { teamName: 'Alp' } })).toEqual([]);
      expect(await names({ filters: { searchTerm: 'har' } })).toEqual(['Charlie']);
    });

    it('ignores the case of the search term', async () => {
      expect(await names({ filters: { searchTerm: 'alpha' } })).toEqual(['Alpha']);
    });

    it.each(['id', 'teamName', 'createdAt', 'updatedAt'])('sorts by %s', async (field) => {
      const ascending = await names({ sorts: { [field]: 'ASC' } });
      const descending = await names({ sorts: { [field]: 'DESC' } });

      expect(ascending).toEqual([...descending].reverse());
    });

    it.each(['usersCount', 'websitesCount'])('sorts by %s, also across pages', async (field) => {
      await fill(ids.bravo, 1, 1);
      await fill(ids.alpha, 2, 2);

      expect(await names({ sorts: { [field]: 'ASC' } })).toEqual(['Charlie', 'Bravo', 'Alpha']);
      expect(await names({ sorts: { [field]: 'DESC' } })).toEqual(['Alpha', 'Bravo', 'Charlie']);
      expect(
        await names({ sorts: { [field]: 'DESC' }, pagination: { limit: 1, page: 2 } }),
      ).toEqual(['Bravo']);
    });

    it.each(['usersCount', 'websitesCount'])('accepts the %s sort in the query', async (field) => {
      const dto = plainToInstance(TeamQueryDTO, { sorts: { [field]: 'DESC' } });

      expect(await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).toEqual([]);
    });

    it('paginates, counting only what matches the filters', async () => {
      const body = await list({
        filters: { ids: [ids.alpha, ids.bravo] },
        sorts: { teamName: 'ASC' },
        pagination: { limit: 1, page: 2 },
      });

      expect(body.data.map((t) => t.teamName)).toEqual(['Bravo']);
      expect(body.meta).toEqual({ totalItems: 2, totalPages: 2, currentPage: 2, itemsPerPage: 1 });
    });
  });

  describe('getTeamById', () => {
    it('returns the team with its counts', async () => {
      await fill(ids.alpha, 1, 2);

      expect(await h.service.getTeamById(ids.alpha)).toMatchObject({
        teamName: 'Alpha',
        usersCount: 1,
        websitesCount: 2,
      });
    });

    it('throws NotFound for an unknown team', async () => {
      await expect(h.service.getTeamById(999999)).rejects.toThrow(NotFoundException);
    });
  });
});
