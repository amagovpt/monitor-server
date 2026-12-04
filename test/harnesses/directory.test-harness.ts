import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { Directory } from 'src/domains/inventory/directory/directory.entity';
import { DirectoryService } from 'src/domains/inventory/directory/directory.service';
import { DirectoryRepository } from 'src/domains/inventory/directory/repositories/directory.repository';
import { setupPostgres } from '../db/postgres-harness';
import { AMS, buildAuthenticatedUser, createUser } from '../factories';

/**
 * Real DirectoryService and repository on Postgres.
 * Call it inside a `describe`: it registers the jest hooks.
 * `dataSource` and `service` only exist inside tests. Don't destructure them.
 */
export function setupDirectoryHarness() {
  const db = setupPostgres();
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [
        DirectoryService,
        DirectoryRepository,
        {
          provide: getRepositoryToken(Directory),
          useValue: db.dataSource.getRepository(Directory),
        },
        { provide: AppLoggerService, useValue: {} },
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    }).compile();
  });

  afterAll(() => moduleRef?.close());

  beforeEach(async () => {
    await db.dataSource.query('TRUNCATE directories, tags CASCADE');
  });

  return {
    get dataSource() {
      return db.dataSource;
    },
    get service() {
      return moduleRef.get(DirectoryService);
    },
    admin: async () => buildAuthenticatedUser(await createUser(db.dataSource), RoleSlug.ADMIN, AMS),
  };
}
