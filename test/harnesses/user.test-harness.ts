import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { generatePasswordHash } from 'src/common/security';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { Outbox } from 'src/core/outbox/outbox.entity';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { RoleService } from 'src/domains/identity/role/role.service';
import { Role } from 'src/domains/identity/role/roles.entity';
import { UserRepository } from 'src/domains/identity/user/repositories/user.repository';
import { User } from 'src/domains/identity/user/user.entity';
import { UserService } from 'src/domains/identity/user/user.service';
import { setupPostgres } from '../db/postgres-harness';
import { createUser } from '../factories';

/**
 * Real UserService, repository, roles and outbox on Postgres. No OpenFGA: the
 * authorization side is observed through the events left in the outbox.
 * Call it inside a `describe`: it registers the jest hooks.
 * `dataSource` and `service` only exist inside tests. Don't destructure them.
 */
export function setupUserHarness() {
  const db = setupPostgres();
  const roleIds = {} as Record<RoleSlug, number>;
  let moduleRef: TestingModule;

  beforeAll(async () => {
    const roles = db.dataSource.getRepository(Role);
    for (const slug of Object.values(RoleSlug)) {
      roleIds[slug] = (await roles.save({ slug, displayName: `Role ${slug}` })).id;
    }

    moduleRef = await Test.createTestingModule({
      providers: [
        UserService,
        UserRepository,
        RoleService,
        OutboxService,
        { provide: getRepositoryToken(User), useValue: db.dataSource.getRepository(User) },
        { provide: getRepositoryToken(Role), useValue: roles },
        { provide: AppLoggerService, useValue: { setContext: jest.fn(), error: jest.fn() } },
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    }).compile();
    // Loads the role cache
    await moduleRef.init();
  });

  afterAll(() => moduleRef?.close());

  beforeEach(async () => {
    jest.restoreAllMocks();
    await db.dataSource.query('TRUNCATE users, websites, teams, outbox, directories CASCADE');
  });

  return {
    get dataSource() {
      return db.dataSource;
    },
    get service() {
      return moduleRef.get(UserService);
    },
    get outbox() {
      return moduleRef.get(OutboxService);
    },
    roleIds,

    /** A stored user. With `password`, it is hashed as the service would do. */
    async newUser({
      role = RoleSlug.MONITOR,
      password,
      ...data
    }: Partial<Omit<User, 'role'>> & { role?: RoleSlug } = {}): Promise<User> {
      return createUser(db.dataSource, {
        roleId: roleIds[role],
        ...data,
        ...(password && { password: await generatePasswordHash(password) }),
      });
    },
    /** The row as stored, soft-deleted or not, including the password hash. */
    findUser: (id: number) =>
      db.dataSource
        .getRepository(User)
        .createQueryBuilder('user')
        .addSelect('user.password')
        .withDeleted()
        .where('user.id = :id', { id })
        .getOne(),
    events: async () =>
      (await db.dataSource.getRepository(Outbox).find({ order: { createdAt: 'ASC' } })).map(
        (e) => e.payload,
      ),
  };
}
