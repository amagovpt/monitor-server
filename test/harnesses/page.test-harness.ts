import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { BASE_CONTEXT_CONFIG_TOKEN } from 'src/common/repositories/base-context';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { Page } from 'src/domains/inventory/page/page.entity';
import { PageRepository } from 'src/domains/inventory/page/page.repository';
import { PageService } from 'src/domains/inventory/page/page.service';
import { Website } from 'src/domains/inventory/website/website.entity';
import { setupPostgres } from '../db/postgres-harness';
import { findPageContextIds, findPageRow, findPagesOfWebsite } from '../db/queries';
import {
  AMS,
  buildAuthenticatedUser,
  createEvaluation,
  createPage,
  createPageContext,
  createUser,
  MONITOR,
} from '../factories';

export interface NewPageOptions {
  contexts?: number[];
  evaluated?: boolean;
  url?: string;
  deletedAt?: Date;
  archivedAt?: Date;
  isInObservatory?: boolean;
}

/**
 * Real PageService and repository on Postgres; OpenFGA is mocked (`fga`).
 * Call it inside a `describe`: it registers the jest hooks.
 * `dataSource` and `service` only exist inside tests. Don't destructure them.
 */
export function setupPageHarness() {
  const db = setupPostgres();
  const fga = { filterAuthorizedIds: jest.fn() };
  let moduleRef: TestingModule;

  beforeAll(async () => {
    // In production this is a partition of page_contexts (used by toggle-observatory)
    await db.dataSource.query(
      `CREATE VIEW page_contexts_ams AS SELECT * FROM page_contexts WHERE context_id = ${AMS}`,
    );

    moduleRef = await Test.createTestingModule({
      providers: [
        PageService,
        PageRepository,
        { provide: FgaService, useValue: fga },
        { provide: getRepositoryToken(Page), useValue: db.dataSource.getRepository(Page) },
        { provide: getRepositoryToken(Website), useValue: db.dataSource.getRepository(Website) },
        { provide: AppLoggerService, useValue: {} },
        { provide: ConfigService, useValue: new ConfigService() },
        {
          provide: BASE_CONTEXT_CONFIG_TOKEN,
          useValue: {
            mainTable: { table: 'pages', alias: 'p', pk: 'id', fk: 'page_id' },
            contextTable: { table: 'page_contexts', alias: 'pc', pk: 'id', fk: 'page_id' },
            hasHelperTable: false,
          },
        },
      ],
    }).compile();
  });

  afterAll(() => moduleRef?.close());

  beforeEach(async () => {
    await db.dataSource.query('TRUNCATE websites CASCADE');
    fga.filterAuthorizedIds.mockReset().mockImplementation((_user, _type, ids) => ids);
  });

  /** A page in the given contexts (MONITOR by default). */
  async function newPage(websiteId: number, options: NewPageOptions = {}): Promise<number> {
    const { contexts = [MONITOR], evaluated, ...data } = options;
    const { id: pageId } = await createPage(db.dataSource, { websiteId, ...data });
    for (const contextId of contexts) {
      await createPageContext(db.dataSource, { pageId, contextId });
    }
    if (evaluated) await createEvaluation(db.dataSource, { pageId });
    return pageId;
  }

  return {
    get dataSource() {
      return db.dataSource;
    },
    get service() {
      return moduleRef.get(PageService);
    },
    fga,
    newPage,
    actor: async (role: RoleSlug, contextId: number) =>
      buildAuthenticatedUser(await createUser(db.dataSource), role, contextId),
    pageRow: (id: number) => findPageRow(db.dataSource, id),
    contextsOf: (pageId: number) => findPageContextIds(db.dataSource, pageId),
    pagesOf: (websiteId: number) => findPagesOfWebsite(db.dataSource, websiteId),
  };
}
