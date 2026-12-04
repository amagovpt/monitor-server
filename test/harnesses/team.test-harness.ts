import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { AuthenticatedUser } from 'src/core/authentication/interfaces/types';
import { Outbox } from 'src/core/outbox/outbox.entity';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { TeamRepository } from 'src/domains/identity/team/repository/team.repository';
import { Team } from 'src/domains/identity/team/team.entity';
import { TeamService } from 'src/domains/identity/team/team.service';
import { setupPostgres } from '../db/postgres-harness';
import { createUser } from '../factories';

/**
 * Real TeamService, repository and outbox on Postgres. No OpenFGA: the
 * authorization side is observed through the events left in the outbox.
 * Call it inside a `describe`: it registers the jest hooks.
 * `dataSource`, `service` and `outbox` only exist inside tests. Don't destructure them.
 */
export function setupTeamHarness() {
  const db = setupPostgres();
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [
        TeamService,
        TeamRepository,
        OutboxService,
        { provide: getRepositoryToken(Team), useValue: db.dataSource.getRepository(Team) },
        { provide: AppLoggerService, useValue: { setContext: jest.fn(), error: jest.fn() } },
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    }).compile();
  });

  afterAll(() => moduleRef?.close());

  beforeEach(async () => {
    jest.restoreAllMocks();
    await db.dataSource.query('TRUNCATE teams, websites, users, outbox CASCADE');
  });

  return {
    get dataSource() {
      return db.dataSource;
    },
    get service() {
      return moduleRef.get(TeamService);
    },
    get outbox() {
      return moduleRef.get(OutboxService);
    },
    async actor(): Promise<AuthenticatedUser> {
      const { id, username } = await createUser(db.dataSource);
      return { id, username } as AuthenticatedUser;
    },
    events: async () =>
      (await db.dataSource.getRepository(Outbox).find({ order: { createdAt: 'ASC' } })).map(
        (e) => e.payload,
      ),
  };
}
