import { NotFoundException } from '@nestjs/common';

import { Outbox } from 'src/core/outbox/outbox.entity';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { setupPostgres } from 'test/db/postgres-harness';
import { findWebsiteContextIds } from 'test/db/queries';
import {
  createTag,
  createTeam,
  createUser,
  createUserWebsite,
  createWebsite,
} from 'test/factories';
import { TagWebsite } from './tag-websites/tag-website.entity';
import { TagWebsitesService } from './tag-websites/tag-website.service';
import { TeamWebsites } from './team-websites/team-websites.entity';
import { TeamWebsitesService } from './team-websites/team-websites.service';
import { UserWebsite } from './user-websites/user-websites.entity';
import { UserWebsitesService } from './user-websites/user-websites.service';

describe('Assignments of soft-deleted websites (Postgres)', () => {
  const db = setupPostgres();
  let active: number;
  let removed: number;

  beforeEach(async () => {
    await db.dataSource.query('TRUNCATE websites, users, teams, tags, outbox CASCADE');
    active = (await createWebsite(db.dataSource, { contexts: [] })).id;
    removed = (await createWebsite(db.dataSource, { contexts: [], deletedAt: new Date() })).id;
  });

  const assigned = async (entity: new () => { websiteId: number }) =>
    (await db.dataSource.getRepository(entity).find()).map((a) => a.websiteId);
  const eventWebsiteIds = async () =>
    (await db.dataSource.getRepository(Outbox).find()).flatMap((e) => e.payload.websiteIds);

  const userService = () =>
    new UserWebsitesService(db.dataSource.getRepository(UserWebsite), new OutboxService());
  const teamService = () =>
    new TeamWebsitesService(db.dataSource.getRepository(TeamWebsites), new OutboxService());
  const tagService = () =>
    new TagWebsitesService(db.dataSource.getRepository(TagWebsite), db.dataSource);

  it('a user receives only the active websites', async () => {
    const { id } = await createUser(db.dataSource);

    await userService().updateUserWebsites(id, [active, removed], []);

    expect(await assigned(UserWebsite)).toEqual([active]);
    expect(await eventWebsiteIds()).toEqual([active]);
    expect(await findWebsiteContextIds(db.dataSource, removed)).toEqual([]);
  });

  it('a team receives only the active websites', async () => {
    const { id } = await createTeam(db.dataSource);

    await teamService().updateTeamWebsites(id, [active, removed], []);

    expect(await assigned(TeamWebsites)).toEqual([active]);
    expect(await eventWebsiteIds()).toEqual([active]);
    expect(await findWebsiteContextIds(db.dataSource, removed)).toEqual([]);
  });

  it('a soft-deleted website receives no tags', async () => {
    const { id: tagId } = await createTag(db.dataSource);
    const { id: actorId } = await createUser(db.dataSource);

    await expect(tagService().updateTagsOnWebsite(removed, [tagId], [], actorId)).rejects.toThrow(
      NotFoundException,
    );

    expect(await assigned(TagWebsite)).toEqual([]);
  });

  it('an assignment made before the removal can still be undone', async () => {
    const { id } = await createUser(db.dataSource);
    await createUserWebsite(db.dataSource, { userId: id, websiteId: removed });

    await userService().updateUserWebsites(id, [], [removed]);

    expect(await assigned(UserWebsite)).toEqual([]);
  });
});
