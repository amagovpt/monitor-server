import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { Institution } from 'src/domains/inventory/institution/institution.entity';
import { InstitutionRepository } from 'src/domains/inventory/institution/institution.repository';
import { InstitutionService } from 'src/domains/inventory/institution/institution.service';
import { setupPostgres } from '../db/postgres-harness';
import { AMS, buildAuthenticatedUser, createUser } from '../factories';

/**
 * Real InstitutionService and repository on Postgres.
 * Call it inside a `describe`: it registers the jest hooks.
 * `dataSource` and `service` only exist inside tests. Don't destructure them.
 */
export function setupInstitutionHarness() {
  const db = setupPostgres();
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [
        InstitutionService,
        InstitutionRepository,
        {
          provide: getRepositoryToken(Institution),
          useValue: db.dataSource.getRepository(Institution),
        },
        { provide: AppLoggerService, useValue: {} },
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    }).compile();
  });

  afterAll(() => moduleRef?.close());

  beforeEach(async () => {
    await db.dataSource.query('TRUNCATE institutions, websites CASCADE');
  });

  return {
    get dataSource() {
      return db.dataSource;
    },
    get service() {
      return moduleRef.get(InstitutionService);
    },
    admin: async () => buildAuthenticatedUser(await createUser(db.dataSource), RoleSlug.ADMIN, AMS),
  };
}
