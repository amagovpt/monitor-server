import { ConfigService } from '@nestjs/config';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { User } from 'src/domains/identity/user/user.entity';
import { UserRepository } from 'src/domains/identity/user/repositories/user.repository';
import { Team } from 'src/domains/identity/team/team.entity';
import { TeamRepository } from 'src/domains/identity/team/repository/team.repository';
import { MONITOR_ID, setupMonitorContextHarness } from './website-monitor-context.test-harness';

describe('MONITOR context on user/team deletion', () => {
  const h = setupMonitorContextHarness();

  const logger = { setContext: jest.fn() } as unknown as AppLoggerService;
  const config = { get: jest.fn() } as unknown as ConfigService;

  const userRepository = () =>
    new UserRepository(
      h.dataSource.getRepository(User),
      logger,
      config,
      h.outbox as unknown as OutboxService,
    );
  const teamRepository = () =>
    new TeamRepository(
      h.dataSource.getRepository(Team),
      logger,
      config,
      h.outbox as unknown as OutboxService,
    );

  /** Two websites in MONITOR with one observatory page each. */
  async function seed() {
    const orphan = await h.createWebsite();
    const shared = await h.createWebsite();
    for (const websiteId of [orphan, shared]) {
      await h.addContext(websiteId, MONITOR_ID);
      const pageId = await h.createPage(websiteId, { isInObservatory: true });
      await h.addPageContext(pageId, MONITOR_ID);
    }
    return { orphan, shared };
  }

  async function expectOnlySharedInMonitor(orphan: number, shared: number) {
    expect(await h.contextIdsOf(orphan)).toEqual([]);
    expect(await h.pageIdsWithContext(orphan, MONITOR_ID)).toEqual([]);
    expect(await h.contextIdsOf(shared)).toEqual([MONITOR_ID]);
    expect(await h.pageIdsWithContext(shared, MONITOR_ID)).toHaveLength(1);
  }

  it('detaches only orphan websites when a user is deleted', async () => {
    const { orphan, shared } = await seed();
    const userId = await h.createUser();
    const teamId = await h.createTeam();
    await h.assignUser(userId, orphan);
    await h.assignUser(userId, shared);
    await h.assignTeam(teamId, shared);

    const actorId = await h.createUser();

    await userRepository().deleteUser(userId, actorId);

    await expectOnlySharedInMonitor(orphan, shared);
  });

  it('detaches only orphan websites when a team is deleted', async () => {
    const { orphan, shared } = await seed();
    const userId = await h.createUser();
    const teamId = await h.createTeam();
    await h.assignTeam(teamId, orphan);
    await h.assignTeam(teamId, shared);
    await h.assignUser(userId, shared);

    await teamRepository().deleteTeam(teamId);

    await expectOnlySharedInMonitor(orphan, shared);
  });
});
