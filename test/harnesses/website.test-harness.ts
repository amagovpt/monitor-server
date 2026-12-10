import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { Outbox } from 'src/core/outbox/outbox.entity';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { WebsiteRepository } from 'src/domains/inventory/website/repositories/website.repository';
import { Website } from 'src/domains/inventory/website/website.entity';
import { WebsiteTableConfigProvider } from 'src/domains/inventory/website/website.module';
import { WebsiteService } from 'src/domains/inventory/website/website.service';
import { setupPostgres } from '../db/postgres-harness';
import { findPageRow, findWebsiteContextIds, findWebsiteRow } from '../db/queries';

/**
 * Real WebsiteService, repository and outbox on Postgres, plus database reads.
 * Call it inside a `describe`: it registers the jest hooks.
 * `dataSource`, `service` and `outboxService` only exist inside tests. Don't destructure them.
 */
export function setupWebsiteHarness() {
  const db = setupPostgres();
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [
        WebsiteService,
        WebsiteRepository,
        WebsiteTableConfigProvider,
        OutboxService,
        { provide: getRepositoryToken(Website), useValue: db.dataSource.getRepository(Website) },
        { provide: AppLoggerService, useValue: { log() {}, error() {}, warn() {}, debug() {} } },
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    }).compile();
  });

  afterAll(() => moduleRef?.close());

  beforeEach(async () => {
    await db.dataSource.query('TRUNCATE websites, tags, directories, institutions, outbox CASCADE');
  });

  return {
    get dataSource() {
      return db.dataSource;
    },
    get service() {
      return moduleRef.get(WebsiteService);
    },
    get outboxService() {
      return moduleRef.get(OutboxService);
    },
    websiteRow: (id: number) => findWebsiteRow(db.dataSource, id),
    pageRow: (id: number) => findPageRow(db.dataSource, id),
    contextsOf: (websiteId: number) => findWebsiteContextIds(db.dataSource, websiteId),
    outbox: () => db.dataSource.getRepository(Outbox).find(),
  };
}
